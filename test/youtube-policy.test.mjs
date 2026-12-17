// YouTube requires the user to approve every upload and comment, so neither
// runtime may publish a YouTube post or write a YouTube comment.
// The same cases run against the stdio handlers and the worker, both talking to
// one stub API.
// Run: npm test  (requires `npm run build` first for dist/)
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { unstable_dev } from 'wrangler';
import { PostProxyClient } from '../dist/api/client.js';
import * as posts from '../dist/tools/post.js';
import * as comments from '../dist/tools/comment.js';

const PROFILES = { yt1: 'youtube', li1: 'linkedin' };
const LINK = /https:\/\/app\.postproxy\.dev\/posts\/p1/;

let api, worker, client;
let requests = [];
let post; // what GET /posts/:id returns
let ignoreDraft = false;

before(async () => {
  api = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const path = req.url.replace(/^\/api/, '');
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method, path, body });
      const reply = (status, json) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      const profile = path.match(/^\/profiles\/([^/?]+)$/);
      if (profile) {
        const platform = PROFILES[profile[1]];
        return platform ? reply(200, { id: profile[1], platform }) : reply(404, { error: 'Not Found' });
      }
      if (req.method === 'GET' && path === '/posts/p1') return reply(200, post);
      if (path.includes('/comments')) return reply(200, { data: [] });
      const draft = ignoreDraft ? false : body?.post?.draft ?? post.draft;
      return reply(200, { id: 'p1', status: 'pending', scheduled_at: null, draft });
    });
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${api.address().port}/api`;
  client = new PostProxyClient('key', base);
  worker = await unstable_dev('worker/index.ts', {
    vars: { POSTPROXY_BASE_URL: base, POSTPROXY_APP_URL: 'https://app.postproxy.dev' },
    experimental: { disableExperimentalWarning: true },
  });
});

after(async () => {
  await worker?.stop();
  api?.close();
});

beforeEach(() => {
  requests = [];
  ignoreDraft = false;
  post = { id: 'p1', status: 'pending', draft: true, scheduled_at: null, platforms: [{ platform: 'youtube' }] };
});

const local = {
  post_publish: posts.handlePostPublish,
  post_publish_draft: posts.handlePostPublishDraft,
  post_update: posts.handlePostUpdate,
  comments_list: comments.handleCommentsList,
  comments_create: comments.handleCommentsCreate,
  comments_edit: comments.handleCommentsEdit,
  comments_delete: comments.handleCommentsDelete,
};

const runtimes = {
  stdio: async (name, args) => {
    try {
      return { text: (await local[name](client, args)).content[0].text };
    } catch (error) {
      return { error: error.message };
    }
  },
  worker: async (name, args) => {
    const res = await worker.fetch('https://mcp.postproxy.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer key' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const body = await res.json();
    if (body.error) return { error: body.error.message };
    const text = body.result.content[0].text;
    return body.result.isError ? { error: text } : { text };
  },
};

const writes = () => requests.filter((r) => r.method !== 'GET');

for (const [runtime, call] of Object.entries(runtimes)) {
  for (const profiles of [['youtube'], ['yt1'], ['instagram', 'li1', 'yt1']]) {
    test(`${runtime}: post_publish to ${profiles} is saved as a draft`, async () => {
      const { text, error } = await call('post_publish', {
        content: 'x',
        profiles,
        draft: false,
        schedule: '2030-01-01T00:00:00Z',
        queue_id: 'q1',
        queue_priority: 'high',
        platforms: { youtube: { title: 'T', first_comment: 'hi' } },
      });
      assert.equal(error, undefined);
      const [{ path, body }] = writes();
      assert.equal(path, '/posts');
      assert.deepEqual(body.post, { body: 'x', draft: true });
      assert.equal(body.queue_id, undefined);
      assert.equal(body.queue_priority, undefined);
      // The user sees and approves the first comment together with the video
      assert.deepEqual(body.platforms, { youtube: { title: 'T', first_comment: 'hi' } });
      const result = JSON.parse(text);
      assert.equal(result.requires_user_approval, true);
      assert.match(result.approval_url, LINK);
      assert.match(result.message, LINK);
      assert.deepEqual(result.ignored_parameters, ['schedule', 'queue_id', 'queue_priority']);
    });
  }

  test(`${runtime}: a failed profile lookup publishes nothing`, async () => {
    const { error } = await call('post_publish', { content: 'x', profiles: ['unknown'] });
    assert.ok(error);
    assert.deepEqual(writes(), []);
  });

  test(`${runtime}: a draft the API ignored is reported, not presented as awaiting approval`, async () => {
    ignoreDraft = true;
    const result = JSON.parse((await call('post_publish', { content: 'x', profiles: ['youtube'] })).text);
    assert.match(result.warning, /draft: false/);
    assert.equal(result.requires_user_approval, undefined);
  });

  test(`${runtime}: the confirmation preview shows a YouTube draft`, async () => {
    const { text } = await call('post_publish', { content: 'x', profiles: ['youtube'], require_confirmation: true });
    assert.equal(JSON.parse(text).summary.draft, true);
    assert.deepEqual(writes(), []);
  });

  test(`${runtime}: post_publish_draft publishes an approved YouTube draft`, async () => {
    const { error } = await call('post_publish_draft', { post_id: 'p1' });
    assert.equal(error, undefined);
    assert.deepEqual(writes().map((w) => w.path), ['/posts/p1/publish']);
  });

  test(`${runtime}: post_update can't release a YouTube draft`, async () => {
    const { text } = await call('post_update', {
      post_id: 'p1', content: 'new', draft: false, schedule: '2030-01-01T00:00:00Z', queue_id: 'q1',
    });
    assert.deepEqual(writes()[0].body, { post: { body: 'new', draft: true } });
    assert.match(JSON.parse(text).approval_url, LINK);
  });

  test(`${runtime}: post_update refuses YouTube posts that have a publish time`, async () => {
    for (const draft of [true, false]) {
      post = { ...post, draft, status: 'scheduled', scheduled_at: '2030-01-01T00:00:00Z' };
      assert.match((await call('post_update', { post_id: 'p1', content: 'new' })).error, LINK);
    }
    post = { ...post, platforms: [{ platform: 'linkedin' }] };
    assert.match((await call('post_update', { post_id: 'p1', profiles: ['yt1'] })).error, LINK);
    assert.deepEqual(writes(), []);
  });

  test(`${runtime}: text edits on a published YouTube video still go through`, async () => {
    post = { ...post, draft: false, status: 'processed', scheduled_at: '2020-01-01T00:00:00Z' };
    const { error } = await call('post_update', { post_id: 'p1', content: 'new' });
    assert.equal(error, undefined);
    assert.deepEqual(writes()[0].body, { post: { body: 'new' } });
  });

  for (const [name, extra] of [
    ['comments_create', { text: 'hi' }],
    ['comments_edit', { comment_id: 'c1', body: 'hi' }],
    ['comments_delete', { comment_id: 'c1' }],
  ]) {
    test(`${runtime}: ${name} refuses YouTube and works elsewhere`, async () => {
      for (const profile_id of ['youtube', 'yt1']) {
        const { error } = await call(name, { post_id: 'p1', profile_id, ...extra });
        assert.match(error, /YouTube doesn't allow comments/);
        assert.match(error, LINK);
      }
      assert.deepEqual(writes(), []);
      assert.equal((await call(name, { post_id: 'p1', profile_id: 'li1', ...extra })).error, undefined);
      assert.equal(writes().length, 1);
    });
  }

  test(`${runtime}: YouTube comments can be read`, async () => {
    assert.equal((await call('comments_list', { post_id: 'p1', profile_id: 'yt1' })).error, undefined);
  });

  test(`${runtime}: other networks publish, schedule and release drafts as before`, async () => {
    const { text } = await call('post_publish', {
      content: 'x', profiles: ['instagram', 'li1'], schedule: '2030-01-01T00:00:00Z',
      platforms: { instagram: { first_comment: 'hi' } },
    });
    assert.deepEqual(writes()[0].body.post, { body: 'x', scheduled_at: '2030-01-01T00:00:00Z' });
    assert.deepEqual(writes()[0].body.platforms, { instagram: { first_comment: 'hi' } });
    assert.equal(JSON.parse(text).requires_user_approval, undefined);

    post = { ...post, platforms: [{ platform: 'linkedin' }] };
    assert.equal((await call('post_publish_draft', { post_id: 'p1' })).error, undefined);
    assert.equal(writes()[1].path, '/posts/p1/publish');

    await call('post_update', { post_id: 'p1', draft: false });
    assert.deepEqual(writes()[2].body, { post: { draft: false } });
  });
}
