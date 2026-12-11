// Every tool in TOOL_DEFINITIONS must be dispatchable in BOTH runtimes.
//
// The stdio server (src/server.ts) and the Cloudflare worker (worker/index.ts)
// each keep their own switch statement but share one tool list, so adding a tool
// to the list without wiring both leaves it advertised and uncallable.
//
// Run: npm test  (requires `npm run build` first for dist/server.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { TOOL_DEFINITIONS } = await import(join(root, 'dist/server.js'));

const caseLabels = (relPath) => {
  const source = readFileSync(join(root, relPath), 'utf8');
  return new Set([...source.matchAll(/case\s+"([a-z0-9_]+)"\s*:/g)].map((m) => m[1]));
};

const toolNames = TOOL_DEFINITIONS.map((t) => t.name);

test('tool definitions are unique', () => {
  assert.equal(new Set(toolNames).size, toolNames.length);
});

for (const [label, relPath] of [
  ['stdio server', 'src/server.ts'],
  ['cloudflare worker', 'worker/index.ts'],
]) {
  test(`${label} dispatches every defined tool`, () => {
    const dispatched = caseLabels(relPath);
    const missing = toolNames.filter((name) => !dispatched.has(name));
    assert.deepEqual(missing, [], `${label} has no case for: ${missing.join(', ')}`);
  });
}

test('every tool declares a description, annotations and an input schema', () => {
  for (const tool of TOOL_DEFINITIONS) {
    assert.ok(tool.description?.length > 20, `${tool.name} needs a real description`);
    assert.ok(tool.annotations?.title, `${tool.name} needs annotations.title`);
    assert.equal(tool.inputSchema?.type, 'object', `${tool.name} needs an object inputSchema`);
    for (const required of tool.inputSchema.required ?? []) {
      assert.ok(
        tool.inputSchema.properties?.[required],
        `${tool.name} requires "${required}" but never declares it`
      );
    }
  }
});

test('google business tools all take profile_id and location_id', () => {
  const gb = TOOL_DEFINITIONS.filter((t) => t.name.startsWith('google_business_'));
  assert.equal(gb.length, 25);
  for (const tool of gb) {
    assert.ok(tool.inputSchema.required.includes('profile_id'), `${tool.name} must require profile_id`);
    assert.ok(tool.inputSchema.required.includes('location_id'), `${tool.name} must require location_id`);
  }
});

// Annotation invariants matching the OpenAI plugin review rules:
// a read-only tool cannot be destructive, and tools scoped to the user's own
// account (every read here) are not "open world".
test('initialize_connection offers instagram facebook-login onboarding', () => {
  const connect = TOOL_DEFINITIONS.find((t) => t.name === 'profile_groups_initialize_connection');
  assert.deepEqual(connect.inputSchema.properties.onboarding.enum, ['api', 'business_app', 'instagram', 'facebook']);
});

test('ChatGPT Ads and X Ads are offered as ad networks', () => {
  const connect = TOOL_DEFINITIONS.find((t) => t.name === 'profile_groups_initialize_connection');
  assert.ok(connect.inputSchema.properties.api_key, 'local connect takes api_key for chatgpt_ads');
  for (const name of ['ads_accounts_list', 'ads_campaigns_list', 'ads_ads_list']) {
    const tool = TOOL_DEFINITIONS.find((t) => t.name === name);
    for (const platform of ['chatgpt_ads', 'twitter_ads']) {
      assert.ok(tool.inputSchema.properties.platform.enum.includes(platform), `${name} filters by ${platform}`);
    }
  }
  const preview = TOOL_DEFINITIONS.find((t) => t.name === 'ads_ad_preview');
  assert.ok(preview.inputSchema.properties.formats.items.enum.includes('CHAT_CARD'));
  assert.ok(preview.inputSchema.properties.formats.items.enum.includes('TWEET'));
});

test('read-only tools are neither destructive nor open-world', () => {
  // Keyword Planner lookups query Google's public market data from arbitrary seed
  // keywords or a URL, not the user's own account: the plugin portal scan wants
  // openWorldHint: true on them.
  const openWorldReads = new Set(['ads_keyword_ideas_generate', 'ads_keyword_historical_metrics']);
  for (const tool of TOOL_DEFINITIONS.filter((t) => t.annotations.readOnlyHint === true)) {
    assert.equal(tool.annotations.destructiveHint, false, `${tool.name} read-only but destructive`);
    assert.equal(tool.annotations.openWorldHint, openWorldReads.has(tool.name), `${tool.name} read-only open-world mismatch`);
  }
});

test('tools that publish or send to third-party platforms are marked destructive', () => {
  const irreversible = [
    'post_publish', 'post_delete', 'post_delete_on_platform',
    'comments_create', 'comments_delete', 'profile_comments_create', 'profile_comments_delete',
    'dm_message_send', 'dm_message_edit', 'dm_comment_private_reply',
    'google_business_media_create', 'google_business_media_delete',
    'post_publish_draft', 'comments_edit', 'google_business_place_action_link_update',
    'whatsapp_template_update', 'whatsapp_business_profile_update', 'whatsapp_business_profile_photo_update',
    'whatsapp_display_name_request_change', 'whatsapp_username_set', 'whatsapp_group_update',
    'whatsapp_group_participants_remove', 'whatsapp_group_invite_link_create', 'whatsapp_group_join_requests_reject',
    'dm_message_react', 'comments_like', 'whatsapp_users_block',
    'ads_post_boost', 'ads_ad_create', 'ads_campaign_create', 'ads_ad_set_create',
    'ads_ad_update', 'ads_ad_set_update', 'ads_campaign_update', 'ads_campaigns_update_statuses',
    'ads_ad_resume', 'ads_ad_set_resume', 'ads_campaign_resume',
    'ads_ad_delete', 'ads_ad_set_delete', 'ads_campaign_delete',
    'ads_keywords_create', 'ads_keyword_update', 'ads_keyword_delete',
    'facebook_page_update', 'profile_groups_initialize_connection',
  ];
  for (const name of irreversible) {
    const tool = TOOL_DEFINITIONS.find((t) => t.name === name);
    assert.ok(tool, `${name} missing`);
    assert.equal(tool.annotations.destructiveHint, true, `${name} should be destructiveHint: true`);
    assert.equal(tool.annotations.openWorldHint, true, `${name} should be openWorldHint: true`);
  }
});

test('whatsapp tools all take profile_id; phone-scoped ones also phone_number_id', () => {
  const wa = TOOL_DEFINITIONS.filter((t) => t.name.startsWith('whatsapp_'));
  assert.equal(wa.length, 37);
  const wabaLevel = /^whatsapp_(templates?_|dataset_|conversion_)/;
  for (const tool of wa) {
    assert.ok(tool.inputSchema.required.includes('profile_id'), `${tool.name} must require profile_id`);
    if (wabaLevel.test(tool.name)) {
      assert.ok(!tool.inputSchema.required.includes('phone_number_id'), `${tool.name} is WABA-level and must not require phone_number_id`);
    } else {
      assert.ok(tool.inputSchema.required.includes('phone_number_id'), `${tool.name} must require phone_number_id`);
    }
  }
});

test('instagram_available_audio requires profile_id', () => {
  const tool = TOOL_DEFINITIONS.find((t) => t.name === 'instagram_available_audio');
  assert.ok(tool, 'instagram_available_audio must be defined');
  assert.deepEqual(tool.inputSchema.required, ['profile_id']);
});

test('instagram reel audio params pass local validation', async () => {
  const { PostPublishSchema } = await import(join(root, 'dist/utils/validation.js'));
  const base = { content: 'x', profiles: ['instagram'] };
  const reel = { format: 'reel', audio_id: '123', audio_volume: 80, video_volume: 30, strip_audio: true };
  assert.ok(PostPublishSchema.safeParse({ ...base, platforms: { instagram: reel } }).success);
  assert.ok(PostPublishSchema.safeParse({
    ...base,
    platforms: { instagram: { user_tags: [{ username: 'a', x: 0.5, y: 0.5 }], made_with_ai: true } },
  }).success);
  assert.equal(PostPublishSchema.safeParse({ ...base, platforms: { instagram: { audio_volume: 0 } } }).success, false);
  assert.equal(PostPublishSchema.safeParse({ ...base, platforms: { instagram: { video_volume: 101 } } }).success, false);
});

test('twitter reply/quote/label params pass local validation', async () => {
  const { PostPublishSchema } = await import(join(root, 'dist/utils/validation.js'));
  const ok = (twitter) => PostPublishSchema.safeParse({ content: 'x', profiles: ['twitter'], platforms: { twitter } }).success;
  assert.ok(ok({ reply_settings: 'following', made_with_ai: true, paid_partnership: true }));
  assert.ok(ok({ format: 'poll', poll_options: ['a', 'b'], poll_duration_minutes: 60, reply_settings: 'verified' }));
  assert.ok(ok({ quote_tweet_id: 'https://x.com/postproxy/status/1895000000000000001?s=20' }));
  assert.ok(ok({ reply_to_tweet_id: '1895000000000000001' }));
  assert.equal(ok({ reply_settings: 'everyone' }), false);
  assert.equal(ok({ quote_tweet_id: 'not-a-tweet' }), false);
  assert.equal(ok({ reply_to_tweet_id: '1895000000000000001', reply_settings: 'following' }), false);
});

test('ads tools map onto /ads endpoints and never require profile_id', async () => {
  const { buildAdsRequest, isAdsTool } = await import(join(root, 'dist/tools/ads-definitions.js'));
  const ads = TOOL_DEFINITIONS.filter((t) => t.name.startsWith('ads_'));
  assert.equal(ads.length, 59);
  for (const tool of ads) {
    assert.ok(isAdsTool(tool.name), `${tool.name} has no route`);
    assert.ok(!tool.inputSchema.required.includes('profile_id'), `${tool.name} must not require profile_id`);
    assert.ok(tool.inputSchema.properties.profile_group_id, `${tool.name} must accept profile_group_id`);
    const args = Object.fromEntries(tool.inputSchema.required.map((key) => [key, 'x']));
    const request = buildAdsRequest(tool.name, args);
    assert.match(request.path, /^\/ads(\/|\?|$)/, `${tool.name} path`);
    assert.ok(!request.path.includes(':'), `${tool.name} left a path placeholder: ${request.path}`);
  }
});

test('ads requests split arguments into path, query, body and headers', async () => {
  const { buildAdsRequest } = await import(join(root, 'dist/tools/ads-definitions.js'));

  assert.deepEqual(
    buildAdsRequest('ads_ads_list', { status: ['active', 'paused'], per_page: 10, profile_group_id: 'g1', search: '' }),
    { method: 'GET', path: '/ads?profile_group_id=g1&status=active%2Cpaused&per_page=10' }
  );
  assert.deepEqual(buildAdsRequest('ads_ad_pause', { ad_id: 'K6mHNZ' }), {
    method: 'POST', path: '/ads/K6mHNZ/pause', body: {},
  });
  assert.deepEqual(
    buildAdsRequest('ads_post_boost', { ad_account_id: '1', post_id: 'p', budget: { amount: 10 }, idempotency_key: 'k' }),
    {
      method: 'POST', path: '/ads/boost_post',
      body: { ad_account_id: '1', post_id: 'p', budget: { amount: 10 } },
      headers: { 'Idempotency-Key': 'k' },
    }
  );
  assert.equal(
    buildAdsRequest('ads_keyword_delete', { keyword_id: '12~34', ad_account_id: '9' }).path,
    '/ads/keywords/12~34?ad_account_id=9'
  );
  assert.equal(buildAdsRequest('ads_account_get', { ad_account_id: '9', live: true }).path, '/ads/ad_accounts/9?live=true');
  assert.equal(buildAdsRequest('ads_account_identities', { ad_account_id: 'Yq7HnB' }).path, '/ads/ad_accounts/Yq7HnB/identities');
  assert.equal(
    buildAdsRequest('ads_campaigns_list', { has_delivery: true, sort: 'spend_desc', include_empty: false }).path,
    '/ads/campaigns?has_delivery=true&sort=spend_desc&include_empty=false'
  );
  assert.deepEqual(
    buildAdsRequest('ads_post_boost', { ad_account_id: 'a', post_id: 'p', attach_to: { ad_set_id: 's' } }).body,
    { ad_account_id: 'a', post_id: 'p', attach_to: { ad_set_id: 's' } }
  );
  assert.deepEqual(buildAdsRequest('ads_campaign_ad_schedule_update', { campaign_id: 'c', schedule: [] }).body, { schedule: [] });
  assert.equal(
    buildAdsRequest('ads_account_activity', { ad_account_id: 'Yq7HnB', from: '2026-12-01', limit: 50 }).path,
    '/ads/ad_accounts/Yq7HnB/activity?from=2026-12-01&limit=50'
  );
  assert.equal(
    buildAdsRequest('ads_account_advertisable_applications', { ad_account_id: 'Yq7HnB' }).path,
    '/ads/ad_accounts/Yq7HnB/advertisable_applications'
  );
  assert.deepEqual(buildAdsRequest('ads_account_assign_to_group', { ad_account_id: 'Yq7HnB', target_profile_group_id: 'g2' }), {
    method: 'PATCH', path: '/ads/ad_accounts/Yq7HnB/assign_ad_account_to_group', body: { target_profile_group_id: 'g2' },
  });
  assert.equal(buildAdsRequest('ads_alerts', { platform: 'meta_ads' }).path, '/ads/alerts?platform=meta_ads');
  assert.deepEqual(buildAdsRequest('ads_ad_import', { ad_account_id: 'Yq7HnB', platform_id: '120210000000000009' }), {
    method: 'POST', path: '/ads/import_ad_from_platform', body: { ad_account_id: 'Yq7HnB', platform_id: '120210000000000009' },
  });
  assert.throws(() => buildAdsRequest('ads_account_assign_to_group', { ad_account_id: 'a' }), /target_profile_group_id is required/);
  assert.throws(() => buildAdsRequest('ads_campaign_get', {}), /campaign_id is required/);
});

test('app promotion goal is offered on creates but not on boosts', () => {
  const goal = (name) => TOOL_DEFINITIONS.find((t) => t.name === name).inputSchema.properties.goal.enum;
  for (const name of ['ads_ad_create', 'ads_campaign_create', 'ads_ad_set_create']) {
    assert.ok(goal(name).includes('app_promotion'), `${name} takes app_promotion`);
    assert.ok(TOOL_DEFINITIONS.find((t) => t.name === name).inputSchema.properties.app, `${name} takes app`);
  }
  assert.ok(!goal('ads_post_boost').includes('app_promotion'));
});

test('first comment, cover and draft params pass local validation', async () => {
  const { PostPublishSchema } = await import(join(root, 'dist/utils/validation.js'));
  const ok = (platforms) => PostPublishSchema.safeParse({ content: 'x', profiles: ['p'], platforms }).success;
  assert.ok(ok({ facebook: { format: 'reel', cover_url: 'https://example.com/c.jpg', upload_as_draft: true, made_with_ai: true } }));
  assert.ok(ok({ linkedin: { cover_url: './cover.png' } }));
  assert.ok(ok({ youtube: { first_comment: 'hi', notify_subscribers: false } }));
  assert.ok(ok({ tiktok: { first_comment: 'hi' } }));
  assert.ok(ok({ threads: { first_comment: 'hi' } }));
  assert.equal(ok({ tiktok: { first_comment: 'x'.repeat(151) } }), false);
  assert.equal(ok({ threads: { first_comment: 'x'.repeat(501) } }), false);
  assert.equal(ok({ facebook: { upload_as_draft: 'yes' } }), false);
  assert.equal(ok({ facebook: { cover_url: 'not a url' } }), false);
});

test('audience tools send their arguments as a query string', async () => {
  const { PostProxyClient } = await import(join(root, 'dist/api/client.js'));
  const { handleInstagramAccountInsights } = await import(join(root, 'dist/tools/instagram.js'));
  const { handleLinkedinAudienceDemographics } = await import(join(root, 'dist/tools/linkedin.js'));
  const { handleGoogleBusinessVerificationRequest } = await import(join(root, 'dist/tools/google-business.js'));

  process.env.POSTPROXY_API_KEY = 'test-key';
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const client = new PostProxyClient('test-key', 'https://api.example.test/api');
    await handleInstagramAccountInsights(client, { profile_id: 'p1', from: '2026-11-01', metrics: ['reach', 'views'] });
    await handleLinkedinAudienceDemographics(client, { profile_id: 'p1', organization_id: '42', breakdown: 'seniority' });
    await handleGoogleBusinessVerificationRequest(client, {
      profile_id: 'p1', location_id: 'accounts/1/locations/2', method: 'SMS', phone_number: '+1 555',
    });
    await assert.rejects(
      handleLinkedinAudienceDemographics(client, { profile_id: 'p1', breakdown: 'seniority' }),
      /organization_id is required/
    );
  } finally {
    globalThis.fetch = realFetch;
  }

  assert.equal(calls.length, 3);
  assert.match(calls[0].url, /\/profiles\/p1\/instagram\/account_insights\?from=2026-11-01&metrics=reach%2Cviews$/);
  assert.match(calls[1].url, /\/profiles\/p1\/linkedin\/audience_demographics\?organization_id=42&breakdown=seniority$/);
  assert.match(calls[2].url, /\/profiles\/p1\/google_business\/request_verification$/);
  assert.equal(calls[2].method, 'POST');
  assert.deepEqual(JSON.parse(calls[2].body), { location_id: 'accounts/1/locations/2', method: 'SMS', phone_number: '+1 555' });
});
