# Postproxy MCP Server

MCP (Model Context Protocol) server for integrating [Postproxy](https://postproxy.dev/) API with Claude Code and other MCP clients. This server provides tools for publishing posts, checking statuses, managing social media profiles, comments and direct messages, and running paid ads (Meta, Google, LinkedIn, Pinterest, TikTok, ChatGPT and X Ads).

It runs two ways: as a local stdio server installed from npm (below), or as the hosted remote server at `https://mcp.postproxy.dev/mcp` (see [Remote Server](#remote-server)).

## Installation

### Global Installation

```bash
npm install -g postproxy-mcp
```

### Local Installation

```bash
npm install postproxy-mcp
```

Claude Code stores MCP server configuration under `~/.claude/plugins/`.
After installing postproxy-mcp, Claude will automatically detect the server on restart.

## Configuration

### Register MCP Server

After installing postproxy-mcp, register it with Claude Code using the `claude mcp add` command:

```bash
claude mcp add --transport stdio postproxy-mcp --env POSTPROXY_API_KEY=your-api-key --env POSTPROXY_BASE_URL=https://api.postproxy.dev/api -- postproxy-mcp
```

Replace `your-api-key` with your actual Postproxy API key.

The configuration will be automatically saved to `~/.claude/plugins/`. After running this command:

1. Restart your Claude Code session
2. Test the connection by asking Claude: "Check my Postproxy authentication status"
3. If tools are available, Claude will be able to use them automatically

### Alternative: Interactive Setup

For non-technical users, you can use the interactive setup command:

```bash
postproxy-mcp setup
```

or

```bash
postproxy-mcp-setup
```

This will guide you through the setup process step by step and register the server using `claude mcp add` automatically.

### Remote Server

The hosted server speaks streamable HTTP at `https://mcp.postproxy.dev/mcp`, so nothing needs to be installed. Authenticate with OAuth (the server supports dynamic client registration) or pass your API key as `Authorization: Bearer <key>` (the legacy `X-PostProxy-API-Key` header also works):

```bash
claude mcp add --transport http postproxy https://mcp.postproxy.dev/mcp --header "Authorization: Bearer your-api-key"
```

Differences from the local server:

- `media` takes URLs only, not local file paths. To attach a local file, use [`upload_create`](#upload_create).
- Steps that would ask for credentials or one-time codes in chat happen in the Postproxy web app instead: `whatsapp_number_register`, `whatsapp_number_request_verification_code` and `whatsapp_number_verify` are not exposed, and Bluesky and Telegram are connected from the app rather than with `profile_groups_initialize_connection`.

## Available Tools

### Authentication Tools

#### `auth_status`

Check authentication status, API configuration, and workspace information.

**Parameters**: None

**Returns**:
```json
{
  "authenticated": true,
  "base_url": "https://api.postproxy.dev/api",
  "profile_groups_count": 2
}
```

### Account Overview

#### `summary_get`

Answer "what's the status?" in one call — an activity snapshot for a time window instead of separate `history_list` / `comments_list` / `dm_chats_list` round trips.

**Parameters**:
- `window` (string, optional): `24h` (default), `7d`, or `30d`
- `from` (string, optional): ISO 8601 timestamp or bare date starting an explicit range. Overrides `window`, and the `*_previous` counts come back `null`
- `to` (string, optional): End of the explicit range. Defaults to now when only `from` is given
- `profile_group_id` (string, optional): Report on a single group. Omit to cover every group the key can reach

**Returns**:
```json
{
  "window": {
    "label": "24h",
    "from": "2026-08-17T09:00:00Z",
    "to": "2026-08-18T09:00:00Z",
    "previous_from": "2026-08-16T09:00:00Z",
    "backlog_from": "2026-07-19T09:00:00Z"
  },
  "posts": {
    "published": 4,
    "published_previous": 3,
    "failed": 1,
    "scheduled_ahead": 6,
    "next_scheduled_at": "2026-08-18T14:00:00Z",
    "by_platform": { "instagram": { "published": 4, "failed": 0 } }
  },
  "engagement": {
    "total": { "impressions": 48210, "likes": 1204 },
    "by_platform": { "instagram": { "impressions": 31002, "likes": 900 } },
    "posts_with_insights": 14
  },
  "comments": { "received": 96, "received_previous": 71, "awaiting_reply": 12, "by_platform": { "instagram": 61 } },
  "reviews": { "received": 7, "received_previous": 4, "awaiting_reply": 3 },
  "dms": { "inbound": 41, "outbound": 33, "chats_awaiting_reply": 5, "reply_window_closing": 2 },
  "api": { "calls": 812, "calls_previous": 640 }
}
```

**Notes**:
- **Post counts are posts**, so a post sent to three networks counts once and a thread counts once. `by_platform` counts per-network deliveries, so a 3-item X thread is 3 under `twitter`.
- **`engagement` is lifetime-to-date for posts published in the window**, not engagement earned during it — it sums each post's newest stats snapshot. A post published minutes ago may have no snapshot yet and won't be in `posts_with_insights`. Keys are the normalized metrics listed in [Stats Fields by Platform](#stats-fields-by-platform).
- **The `awaiting_reply` counts describe current state**, not the window — they don't change when you change `window`. They look back 30 days, returned as `window.backlog_from`. A comment counts as replied only when the reply came from you (via Postproxy or the profile itself); `chats_awaiting_reply` is derived from message timestamps, since Postproxy has no read/unread state.
- `reply_window_closing` counts chats with under 6 hours of their 24h messaging window left. Networks without a window (Telegram, Bluesky) are excluded.
- `engagement` is `null` when insights are off for the account; `dms` is `null` when DMs are off.
- Scoped like every other tool: a group-scoped key reports only its group.

### Profile Management

#### `profile_groups_list`

List all profile groups accessible with your API key. Profile groups are organizational containers (e.g. per brand or client) that hold related profiles. Use a group's `id` to filter `profiles_list` by `profile_group_id`.

**Parameters**: None

**Returns**:
```json
{
  "profile_groups": [
    {
      "id": "grp123abc",
      "name": "Main Brand",
      "profiles_count": 4
    }
  ]
}
```

#### `profile_groups_initialize_connection`

Generate a connect URL for a new profile in a profile group. The user opens the URL to finish the OAuth flow.

**Parameters**:
- `profile_group_id` (string, required): Profile group ID
- `platform` (string, required): Platform to connect (e.g. `instagram`, `linkedin`, `whatsapp`). An ads connection is its own profile: `meta_ads`, `google_ads`, `pinterest_ads`, `tiktok_ads`, `twitter_ads` (X Ads) or `chatgpt_ads` (`linkedin_ads` is in private testing and connects from the Postproxy app only).
- `onboarding` (string, optional): Instagram and WhatsApp only. **Instagram:** `instagram` (default) uses Instagram Login; `facebook` uses Facebook Login, for an Instagram professional account linked to a Facebook Page you manage. The profile is `platform: "instagram"` either way, and reconnecting with the other method updates the existing profile in place. **WhatsApp:** `api` or `business_app` (see [WhatsApp Business Management](#whatsapp-business-management)).
- `business` (object, optional): WhatsApp only. Pre-fills Meta's "Business profile" signup step when the user creates a new business portfolio: `name`, `email`, `website` (full `http(s)` URL — a public Instagram, Facebook or Google Business page works for a business without its own site), `country` (ISO 3166-1 alpha-2). All optional; invalid values return `422`. Each call replaces the stored values; leaving it out clears them.
- `identifier` + `app_password` (Bluesky) / `bot_token` (Telegram) / `api_key` (ChatGPT Ads: an Ads API key from ChatGPT Ads Manager > Settings; connects immediately, no URL): credentials, local server only

#### `profiles_list`

List all available social media profiles for posting.

**Parameters**:
- `profile_group_id` (string, optional): If provided, only profiles in this group are returned (use `profile_groups_list` to find group IDs)

**Returns**:
```json
{
  "profiles": [
    {
      "id": "profile-123",
      "name": "My Twitter Account",
      "platform": "twitter",
      "profile_group_id": "group-abc"
    }
  ]
}
```

#### `profiles_placements`

List available placements for a profile. For Facebook profiles, placements are business pages. For LinkedIn profiles, placements include the personal profile and organizations. For Pinterest profiles, placements are boards. For Telegram profiles, placements are channels the bot can post to. For Google Business profiles, placements are locations, returned as full resource paths (`accounts/X/locations/Y`) to pass as `location_id`. For WhatsApp profiles, placements are the phone numbers on the Business Account — the placement `id` is the `phone_number_id` every `whatsapp_*` tool and `dm_chat_create` take. Available for `facebook`, `linkedin`, `pinterest`, `telegram`, `google_business`, and `whatsapp` profiles.

**Parameters**:
- `profile_id` (string, required): Profile hashid

**Returns** (LinkedIn example):
```json
{
  "placements": [
    {
      "id": null,
      "name": "Personal Profile"
    },
    {
      "id": "108520199",
      "name": "Acme Marketing"
    }
  ]
}
```

**Notes**:
- If no placement is specified when creating a post:
  - **LinkedIn**: defaults to the personal profile
  - **Facebook**: defaults to a random connected page (if only one page is connected, no need to set a placement ID)
  - **Pinterest**: it fails
  - **Telegram**: it fails — `chat_id` is required on every post
  - **Google Business**: it fails — `location_id` is required on every post and on every `google_business_*` tool

#### `profiles_stats`

Get the follower/engagement timeseries for a profile. Snapshots are captured roughly every 23 hours, so you can plot follower growth and other trends over time. The `stats` fields are platform-native (not normalized) — see [Stats Fields by Platform](#stats-fields-by-platform) in the `post_stats` section for shape and add-on profile-level keys (`followers_count`, `followersCount`, etc.) per network.

**Parameters**:
- `profile_id` (string, required): Profile hashid
- `placement_id` (string, conditional): **Required** for `facebook`, `linkedin`, `telegram`, and `google_business` profiles. Get it from `profiles_placements`. Omit for `instagram`, `threads`, `youtube`, `twitter`, `tiktok`, `pinterest`, and `bluesky`.
- `from` (string, optional): ISO 8601 timestamp — only include snapshots recorded at or after this time
- `to` (string, optional): ISO 8601 timestamp — only include snapshots recorded at or before this time

**Returns** (LinkedIn example):
```json
{
  "data": {
    "profile_id": "prof_li_001",
    "platform": "linkedin",
    "placement_id": "108520199",
    "records": [
      { "stats": { "followerCount": 4500, "shareCount": 8, "likeCount": 80 }, "recorded_at": "2026-05-09T08:00:00Z" },
      { "stats": { "followerCount": 4520, "shareCount": 9, "likeCount": 90 }, "recorded_at": "2026-05-10T08:00:00Z" }
    ]
  }
}
```

For non-placement networks (e.g. Bluesky), omit `placement_id`:
```json
{
  "data": {
    "profile_id": "prof_bsky_001",
    "platform": "bluesky",
    "placement_id": null,
    "records": [
      { "stats": { "followersCount": 8800, "postsCount": 40 }, "recorded_at": "2026-05-09T08:00:00Z" }
    ]
  }
}
```

### Post Management

#### `post_publish`

Publish a post to specified social media profiles.

**YouTube posts need the user's approval.** YouTube's rules require the user to approve each upload, so a post that targets a YouTube profile is always saved as a draft, on every network it targets. `schedule`, `queue_id` and `queue_priority` are dropped. The user opens `approval_url`, reviews the post (including any `first_comment`) and clicks **Publish**, or approves it and has the agent call `post_publish_draft`. To publish or schedule on other networks without waiting, send YouTube as a separate post.

```json
{
  "post_id": "abc123",
  "status": "pending",
  "draft": true,
  "requires_user_approval": true,
  "approval_url": "https://app.postproxy.dev/posts/abc123",
  "ignored_parameters": ["schedule"],
  "message": "Saved as a draft, not published. ..."
}
```

**Parameters**:
- `content` (string, required): Post content text
- `profiles` (string[], required): Array of profile IDs (hashids) or platform names (e.g., `"linkedin"`, `"instagram"`, `"twitter"`). When using platform names, posts to the first connected profile for that platform.
- `schedule` (string, optional): ISO 8601 scheduled time
- `media` (string[], optional): Array of media URLs or local file paths
- `idempotency_key` (string, optional): Idempotency key for deduplication
- `require_confirmation` (boolean, optional): If true, return summary without publishing
- `draft` (boolean, optional): If true, creates a draft post that won't publish automatically. Always true when a YouTube profile is targeted.
- `queue_id` (string, optional): Queue ID to add the post to. The queue will automatically assign a timeslot. Do not use together with `schedule`.
- `queue_priority` (string, optional): Priority when adding to a queue: `high`, `medium` (default), or `low`
- `thread` (array, optional): Thread child posts, X/Twitter and Threads only. Each item is `{ body, media? }`; the parent is published first, then each child as a reply in order.
- `platforms` (object, optional): Platform-specific parameters. Key is platform name (e.g., "instagram", "youtube", "tiktok"), value is object with platform-specific options. See [Platform Parameters Reference](https://postproxy.dev/reference/platform-parameters/) for full documentation.

  Example:
  ```json
  {
    "instagram": {
      "format": "reel",
      "collaborators": ["username1", "username2"],
      "first_comment": "Link in bio!"
    },
    "youtube": {
      "title": "My Video Title",
      "privacy_status": "public"
    },
    "tiktok": {
      "privacy_status": "PUBLIC_TO_EVERYONE",
      "auto_add_music": true
    }
  }
  ```

**Returns**:
```json
{
  "post_id": "job-123",
  "accepted_at": "2024-01-01T12:00:00Z",
  "status": "pending",
  "draft": true
}
```

**Note on draft posts**: If you request a draft post (`draft: true`) but the API returns `draft: false`, a `warning` field will be included in the response indicating that the API may have ignored the draft parameter. This can happen if the API does not support drafts with certain parameters (e.g., media attachments) or under specific conditions. Check the `warning` field in the response for details.

#### `post_update`

Update an existing post. Only drafts and scheduled posts (more than 5 minutes before publish) can be updated. The exception is `comment_dm`: on a published or imported post, send only `platforms.instagram.comment_dm` and/or `platforms.facebook.comment_dm` (`null` turns it off).

**Parameters**:
- `post_id` (string, required): Post ID to update
- `content`, `profiles`, `schedule`, `draft`, `media`, `platforms`, `thread`, `queue_id`, `queue_priority` (optional): Same as in `post_publish`. Send only the fields to change; omitted fields are left as they are.

A draft that targets YouTube stays a draft, and the response includes `approval_url`. A scheduled post that targets YouTube can only be changed in the Postproxy app.

#### `upload_create`

Create a temporary upload URL for a local file when running against the **remote** server, which cannot read local paths. Returns `key`, `upload_url`, `browser_url`, `expires_in` and `instructions`.

1. Call `upload_create`.
2. POST the file as `multipart/form-data` (field `file`) to `upload_url`; it responds with `{"url": "https://..."}`.
3. Pass that `url` in `media` of `post_publish` / `post_update`.

The upload host is `tmpfiles.postproxy.dev`, so it must be allowed by the sandbox's network egress rules. If the client cannot reach it, give the user `browser_url` to upload the file in a browser and paste back the resulting URL. With the local stdio server, pass local file paths in `media` directly instead.

**Parameters**: None

#### `post_status`

Get status of a published post by job ID.

**Parameters**:
- `post_id` (string, required): Post ID from post.publish response

**Returns**:
```json
{
  "post_id": "job-123",
  "overall_status": "complete",
  "draft": false,
  "status": "processed",
  "content": "Full post body as submitted...",
  "scheduled_at": "2024-01-02T09:00:00Z",
  "created_at": "2024-01-01T12:00:00Z",
  "source": "postproxy",
  "queue_id": null,
  "platforms": [
    {
      "platform": "twitter",
      "status": "published",
      "url": "https://twitter.com/status/123",
      "post_id": "123",
      "error": null,
      "attempted_at": "2024-01-01T12:00:00Z"
    }
  ]
}
```

`scheduled_at` is `null` for posts published immediately. Platform `url` is the published permalink (null until published).

**Status values**:
- `overall_status`: `"draft"`, `"pending"`, `"processing"`, `"complete"`, `"failed"`
- Platform `status`: `"pending"`, `"processing"`, `"published"`, `"failed"`, `"deleted"`
- Platform `error`: Error message if publishing failed (null if successful)

#### `post_publish_draft`

Publish a draft post. Only posts with `draft: true` status can be published using this endpoint. Publish a post that targets YouTube only after the user has reviewed it and explicitly approved it: YouTube's rules require the user's approval for each upload.

**Parameters**:
- `post_id` (string, required): Post ID of the draft post to publish

**Returns**:
```json
{
  "post_id": "job-123",
  "status": "processed",
  "draft": false,
  "scheduled_at": null,
  "created_at": "2024-01-01T12:00:00Z",
  "message": "Draft post published successfully"
}
```

#### `post_delete`

Delete a post by job ID.

**Parameters**:
- `post_id` (string, required): Post ID to delete
- `delete_on_platform` (boolean, optional): If true, also delete the post from every platform it was published to before removing it from Postproxy. Default `false`.

**Returns**:
```json
{
  "post_id": "job-123",
  "deleted": true
}
```

#### `post_delete_on_platform`

Delete a published post from the social platforms **without** removing it from Postproxy. Runs asynchronously. With no scope it deletes from every platform the post was published to.

Supported: Facebook, Threads, X (Twitter), LinkedIn, Pinterest, YouTube. Not supported: Instagram, TikTok.

**Parameters**:
- `post_id` (string, required): Post ID
- `post_profile_id` (string, optional): Only this post profile, including its whole thread (parent and children)
- `profile_id` (string, optional): Only this profile
- `network` (string, optional): Only this network (e.g. `twitter`, `facebook`, `threads`, `linkedin`, `pinterest`, `youtube`)

#### `post_stats`

Get stats snapshots for one or more posts. Returns all matching snapshots so you can see trends over time. Supports filtering by profiles/networks and timespan.

**Parameters**:
- `post_ids` (string[], required): Array of post hashids (max 50)
- `profiles` (string, optional): Comma-separated list of profile hashids or network names (e.g. `instagram,twitter` or `abc123,def456` or mixed)
- `from` (string, optional): ISO 8601 timestamp — only include snapshots recorded at or after this time
- `to` (string, optional): ISO 8601 timestamp — only include snapshots recorded at or before this time

**Returns**:
```json
{
  "data": {
    "abc123": {
      "platforms": [
        {
          "profile_id": "prof_abc",
          "platform": "instagram",
          "records": [
            {
              "stats": {
                "impressions": 1200,
                "likes": 85,
                "comments": 12,
                "saved": 8
              },
              "recorded_at": "2026-02-20T12:00:00Z"
            }
          ]
        }
      ]
    }
  }
}
```

**Stats fields by platform**:
| Platform | Fields |
|----------|--------|
| Instagram | `impressions`, `likes`, `comments`, `saved`, `profile_visits`, `follows` |
| Facebook | `impressions`, `clicks`, `likes` |
| Threads | `impressions`, `likes`, `replies`, `reposts`, `quotes`, `shares` |
| Twitter | `impressions`, `likes`, `retweets`, `comments`, `quotes`, `saved` |
| YouTube | `impressions`, `likes`, `comments`, `saved` |
| LinkedIn | `impressions` |
| TikTok | `impressions`, `likes`, `comments`, `shares` |
| Pinterest | `impressions`, `likes`, `comments`, `saved`, `outbound_clicks` |

**Notes**: Instagram stories do not return stats. TikTok stats require the post to have a public ID.

### Queue Management

#### `queues_list`

List all posting queues. Queues automatically schedule posts into recurring weekly timeslots with priority-based ordering.

**Parameters**:
- `profile_group_id` (string, optional): Filter queues by profile group

**Returns**:
```json
{
  "queues": [
    {
      "id": "q1abc",
      "name": "Morning Posts",
      "description": "Daily morning content",
      "timezone": "America/New_York",
      "enabled": true,
      "jitter": 10,
      "profile_group_id": "pg123",
      "timeslots": ["Monday at 09:00 (id: 1)", "Wednesday at 09:00 (id: 2)"],
      "posts_count": 5
    }
  ]
}
```

#### `queues_get`

Get details of a single posting queue including its timeslots and post count.

**Parameters**:
- `queue_id` (string, required): Queue ID

#### `queues_create`

Create a new posting queue with weekly timeslots.

**Parameters**:
- `profile_group_id` (string, required): Profile group ID to connect the queue to (use `profiles_list` to find this)
- `name` (string, required): Queue name
- `description` (string, optional): Optional description
- `timezone` (string, optional): IANA timezone name (e.g. `America/New_York`). Default: `UTC`
- `jitter` (number, optional): Random offset in minutes (0–60) applied to scheduled times for natural posting patterns. Default: `0`
- `timeslots` (array, optional): Initial weekly timeslots. Each object has `day` (0=Sunday through 6=Saturday) and `time` (24-hour `HH:MM` format)

**Example**:
```json
{
  "profile_group_id": "pg123",
  "name": "Weekday Mornings",
  "timezone": "America/New_York",
  "jitter": 10,
  "timeslots": [
    { "day": 1, "time": "09:00" },
    { "day": 2, "time": "09:00" },
    { "day": 3, "time": "09:00" },
    { "day": 4, "time": "09:00" },
    { "day": 5, "time": "09:00" }
  ]
}
```

#### `queues_update`

Update a queue's settings, timeslots, or pause/unpause it. Changes to timezone or timeslots trigger rearrangement of all queued posts.

**Parameters**:
- `queue_id` (string, required): Queue ID to update
- `name` (string, optional): New queue name
- `description` (string, optional): New description
- `timezone` (string, optional): IANA timezone name
- `enabled` (boolean, optional): Set to `false` to pause the queue, `true` to unpause
- `jitter` (number, optional): Random offset in minutes (0–60)
- `timeslots` (array, optional): Timeslots to add or remove. To add: `{ "day": 1, "time": "09:00" }`. To remove: `{ "id": 42, "_destroy": true }`.

#### `queues_delete`

Delete a posting queue. Posts in the queue will have their queue reference removed but will not be deleted.

**Parameters**:
- `queue_id` (string, required): Queue ID to delete

#### `queues_next_slot`

Get the next available timeslot for a queue.

**Parameters**:
- `queue_id` (string, required): Queue ID

**Returns**:
```json
{
  "next_slot": "2026-03-11T14:00:00Z"
}
```

#### Adding Posts to a Queue

When publishing a post with `post_publish`, you can add it to a queue instead of scheduling it manually:

- `queue_id` (string, optional): Queue ID to add the post to. The queue will automatically assign a timeslot. Do not use together with `schedule`.
- `queue_priority` (string, optional): Priority level: `high`, `medium` (default), or `low`. Higher priority posts get earlier timeslots.

**Example**:
```json
{
  "content": "Queued post content",
  "profiles": ["twitter", "linkedin"],
  "queue_id": "q1abc",
  "queue_priority": "high"
}
```

### Comment Management

#### `comments_list`

List comments on a published post. Returns paginated top-level comments with nested replies.

**Parameters**:
- `post_id` (string, required): Post ID
- `profile_id` (string, required): Profile ID to identify which platform's comments to retrieve
- `page` (number, optional): Page number, zero-indexed (default: 0)
- `per_page` (number, optional): Number of top-level comments per page (default: 20)
- `from` (string, optional): ISO 8601 date/time — only comments received at or after this point
- `to` (string, optional): ISO 8601 date/time — only comments received at or before this point

`from`/`to` filter on when Postproxy received the comment, not the platform's `posted_at` (which isn't always populated). A bare date such as `2026-03-25` means that date's start of day. The filter applies to top-level comments only — a comment in range still returns its full `replies` array.

**Returns**:
```json
{
  "total": 42,
  "page": 0,
  "per_page": 20,
  "data": [
    {
      "id": "cmt_abc123",
      "external_id": "17858893269123456",
      "body": "Great post!",
      "status": "synced",
      "author_username": "someuser",
      "like_count": 3,
      "is_hidden": false,
      "posted_at": "2026-03-25T10:00:00.000Z",
      "replies": [
        {
          "id": "cmt_def456",
          "body": "Thanks!",
          "author_username": "author",
          "parent_external_id": "17858893269123456"
        }
      ]
    }
  ]
}
```

Comment objects may also include an `attachments` array (media on the comment — `image`, `video`, `audio`, `gif`, `external`, `file`), each with `id`, `type`, `url`, `status`, and `external_id`. Populated for Facebook, Threads, and Bluesky; Instagram, YouTube, and LinkedIn comments are text-only. The array is empty when there is no media.

#### `comments_get`

Get a single comment with its replies.

**Parameters**:
- `post_id` (string, required): Post ID
- `comment_id` (string, required): Comment ID (Postproxy ID or platform external ID)
- `profile_id` (string, required): Profile ID

#### `comments_create`

Create a comment or reply on a published post. The comment is published to the platform asynchronously. Not available for YouTube, whose comments are read-only through this server.

**Parameters**:
- `post_id` (string, required): Post ID
- `profile_id` (string, required): Profile ID
- `text` (string, required unless `media` is sent): Comment text content
- `parent_id` (string, optional): ID of comment to reply to (Postproxy ID or external ID). Omit to comment on the post itself.
- `media` (array, optional): One attachment as a public URL. Facebook accepts an image (including GIF); Threads accepts an image or a video; other platforms return `422`. The attachment shows `status: "pending"` until the URL has been downloaded.

**Returns**:
```json
{
  "id": "cmt_ghi789",
  "body": "Thanks for the feedback everyone!",
  "status": "pending",
  "external_id": null
}
```

The comment is created with `status: "pending"`. Once published to the platform, it becomes `"published"`. If publishing fails, it becomes `"failed"`.

#### `comments_delete`

Delete a comment from the platform asynchronously. Supported on Instagram, Facebook, and LinkedIn. Not supported on Threads, and not available for YouTube through this server.

**Parameters**:
- `post_id` (string, required): Post ID
- `comment_id` (string, required): Comment ID (Postproxy ID or external ID)
- `profile_id` (string, required): Profile ID

#### `comments_edit`

Edit the text of a comment you published, asynchronously. Supported on Facebook only. Returns `{ accepted: true }`; the outcome arrives via `comment.edited` / `comment.edit_failed` webhooks.

**Parameters**:
- `post_id` (string, required): Post ID
- `comment_id` (string, required): Comment ID (Postproxy ID or external ID)
- `profile_id` (string, required): Profile ID
- `body` (string, required): New comment text

#### `comments_hide`

Hide a comment on the platform asynchronously. Supported on Instagram, Facebook, and Threads.

**Parameters**:
- `post_id` (string, required): Post ID
- `comment_id` (string, required): Comment ID
- `profile_id` (string, required): Profile ID

#### `comments_unhide`

Unhide a previously hidden comment. Supported on Instagram, Facebook, and Threads.

**Parameters**:
- `post_id` (string, required): Post ID
- `comment_id` (string, required): Comment ID
- `profile_id` (string, required): Profile ID

#### `comments_like`

Like a comment on the platform asynchronously. Currently only supported on Facebook.

**Parameters**:
- `post_id` (string, required): Post ID
- `comment_id` (string, required): Comment ID
- `profile_id` (string, required): Profile ID

#### `comments_unlike`

Remove a like from a comment. Currently only supported on Facebook.

**Parameters**:
- `post_id` (string, required): Post ID
- `comment_id` (string, required): Comment ID
- `profile_id` (string, required): Profile ID

#### Platform Support

| Action | Instagram | Facebook | Threads | YouTube | LinkedIn |
|--------|-----------|----------|---------|---------|----------|
| List | Yes | Yes | Yes | Yes | Yes |
| Reply | Yes | Yes | Yes | No* | Yes |
| Delete | Yes | Yes | No | No* | Yes |
| Hide/Unhide | Yes | Yes | Yes | No | No |
| Like/Unlike | No | Yes | No | No | No |

\* YouTube comments can be read here, but must be written, edited or deleted in YouTube or the Postproxy app.

### Direct Messages

1:1 messaging (chats and messages) on DM-capable profiles. Supported on Facebook (Messenger), Instagram (DMs), Telegram (Bot DMs), Bluesky, and WhatsApp. Outbound sends are processed asynchronously (returned with `status: "pending"`). Meta's 24h messaging window applies to Facebook/Instagram — a human replying to the participant's own inquiry can pass `tag: "HUMAN_AGENT"` to send outside it (up to 7 days, never for promotional or automated content); Telegram and Bluesky have no window. On WhatsApp the window is re-opened only by sending an **approved template** (`template`) or a `category: "utility"` text — see [WhatsApp Business Management](#whatsapp-business-management) for the rest of the WhatsApp surface.

#### `dm_chats_list`

List chats for a profile, ordered by most recent activity.

**Parameters**:
- `profile_id` (string, required): Profile ID (Facebook, Instagram, Telegram, Bluesky, or WhatsApp)
- `page` (number, optional): Page number, zero-indexed (default: 0)
- `per_page` (number, optional): Items per page (default: 20)
- `before` / `after` (string, optional): ISO 8601 timestamp filters on `last_message_at`

WhatsApp chats also carry `external_placement_id` (the phone number the chat belongs to), `group` (`true` for group chats) and `within_messaging_window`.

#### `dm_chat_create`

Find or create a chat for a participant (idempotent — returns the existing chat if one exists). Use before messaging a participant the profile hasn't messaged yet.

**Parameters**:
- `profile_id` (string, required): Profile ID
- `participant_external_id` (string, required): Platform participant ID (IG-scoped user ID, Facebook PSID, Telegram user id, Bluesky DID, or a WhatsApp phone number with country code — non-digits are stripped)
- `placement_id` (string, optional): Placement id from `profiles_placements`. **Required on WhatsApp** (the phone number the chat is on); optional on Facebook (page id)
- `participant_username` (string, optional)
- `participant_name` (string, optional)

A brand-new WhatsApp conversation has no open messaging window, so the first send into it must be a `template` (see `dm_message_send`).

#### `dm_chat_get`

Get a single chat by Postproxy ID or platform `external_conversation_id`.

**Parameters**:
- `chat_id` (string, required): Chat ID or external conversation ID

#### `dm_messages_list`

List messages in a chat, most recent first.

**Parameters**:
- `chat_id` (string, required): Chat ID or external conversation ID
- `page` (number, optional): Page number, zero-indexed (default: 0)
- `per_page` (number, optional): Items per page (default: 20)
- `direction` (string, optional): `inbound` or `outbound`
- `status` (string, optional): Filter by message status

#### `dm_message_send`

Send an outbound message. Provide **exactly one** of `body` (text), `media` (a single attachment), or — on WhatsApp — `template`, `interactive`, `location` or `contacts`.

**Parameters**:
- `chat_id` (string, required): Chat ID or external conversation ID
- `body` (string, optional): Message text (required when nothing else is sent; on WhatsApp it may also accompany `media` as the caption)
- `media` (string[], optional): Up to one attachment as a URL or local file path. Not supported on Bluesky. (The remote/Worker MCP accepts URLs only.) WhatsApp limits: image 5MB jpeg/png, video 16MB mp4/3gpp, audio 16MB, document 100MB.
- `tag` (string, optional): `HUMAN_AGENT` to send outside the 24h window — extends it to 7 days from the participant's last inbound message (Facebook/Instagram only). Meta restricts it to a **human** replying to the participant's own inquiry; using it for marketing, offers, or automated re-engagement can get that Page / Instagram account's messaging capability suspended. Past 7 days Meta rejects the send and the message lands in `status: failed` with the platform error in `error_details`.
- `reply_to_external_id` (string, optional): **Telegram, WhatsApp & Instagram** — platform message id (Telegram `message_id`, WhatsApp `wamid`, Instagram `mid`) to quote / thread under
- `reply_markup` (object, optional): **Telegram only** — inline/reply keyboard payload
- `quick_replies` (object[], optional): **Facebook & Instagram only** — up to 13 tappable chips above the participant's composer. Each `{ title, payload }`.
- `buttons` (object[], optional): **Facebook & Instagram only** — up to 3 buttons attached to the message. Each `{ type: "web_url", title, url }` or `{ type: "postback", title, payload }`.
- `card` (object, optional): **Facebook & Instagram only** — extra fields for the card carrying `buttons` (`subtitle`, `image_url`, `default_action`). Requires `buttons`.
- `template` (object, optional): **WhatsApp only** — send an approved template: `{ id | name, language, variables[], button_params[], header_media, header_location }`. The only way to message outside the 24h window or to open a new conversation.
- `interactive` (object, optional): **WhatsApp only** — Meta-shaped interactive message (reply buttons, list, cta_url, product, flow, location request), passed through unchanged
- `location` (object, optional): **WhatsApp only** — `{ latitude, longitude, name, address }`
- `contacts` (object[], optional): **WhatsApp only** — contact cards in Meta's `contacts` shape
- `category` (string, optional): **WhatsApp only** — `"utility"` marks a plain text send as a utility Direct Send that may go outside the window without a template
- `link_preview` (boolean, optional): **WhatsApp only** — `false` suppresses the URL preview on a text message
- `voice_note` (boolean, optional): **WhatsApp only** — deliver an OGG/Opus audio attachment as a voice note
- `filename` (string, optional): **WhatsApp only** — display name for a document attachment

##### Quick replies and buttons

**Facebook Messenger and Instagram Direct only** — on Telegram use `reply_markup` instead (passing these returns a `422`). Quick replies are ephemeral chips that vanish once one is tapped; buttons stay attached to the message in the thread.

| | `quick_replies` | `buttons` |
|---|---|---|
| Max per send | 13 | 3 |
| `title` | required, ≤20 chars | required, ≤20 chars |
| `payload` | required, ≤1000 chars | required for `postback`, ≤1000 chars |
| `url` | — | required for `web_url`, must be `https://` |
| Needs `body` | no | yes, and `body` is capped at **80** chars |
| With `media` | Facebook only | not allowed |

```json
{
  "chat_id": "chat_xyz789",
  "body": "What can I help with?",
  "quick_replies": [
    { "title": "Track order", "payload": "TRACK" },
    { "title": "Talk to support", "payload": "HELP" }
  ]
}
```

```json
{
  "chat_id": "chat_xyz789",
  "body": "Nike Air Max",
  "card": { "subtitle": "$129 · Arriving Friday", "image_url": "https://cdn.example.com/shoe.png" },
  "buttons": [
    { "type": "web_url", "title": "Buy now", "url": "https://shop.example.com/p/air-max" },
    { "type": "postback", "title": "Notify me", "payload": "NOTIFY:air-max" }
  ]
}
```

Buttons are delivered as a Meta generic template whose element title is your `body` — that's where the 80-character cap comes from. Instagram is stricter than Messenger: it delivers quick replies only on a plain-text message, so `quick_replies` with `media` or with `buttons` returns `422` there.

**Receiving taps**: a tapped chip or button postback arrives as an **inbound message** carrying `tapped_action`: `{ "kind": "quick_reply" | "postback" | "callback_query", "payload": "...", "title": "..." }`. Read it from `dm_messages_list` / `dm_message_get` instead of digging through `platform_data`. Instagram ice-breaker taps and Telegram callback queries normalize to the same field.

##### WhatsApp templates and interactive messages

A WhatsApp number can only send free-form text, media, `interactive`, `location` and `contacts` while the participant's 24h window is open (`within_messaging_window` on the chat). Outside it — including a conversation you start yourself — send an **approved template**. `variables` fill the placeholders in order (header text vars first, then body vars, then dynamic URL button vars) and must match the template's `variable_count` from `whatsapp_templates_list`; the rendered body is stored on the message.

```json
{
  "chat_id": "chat_wa1",
  "template": {
    "name": "order_update",
    "language": "en_US",
    "variables": ["Ana", "ORD-12345"]
  }
}
```

Templates with a media header take `header_media: { "link": "https://..." }`; a location header takes `header_location`; URL / copy-code / flow buttons take `button_params: [{ "index": 0, "sub_type": "url", "parameters": [{ "type": "text", "text": "12345" }] }]`.

Inside the window, `interactive` is Meta's own object — reply buttons (up to 3), a list (up to 10 rows), a CTA URL, a product card, a flow or a location request:

```json
{
  "chat_id": "chat_wa1",
  "interactive": {
    "type": "button",
    "body": { "text": "Ready to confirm your booking?" },
    "action": {
      "buttons": [
        { "type": "reply", "reply": { "id": "confirm", "title": "Confirm" } },
        { "type": "reply", "reply": { "id": "reschedule", "title": "Reschedule" } }
      ]
    }
  }
}
```

A tap comes back as an inbound message whose `body` is the tapped title, with the reply `id` under `platform_data.interactive`. Facebook/Instagram `quick_replies` / `buttons` return `422` on WhatsApp, and `template` / `interactive` / `location` / `contacts` / `category` return `422` on every other network.

#### `dm_message_get`

Get a single message by Postproxy ID or platform `external_id`.

**Parameters**:
- `message_id` (string, required): Message ID or external ID

#### `dm_message_edit`

Edit a previously-sent outbound message. **Telegram only.** Provide `body` and/or `reply_markup` (pass `{}` to clear the keyboard); at least one is required.

**Parameters**:
- `message_id` (string, required): Message ID or external ID
- `body` (string, optional): New text/caption
- `reply_markup` (object, optional): New keyboard (or `{}` to remove)

#### `dm_message_react` / `dm_message_unreact`

Add or remove your business account's reaction on a message. **Facebook Messenger, Instagram Direct and WhatsApp.**

**Parameters** (`dm_message_react`):
- `message_id` (string, required): Message ID or external ID
- `reaction` (string, optional): Named reaction (default `love`). Ignored on WhatsApp
- `emoji` (string, optional): Unicode emoji. Required on WhatsApp (any emoji)

**Parameters** (`dm_message_unreact`):
- `message_id` (string, required)

#### `dm_chat_archive` / `dm_chat_unarchive`

Archive (mute) or unarchive (unmute) a chat. **Bluesky only.** Returns the chat with `archived` set.

**Parameters**:
- `chat_id` (string, required): Chat ID or external conversation ID

#### `dm_chat_mark_read`

Mark a chat as read. On WhatsApp this sends the read receipt (blue ticks) for the newest inbound message; on other networks it only stamps `metadata.read_at`. Returns the chat.

**Parameters**:
- `chat_id` (string, required): Chat ID or external conversation ID

#### `dm_comment_private_reply`

Send a DM to the author of a comment, in reply to that comment (Meta "Private Replies"). Bypasses the 24h window (comments up to 7 days old) and creates/reuses a chat automatically. One private reply per comment, ever. **Instagram and Facebook only.**

**Parameters**:
- `post_id` (string, required): Post ID
- `comment_id` (string, required): Comment ID or external ID
- `profile_id` (string, required): Profile ID (Instagram or Facebook)
- `text` (string, required): DM text
- `quick_replies` (array, optional): Up to 13 chips — same shape as `dm_message_send`
- `buttons` (array, optional): Up to 3 buttons — same shape as `dm_message_send`; caps `text` at 80 characters
- `card` (object, optional): Card styling for `buttons` (`subtitle`, `image_url`, `default_action`)

Interactive elements follow the same rules as `dm_message_send` — on Instagram, `quick_replies` and `buttons` are mutually exclusive. Media attachments are not available on private replies.

#### Thread control (Facebook & Instagram)

Meta lets several apps share a Page's or Instagram account's inbox (Postproxy, Meta's inbox, chatbots like ManyChat), but only one controls a conversation at a time. Messages still reach Postproxy while another app holds it, but sends are rejected until control comes back.

| Tool | Purpose |
|------|---------|
| `dm_chat_thread_control_pass` | Hand the conversation to `target_app_id` (Page Inbox `263902037430900`, Instagram Inbox `1217981644879628`) |
| `dm_chat_thread_control_take` | Take it back from whichever app holds it — needs Conversation Routing on the Page; Facebook and Facebook-Login Instagram only |
| `dm_chat_thread_control_release` | Give up control; the conversation goes idle |
| `dm_chat_thread_control_request` | Ask the owner app to pass it — only when the Page does **not** use Conversation Routing; Facebook and Facebook-Login Instagram only |
| `dm_chat_thread_owner` | Ask Meta who controls the conversation now (`{ app_id, expires_at }`, both `null` when idle) |

Each takes `chat_id` and an optional `metadata` note forwarded to the receiving app. The four control actions return the chat with `metadata.thread_control` refreshed.

#### Platform Support

| Action | Facebook | Instagram | Telegram | Bluesky | WhatsApp |
|--------|----------|-----------|----------|---------|----------|
| List/Send/Get | Yes | Yes | Yes | Yes | Yes |
| Media attachment | Yes | Yes | Yes | No | Yes (caption allowed) |
| Edit message | No | No | Yes | No | No |
| React/Unreact | Yes | Yes | No | No | Yes (`emoji`) |
| Archive/Unarchive | No | No | No | Yes | No |
| Mark read (receipt sent) | local only | local only | local only | local only | Yes |
| Private reply to comment | Yes | Yes | No | No | No |
| `tag` (24h window) | Yes | Yes | n/a | n/a | No — use `template` / `category: utility` |
| `reply_to_external_id` | No | Yes | Yes | No | Yes |
| `reply_markup` | No | No | Yes | No | No |
| `quick_replies` / `buttons` / `card` | Yes | Yes (text-only) | No | No | No — use `interactive` |
| `template` / `interactive` / `location` / `contacts` | No | No | No | No | Yes |
| `tapped_action` on inbound taps | Yes | Yes | Yes | No | No (see `platform_data.interactive`) |

### History

#### `history_list`

List recent post jobs.

**Parameters**:
- `limit` (number, optional): Maximum number of jobs to return (default: 10)

**Returns**:
```json
{
  "jobs": [
    {
      "post_id": "job-123",
      "content": "Full post body as submitted...",
      "content_preview": "Post content preview...",
      "created_at": "2024-01-01T12:00:00Z",
      "overall_status": "complete",
      "status": "processed",
      "scheduled_at": "2024-01-02T09:00:00Z",
      "draft": false,
      "source": "postproxy",
      "queue_id": null,
      "platforms_count": 2,
      "platforms": [
        {
          "platform": "twitter",
          "status": "published",
          "url": "https://x.com/user/status/123"
        }
      ]
    }
  ]
}
```

`scheduled_at` is `null` for posts that were published immediately. `status` is the raw API status (`draft`, `scheduled`, `processing`, `processed`, …), while `overall_status` folds platform outcomes into a single verdict.

> **Note**: Postproxy's `/posts` API does not return profile identity (profile ID or name) per platform — only the network. Use `profiles_list` to map networks to connected profiles.

### Google Business Profile Management

These edit the Google business listing itself — hours, attributes, services, food menus, action links and profile photos — as opposed to publishing local posts to it (that's `post_publish` with platform `google_business`).

Three rules apply to every tool in this group:

1. **`location_id` is always required.** It's the full Google resource path `accounts/X/locations/Y`, returned by `profiles_placements`.
2. **Updates are field-masked.** Each write takes a `fields` array naming exactly what's being replaced. Anything named in `fields` but absent from the payload is **cleared**, and nested objects are replaced wholesale rather than merged. Always read before you patch.
3. **Availability varies by category and region.** Attributes, service lists, food menus and action link types differ per listing. List what's available first; a location that isn't eligible returns `422`.

Payloads use Google's own shapes and camelCased keys in both directions, so a response can be sent straight back as a request body.

| Tool | Purpose |
|------|---------|
| `google_business_location_get` | Read the listing — name, description, website, phones, categories, address, hours, service area, metadata |
| `google_business_location_update` | Update listing fields (`title`, `websiteUri`, `phoneNumbers`, `categories`, `storefrontAddress`, `serviceArea`, `labels`, `latlng`, `openInfo`, `profile`, `storeCode`) |
| `google_business_categories_list` | Resolve category resource names (`categories/gcid:*`) for a region — needed for any `categories` patch |
| `google_business_hours_update` | Set `regularHours`, `specialHours` and `moreHours` |
| `google_business_attributes_get` | Read attributes currently set |
| `google_business_attributes_available` | List which attributes this listing can set, with value types |
| `google_business_attributes_update` | Set attributes |
| `google_business_service_list_get` | Read the service list |
| `google_business_service_list_update` | Replace the service list (needs `metadata.canModifyServiceList`) |
| `google_business_food_menus_get` | Read food menus (restaurant-like categories only) |
| `google_business_food_menus_update` | Replace food menus (needs `metadata.canHaveFoodMenus`) |
| `google_business_place_action_links_list` | List action buttons ("Book online", "Order online") |
| `google_business_place_action_types_available` | List action types Google accepts for the location |
| `google_business_place_action_link_create` | Add an action button |
| `google_business_place_action_link_update` | Update an action button |
| `google_business_place_action_link_delete` | Remove an action button |
| `google_business_media_list` | List profile photos and videos |
| `google_business_media_create` | Add a photo or video |
| `google_business_media_delete` | Remove a photo or video |
| `google_business_search_keywords` | Monthly search keywords that surfaced the location in Search and Maps (up to 12 months per call, last 18 months available) |
| `google_business_verification_state` | Whether the location is verified (`hasVoiceOfMerchant`) and what is still needed |
| `google_business_verification_options` | Verification methods Google offers for the location (SMS, phone call, email, postcard); optional `language_code`, `address` (required for service-area businesses) |
| `google_business_verification_request` | Start a verification with one offered `method`; Google sends the PIN. Keep the returned `verification.name` |
| `google_business_verification_complete` | Submit the `pin` for a pending verification (`name`) |
| `google_business_verifications_list` | Past and pending verifications of the location |

#### Typical flow

```
1. profiles_placements                    → get location_id
2. google_business_location_get           → read current state
3. google_business_attributes_available   → see what this listing accepts
4. google_business_attributes_update      → patch only what changed
```

#### Attribute value shapes

`google_business_attributes_available` returns a `valueType` per attribute, which decides the shape to send back:

| valueType | Shape |
|-----------|-------|
| `BOOL` | `{ "name": "attributes/offers_online_appointments", "values": [true] }` |
| `URL` | `{ "name": "attributes/url_linkedin", "uriValues": [{ "uri": "https://..." }] }` |
| `ENUM` | `{ "name": "attributes/preferred_messaging_service", "repeatedEnumValue": { "setValues": ["TOKEN"] } }` |

`attribute_mask` defaults to exactly the names you send, so a partial update never clears attributes you left out.

#### Hours

Times accept either `"09:00"` / `"09:00:00"` strings or Google's `{ "hours": 9, "minutes": 0 }` objects — both are normalized before the call. Read current hours from `google_business_location_get`; each block named in `fields` is replaced entirely.

```json
{
  "fields": ["regularHours"],
  "regularHours": {
    "periods": [
      { "openDay": "MONDAY", "openTime": "09:00", "closeDay": "MONDAY", "closeTime": "18:00" }
    ]
  }
}
```

#### Media

Google downloads the file from `media_url` itself — there is no upload step, so the URL must be publicly reachable `https` (not a short-lived signed URL, not localhost). Images need at least 250×250 and at most 5MB. `category` defaults to `ADDITIONAL`; use `COVER` or `LOGO` only when you intend to change the profile header or logo.

#### Reading empty results

Google omits keys rather than returning empty values: a listing with no attributes returns `{ "name": "..." }` with no `attributes` key at all, and the same applies to `serviceItems`, `placeActionLinks` and boolean flags like `isPreferred`. Treat absent as empty.

#### Analytics

Google Business location analytics come through the standard `profiles_stats` tool — pass the `location_id` as `placement_id`. Metrics are Search and Maps impressions (desktop and mobile), website clicks, call clicks, direction requests, conversations, bookings, food orders and food-menu clicks. Google Business has no follower count, and Google exposes no per-post analytics for local posts. For the search terms people used to find the location, use `google_business_search_keywords`.

#### Reviews

Reviews live on a location, not on a post, so `comments_*` cannot reach them. They go through the profile-scoped comment tools. Reviews sync from Google twice a day (06:00 and 18:00 UTC); `summary_get` reports how many are `awaiting_reply`.

| Tool | Purpose |
|------|---------|
| `profile_comments_list` | List reviews with nested replies (`profile_id`; optional `placement_id` to filter to one location, `page` zero-indexed, `per_page` default 20) |
| `profile_comments_get` | One review or reply, by Postproxy id or Google's `external_id` (`accounts/.../locations/.../reviews/...`) |
| `profile_comments_create` | Reply to a review (`parent_id`, `text`). Top-level comments are not allowed. Returns `status: "pending"` until a background job publishes it (`published` / `failed`) |
| `profile_comments_delete` | Delete your reply. The review itself stays (Google does not let businesses delete reviews) |

### WhatsApp Business Management

Manage a connected WhatsApp Business Account beyond the inbox: message templates, phone-number status and registration, the public business profile, display name and username, blocked users, groups, and Click-to-WhatsApp conversion reporting. Conversations themselves go through the `dm_*` tools above.

Four rules apply to every tool in this group:

1. **The WhatsApp Business Account (WABA) is the profile; each phone number on it is a placement.** Phone-scoped tools take `phone_number_id` — the placement `id` from `profiles_placements` (its metadata carries `display_phone_number`, `quality_rating`, `messaging_limit_tier`, `name_status`, `platform_type`).
2. **Templates and the Conversions dataset are WABA-level** — those tools take only `profile_id`.
3. **Free-form messages only inside the 24h window.** Once a participant's last inbound message is older than 24h (or the conversation is new), `dm_message_send` accepts only an APPROVED `template` (or a `category: "utility"` text). A delivered template re-opens the window.
4. **Coexistence numbers are limited.** A number connected with `onboarding: "business_app"` (still in the WhatsApp Business app on a phone) has lower throughput and cannot use the Groups API; `whatsapp_number_info` reports `platform_type` other than `CLOUD_API` for these.

Responses use Meta's own field names where Meta's shapes are returned (`components`, `interactive`, business profile fields).

| Tool | Purpose |
|------|---------|
| `whatsapp_templates_list` | List synced templates (filter `name`, `language`, `status`; `refresh: true` re-syncs from Meta first) |
| `whatsapp_template_get` | One template with components, status and `variable_count` |
| `whatsapp_template_create` | Submit a custom template (`components`) or instantiate a library one (`library_template_name`) |
| `whatsapp_template_update` | Change `components` (back to PENDING review) and/or `message_send_ttl_seconds` |
| `whatsapp_template_delete` | Delete one language (`language`) or the whole name |
| `whatsapp_template_library_get` | Inspect a Meta library template before instantiating it |
| `whatsapp_number_info` | Live number + WABA status: quality rating, messaging tier, name status, platform type |
| `whatsapp_number_register` | Register the number with the Cloud API using its 6-digit PIN |
| `whatsapp_number_request_verification_code` | SMS / voice verification code for an unverified number |
| `whatsapp_number_verify` | Submit the verification code |
| `whatsapp_business_profile_get` | Public profile: about, address, description, email, websites, vertical, photo |
| `whatsapp_business_profile_update` | Update those fields (`about` ≤139, `description` ≤512, ≤2 websites) |
| `whatsapp_business_profile_photo_update` | Replace the profile photo (`url` or base64 `data`; JPEG/PNG ≤5MB) |
| `whatsapp_display_name_get` | Verified display name and review status |
| `whatsapp_display_name_request_change` | Submit a new display name for Meta review |
| `whatsapp_username_get` / `_set` / `_delete` / `_suggestions` | Manage the number's `wa.me` username |
| `whatsapp_blocked_users_list` / `whatsapp_blocked_user_status` | Who is blocked |
| `whatsapp_users_block` / `whatsapp_users_unblock` | Block / unblock up to 1000 numbers per call |
| `whatsapp_groups_list` / `_create` / `_get` / `_update` / `_delete` | Groups the number administers (Cloud API numbers only) |
| `whatsapp_group_participants_add` / `_remove` | Manage members (a group holds 8) |
| `whatsapp_group_invite_link_create` | Fresh invite link (revokes the previous one) |
| `whatsapp_group_join_requests_list` / `_approve` / `_reject` | Handle join requests on approval-required groups |
| `whatsapp_dataset_get` / `whatsapp_dataset_create` | Conversions API dataset on the WABA |
| `whatsapp_conversion_event_send` | Report a LeadSubmitted / Purchase / AddToCart / InitiateCheckout / ViewContent for a Click-to-WhatsApp conversation |

#### Typical flow

```
1. profile_groups_initialize_connection   → platform: whatsapp (onboarding: api | business_app)
2. profiles_placements                    → get phone_number_id
3. whatsapp_templates_list                → find an APPROVED template and its variable_count
4. dm_chat_create                         → participant_external_id: phone, placement_id: phone_number_id
5. dm_message_send                        → template: { name, language, variables }
6. dm_messages_list                       → the reply opens a 24h window; free-form sends now work
```

#### Connecting a number

`profile_groups_initialize_connection` with `platform: "whatsapp"` returns a connect URL. Pass `onboarding: "business_app"` when the number lives in the WhatsApp Business app on a phone (the user scans a QR code; the app keeps working alongside Postproxy and up to 6 months of chats are imported) or `onboarding: "api"` when the number is with another provider or brand new (moved onto the Cloud API; no longer usable in the app). Omit it and the connect page asks. Each WhatsApp Business Account becomes one profile and each of its numbers a placement.

#### Templates

Meta reviews every custom template; a new one is `PENDING` until approved, and only `APPROVED` templates can be sent. Placeholders are `{{1}}`, `{{2}}`… (`parameter_format: POSITIONAL`, the default) or `{{name}}` (`NAMED`). `variable_count` on a template is the number of `variables` a send must carry: header text placeholders, then body placeholders, then one per dynamic-URL button. Library templates (`whatsapp_template_library_get` → `whatsapp_template_create` with `library_template_name`) skip review. A name is unique per language; deleting by name without `language` removes every language.

#### Conversions

Conversations that start from a Click-to-WhatsApp ad carry a `ctwa_clid` on the chat's `metadata`. Create a dataset once (`whatsapp_dataset_create`), then report outcomes with `whatsapp_conversion_event_send` by `chat_id` or `phone`; a chat with no captured `ctwa_clid` returns `422`.

### Ads

Create, run and report on paid ads on Meta, Google, LinkedIn, Pinterest, TikTok, ChatGPT and X Ads, including campaigns created outside Postproxy. Every `ads_*` tool maps to one endpoint of the Postproxy Ads API, and the local and remote servers expose the same set.

Five rules apply to every tool in this group:

1. **An ads connection is its own profile.** Connect `meta_ads`, `google_ads`, `pinterest_ads`, `tiktok_ads`, `twitter_ads` or `chatgpt_ads` with `profile_groups_initialize_connection` (or from the Postproxy app), separately from the publishing profiles. `chatgpt_ads` connects with an Ads API key (local server only; on the remote server connect it in the app). `linkedin_ads` is in private testing and connects from the app only.
2. **Start with `ads_accounts_list`.** Almost every other tool takes an `ad_account_id`, and the ad account decides the network.
3. **IDs are Postproxy ids**, the `id` field of an ad account, campaign, ad set or ad, never the network's `platform_id`.
4. **Creating ads spends real money.** `ads_ad_create`, `ads_post_boost` and `ads_*_resume` start delivery once the ad is approved. Confirm budget, targeting and creative with the user first; pass `status: "paused"` to create without delivering, or `validate_only: true` (Meta and Google) to dry-run. Creates are not idempotent, so pass `idempotency_key` before retrying.
5. **Not every tool works on every network.** A network that lacks a feature answers `501` (for example, Google and ChatGPT cannot boost posts, Google, TikTok and X cannot archive, an X ad cannot be edited or paused on its own, and keyword tools are Google and Pinterest only).

The hierarchy is campaign → ad set → ad on every network (a Google or ChatGPT ad set is an ad group; an X ad set is a line item and an ad a promoted post). ChatGPT keeps budget, schedule and targeting on the campaign; X keeps goal, budget and targeting on the ad set and takes daily budgets only. Budgets are in the ad account's currency in whole units (`10` = 10.00), `daily` by default.

**Accounts**

| Tool | Purpose |
|------|---------|
| `ads_accounts_list` | Ad accounts across connected ads profiles (filter `profile_id`, `platform`; `live: true` refetches) |
| `ads_account_get` | One account: currency, status, billing, balance, spend cap, minimum daily budget |
| `ads_account_health` | Can this account run ads right now? `ready`, `status` (`ok` / `attention` / `blocked`), `blockers`, per-check results |
| `ads_account_identities` | TikTok accounts and custom identities an ad can run as (TikTok only) |
| `ads_account_activity` | Change history of an ad account, read live: who changed what, when and through which application (`from` / `to`, default last 7 days, up to 30; Meta and Google only) |
| `ads_account_advertisable_applications` | Apps the ad account can promote, with their store URLs, for goal `app_promotion` (Meta only) |
| `ads_account_assign_to_group` | Move an ad account, with its campaigns, ad sets and ads, to another profile group (`target_profile_group_id`; needs an account-wide API key) |

**Reading the structure**

| Tool | Purpose |
|------|---------|
| `ads_campaigns_list` / `ads_ad_sets_list` / `ads_ads_list` | List objects from the last sync (hourly for accounts with live ads). Filters: `status`, `platform`, `ad_account_id`, `campaign_id`, `ad_set_id`, `post_id`, `has_delivery`, `min_spend`, `source` (`all` / `postproxy`), `from` / `to`, `search`, `sort` (`newest`, `oldest`, `spend_desc`, `spend_asc`) |
| `ads_tree` | Campaigns with their ad sets and ads nested; the quickest way to see an account's whole structure |
| `ads_campaign_get` / `ads_ad_set_get` / `ads_ad_get` | One object with its latest synced metrics (`live: true` refetches) |
| `ads_ad_import` | Import an ad the sync left out, by the network's own id (`ad_account_id`, `platform_id` from an `ads_insights` row), with its campaign and ad set |

**Creating**

| Tool | Purpose |
|------|---------|
| `ads_post_boost` | Turn a published post into an ad: campaign, ad set and ad in one call. Takes `post_id` (a Postproxy post) or `platform_post_id`; Meta, LinkedIn (Page posts), Pinterest (Pins), TikTok (Spark Ads) and X (promoted posts) |
| `ads_ad_create` | An ad from your own creative, with its campaign and ad set. Required fields depend on the network and format (Meta link/media/carousel; Google Search, Performance Max or Display; LinkedIn single image, video, carousel, document, text or message; Pinterest Pin; TikTok video or carousel; ChatGPT chat card; X promoted-only post). On Meta, `platforms.meta_ads.placement_media` shows a different image per placement, and goal `app_promotion` with `app` runs an app install campaign (apps from `ads_account_advertisable_applications`) |
| `ads_campaign_create` | An empty campaign to fill later |
| `ads_ad_set_create` | An ad set in an existing campaign, with no ad in it |

`ads_post_boost` and `ads_ad_create` reuse existing objects with `attach_to`: `{ campaign_id }` adds a new ad set and ad to a campaign, `{ ad_set_id }` adds only the ad. The Free plan creates 2 ads in total.

**Managing**

| Tool | Purpose |
|------|---------|
| `ads_campaign_update` / `ads_ad_set_update` / `ads_ad_update` | Change name, status, budget, bids, targeting, schedule or creative (what is accepted varies per network) |
| `ads_campaign_pause` / `ads_ad_set_pause` / `ads_ad_pause` | Stop delivery and spend. Only that object is switched |
| `ads_campaign_resume` / `ads_ad_set_resume` / `ads_ad_resume` | Start delivery again (a paused parent still blocks it) |
| `ads_campaign_archive` / `ads_ad_set_archive` / `ads_ad_archive` | Stop and hide from the network's default views (not on Google, TikTok or X) |
| `ads_campaign_delete` / `ads_ad_set_delete` / `ads_ad_delete` | Delete on the network; cannot be undone (Pinterest and ChatGPT archive instead). Deleting an ad also removes its ad set and campaign when Postproxy created them and they are left empty |
| `ads_campaigns_update_statuses` | Pause or activate up to 50 campaigns in one call |
| `ads_ad_review` | Refetch an ad's review state (`pending`, `approved`, `rejected`, with reasons) |
| `ads_ad_preview` | Render an ad as it appears in a placement (Meta and Pinterest) |

**Reporting**

| Tool | Purpose |
|------|---------|
| `ads_campaign_analytics` / `ads_ad_set_analytics` / `ads_ad_analytics` | Live report for one object over `from` / `to` (default last 30 days): summary, daily rows and optional `breakdowns` |
| `ads_insights` | One report across many objects: `level` (`account`, `campaign`, `ad_set`, `ad`) with `ids` or a whole `ad_account_id`; one row per object per day |
| `ads_alerts` | What needs attention, from synced data: rejected ads, delivery issues, disabled or unpaid ad accounts, failing syncs, lost connections. Filters: `ad_account_id`, `profile_id`, `platform` |

**Targeting**

| Tool | Purpose |
|------|---------|
| `ads_targeting_search` | Look up ids for `targeting`: locations, languages, interests, behaviors, job titles and more (types vary per network) |
| `ads_targeting_browse` | The full detailed-targeting catalog (Meta only; large) |
| `ads_dsa_recommendations` | Suggested `dsa_beneficiary` / `dsa_payor`, required for ads shown in the EU (Meta only) |
| `ads_campaign_targeting_get` / `ads_campaign_targeting_update` | Locations, excluded locations, languages and device bid modifiers of a campaign (Google only) |
| `ads_campaign_ad_schedule_get` / `ads_campaign_ad_schedule_update` | Hours a campaign runs (Google only; empty means all hours) |

**Keywords (Google Ads and Pinterest)**

| Tool | Purpose |
|------|---------|
| `ads_keywords_list` | Keywords of an account, with metrics on Google |
| `ads_keywords_create` | Add keywords to an ad set; they start matching right away when the ad set is active |
| `ads_keyword_update` | Pause/activate a keyword or change its max CPC (Google only) |
| `ads_keyword_delete` | Remove a keyword (Pinterest archives it) |
| `ads_negative_keywords_list` / `ads_negative_keywords_create` / `ads_negative_keyword_delete` | Negative keywords on a campaign or ad set |
| `ads_search_terms_list` | What people actually searched before seeing a Google ad (top 1000 by impressions) |
| `ads_keyword_ideas_generate` | Keyword Planner ideas from seed keywords and/or a URL (Google only; creates nothing) |
| `ads_keyword_historical_metrics` | Search volume and bid ranges for given keywords (Google only) |

#### Typical flow

```
1. profile_groups_initialize_connection   → platform: meta_ads (once)
2. ads_accounts_list                      → pick an ad account id
3. ads_account_health                     → check ready / blockers (payment method, etc.)
4. ads_targeting_search                   → location / interest ids for targeting
5. ads_post_boost                         → post_id, budget, targeting, status: paused
6. ads_ad_review                          → wait for approval
7. ads_ad_resume                          → start delivery (spends money)
8. ads_ad_analytics                       → spend, impressions, clicks over time
```

## Example Prompts

Here are some example prompts you can use with Claude Code:

### Check Authentication

```
Check my PostProxy authentication status
```

### List Profiles

```
Show me all my available social media profiles
```

### Publish a Post

Using profile IDs:
```
Publish this post: "Check out our new product!" to profiles ["profile-123"]
```

Using platform names:
```
Publish "Exciting news!" to linkedin and twitter
```

### Instagram Reel Audio, Collaboration Invites and Audience

| Tool | Description |
|------|-------------|
| `instagram_available_audio` | Search Meta's music / original-sound library (trending when no `search_query`); pass the `audio_id` to a reel |
| `instagram_collaboration_invites_list` | List incoming collab invites (paginate with `after`) |
| `instagram_collaboration_invite_accept` / `instagram_collaboration_invite_decline` | Accept or decline an invite by `media_id` |
| `instagram_tagged_media_list` | Posts from other accounts that tag this account (paginate with `after`) |
| `instagram_audience_demographics` | Followers or engaged audience by `breakdown` (`age`, `gender`, `country`, `city`, `age,gender`); optional `type` (`followers`/`engaged`), `timeframe` |
| `instagram_online_followers` | Followers online per hour of the day for the last 30 days — pick the best hours to post |
| `instagram_account_insights` | Account totals (`reach`, `views`, `accounts_engaged`, `total_interactions`, …) for any `from` / `to` range, including dates before the profile was connected; optional `breakdown` |

Reel audio, collaboration invites and tagged media only work for Instagram profiles connected through Facebook Login (`profile_groups_initialize_connection` with `onboarding: "facebook"`); Instagram Login profiles return `422`. Audience demographics, online followers and account insights work with either login and are read live from Instagram (not stored).

### Facebook Page Profile, Reel Collaborators and Blocked Users

| Tool | Description |
|------|-------------|
| `facebook_page_get` | Read a Page's profile fields (about, description, website, phone, emails, …); optional `fields` |
| `facebook_page_update` | Update Page profile fields; send only the ones to change |
| `facebook_reel_collaborators` | Invite status (`pending`/`accepted`/`declined`) of Pages invited via a reel's `collaborators`, by `post_id` |
| `facebook_tagged_posts_list` | Public posts that tag or mention the Page, newest tag first (`limit`, paginate with `after`) |
| `facebook_audience_demographics` | Where the Page's followers are, by `breakdown` `country` or `city` |
| `facebook_blocked_users_list` | List people banned from the Page (paginate with `after`) |
| `facebook_blocked_user_status` | Check whether one Page-scoped `user` is banned |
| `facebook_users_block` / `facebook_users_unblock` | Ban or unban up to 50 Page-scoped user IDs |

Every tool except `facebook_reel_collaborators` takes `page_id` — a placement id from `profiles_placements`. People are identified by Page-scoped user ID: a comment's `author_external_id` or a chat's `participant_external_id` on that Page.

### TikTok

| Tool | Description |
|------|-------------|
| `tiktok_creator_info` | The posting settings TikTok allows for the profile right now: `privacy_level_options`, `comment_disabled`, `duet_disabled`, `stitch_disabled`, `max_video_post_duration_sec`, plus the creator's username, nickname and avatar |
| `tiktok_trending_music` | Up to 100 trending Commercial Music Library tracks (optional `genre`, `date_range` `1DAY`/`7DAY`/`30DAY`, `country_code`) |
| `tiktok_audience_demographics` | Followers by `breakdown` (`age`, `gender`, `country`, `city`) as a share from 0 to 1 (TikTok Business login) |
| `tiktok_online_followers` | Followers online per hour for recent days (TikTok Business login) |

Call `tiktok_creator_info` before `post_publish` to pick a valid `platforms.tiktok.privacy_status` and stay within the video length limit; it works for any TikTok profile.

Pass a `song_clip_id` (from `trending_song_clip` or `full_duration_song_clip`) as `platforms.tiktok.audio_id` in `post_publish`. Trending music is only for TikTok profiles connected through TikTok Business login (on or after 2026-09-30); other connections return `422` until reconnected.

### LinkedIn

| Tool | Description |
|------|-------------|
| `linkedin_audience_demographics` | Followers of an organization page by `breakdown` (`seniority`, `function`, `industry`, `company_size`, `country`, `region`); takes `organization_id` from `profiles_placements` |

### Pinterest Boards

| Tool | Description |
|------|-------------|
| `pinterest_board_create` | Create a board (`name`, optional `description`, `privacy` `PUBLIC`/`PROTECTED`); returns the new placement, whose `id` is the `board_id` to publish to |
| `pinterest_board_delete` | Delete a board by `board_id` — **also deletes every Pin on it; irreversible** |

### YouTube Playlists and Audience

| Tool | Description |
|------|-------------|
| `youtube_playlists_list` | List the channel's playlists (50 per page, `page_token`) |
| `youtube_playlist_create` | Create a playlist (`title` ≤150 chars, `description`, `privacy_status`) |
| `youtube_playlist_update` | Update `title`, `description`, `privacy_status`; omitted fields are kept |
| `youtube_playlist_delete` | Delete a playlist (its videos stay on the channel) |
| `youtube_audience_demographics` | Viewers by `breakdown` (`age`, `gender`, `age,gender` as a share of viewers; `country` as views) over `from` / `to` (default last 90 days) |

Pass a playlist's `id` as `platforms.youtube.playlist_id` in `post_publish` to add the uploaded video to it. Create/update/delete cost 50 YouTube API quota units each.

### Publish with Platform Parameters

You can use platform-specific parameters to customize posts for each platform. The `platforms` parameter accepts an object where keys are platform names and values contain platform-specific options.

#### Instagram Examples

**Regular Post with Collaborators:**
```
Publish to Instagram: "Amazing content!" to my Instagram account with collaborators username1 and username2
```

Or with explicit parameters:
```json
{
  "content": "Amazing content!",
  "profiles": ["instagram"],
  "media": ["https://example.com/image.jpg"],
  "platforms": {
    "instagram": {
      "format": "post",
      "collaborators": ["username1", "username2"],
      "first_comment": "What do you think? 🔥"
    }
  }
}
```

**Instagram Reel:**
```json
{
  "content": "Check out this reel! #viral",
  "profiles": ["instagram"],
  "media": ["https://example.com/video.mp4"],
  "platforms": {
    "instagram": {
      "format": "reel",
      "collaborators": ["collaborator_username"],
      "cover_url": "https://example.com/thumbnail.jpg",
      "audio_name": "Trending Audio",
      "first_comment": "Link in bio!"
    }
  }
}
```

**Instagram Reel with Library Music** (Facebook Login profiles; get `audio_id` from `instagram_available_audio`):
```json
{
  "content": "Summer vibes ☀️",
  "profiles": ["instagram"],
  "media": ["https://example.com/video.mp4"],
  "platforms": {
    "instagram": {
      "format": "reel",
      "audio_id": "1234567890123456",
      "audio_volume": 80,
      "strip_audio": true
    }
  }
}
```

`audio_volume` / `video_volume` take 1–100 (default 100). `strip_audio` removes the video's own sound (reels and video stories) and works on any Instagram profile.

**Instagram Story:**
```json
{
  "profiles": ["instagram"],
  "media": ["https://example.com/story-image.jpg"],
  "platforms": {
    "instagram": {
      "format": "story"
    }
  }
}
```

#### YouTube Examples

These create drafts. The user publishes them from the returned `approval_url`, or approves them and has the agent call `post_publish_draft`.

**YouTube Video with Title and Privacy:**
```
Upload this video to YouTube with title "My Tutorial" and make it public
```

Or with explicit parameters:
```json
{
  "content": "This is the video description with links and details",
  "profiles": ["youtube"],
  "media": ["https://example.com/video.mp4"],
  "platforms": {
    "youtube": {
      "title": "My Tutorial: How to Build an API",
      "privacy_status": "public",
      "cover_url": "https://example.com/custom-thumbnail.jpg"
    }
  }
}
```

**Unlisted YouTube Video:**
```json
{
  "content": "Video description",
  "profiles": ["youtube"],
  "media": ["https://example.com/video.mp4"],
  "platforms": {
    "youtube": {
      "title": "Private Tutorial",
      "privacy_status": "unlisted"
    }
  }
}
```

#### TikTok Examples

**Public TikTok with Auto Music:**
```json
{
  "content": "Check this out! #fyp",
  "profiles": ["tiktok"],
  "media": ["https://example.com/video.mp4"],
  "platforms": {
    "tiktok": {
      "privacy_status": "PUBLIC_TO_EVERYONE",
      "auto_add_music": true,
      "disable_comment": false,
      "disable_duet": false,
      "disable_stitch": false
    }
  }
}
```

**TikTok for Followers Only with AI Label:**
```json
{
  "content": "Special content for followers",
  "profiles": ["tiktok"],
  "media": ["https://example.com/video.mp4"],
  "platforms": {
    "tiktok": {
      "privacy_status": "FOLLOWER_OF_CREATOR",
      "made_with_ai": true,
      "brand_content_toggle": false
    }
  }
}
```

**TikTok Video with Trending Music:**
```json
{
  "content": "New drop 🔥",
  "profiles": ["tiktok"],
  "media": ["https://example.com/video.mp4"],
  "platforms": {
    "tiktok": {
      "format": "video",
      "audio_id": "7584037896080918529",
      "audio_volume": 80,
      "strip_audio": true
    }
  }
}
```

#### Comment to DM (Instagram & Facebook)

DM people who comment a keyword on a feed post or reel:
```json
{
  "platforms": {
    "instagram": {
      "comment_dm": {
        "keywords": ["guide", "free ebook"],
        "text": "Here's your guide: https://example.com/guide",
        "public_reply": "Sent you a DM!",
        "delay_seconds": 30
      }
    }
  }
}
```

Keywords match whole words, tolerate small typos, and multi-word keywords must appear in order — keep them distinctive. Applies to comments that arrive after it's set; each DM and public reply counts toward the engagement quota. To add, change or remove it on an already-published or imported post, call `post_update` with only `platforms.instagram.comment_dm` / `platforms.facebook.comment_dm` (`null` turns it off).

#### Facebook Examples

**Facebook Post with First Comment:**
```json
{
  "content": "Check out our new product!",
  "profiles": ["facebook"],
  "media": ["https://example.com/product.jpg"],
  "platforms": {
    "facebook": {
      "format": "post",
      "first_comment": "Link to purchase: https://example.com/shop"
    }
  }
}
```

**Facebook Story:**
```json
{
  "profiles": ["facebook"],
  "media": ["https://example.com/story-video.mp4"],
  "platforms": {
    "facebook": {
      "format": "story"
    }
  }
}
```

**Facebook Page Post:**
```json
{
  "content": "Company announcement",
  "profiles": ["facebook"],
  "platforms": {
    "facebook": {
      "page_id": "123456789",
      "first_comment": "Visit our website for more details"
    }
  }
}
```

#### LinkedIn Examples

**Personal LinkedIn Post:**
```json
{
  "content": "Excited to share my latest article on AI",
  "profiles": ["linkedin"],
  "media": ["https://example.com/article-cover.jpg"]
}
```

**Company LinkedIn Post:**
```json
{
  "content": "We're hiring! Join our team",
  "profiles": ["linkedin"],
  "media": ["https://example.com/careers.jpg"],
  "platforms": {
    "linkedin": {
      "organization_id": "company-id-12345"
    }
  }
}
```

#### Bluesky Examples

**Plain Bluesky post (auto-faceted mentions/tags/links):**
```json
{
  "content": "Hey @jay.bsky.team — check out our latest #ruby post: https://example.com/blog/post",
  "profiles": ["bluesky"]
}
```
You don't need any markup — Postproxy auto-converts `@handles`, `#tags`, and URLs into AT Protocol facets, and generates a link card preview from the URL's Open Graph meta (when no media is attached). 300-grapheme limit.

#### Telegram Examples

**Telegram channel post (HTML formatting):**
```json
{
  "content": "<b>New release</b> — read more on our blog https://example.com/post",
  "profiles": ["telegram"],
  "platforms": {
    "telegram": {
      "chat_id": "-1001234567890",
      "parse_mode": "HTML",
      "disable_link_preview": true,
      "disable_notification": false
    }
  }
}
```
Use `profiles_placements` against your Telegram profile to list channel `chat_id`s the bot can post to. The bot must be added to the channel as administrator with permission to post.

#### Cross-Platform Examples

**Same Content, Different Platforms:**
```json
{
  "content": "New product launch! 🚀",
  "profiles": ["instagram", "twitter", "linkedin"],
  "media": ["https://example.com/product.jpg"]
}
```

**Video Across Platforms with Specific Parameters** (includes YouTube, so the whole post is a draft until the user publishes it):
```json
{
  "content": "Product launch video",
  "profiles": ["instagram", "youtube", "tiktok"],
  "media": ["https://example.com/video.mp4"],
  "platforms": {
    "instagram": {
      "format": "reel",
      "first_comment": "Link in bio!"
    },
    "youtube": {
      "title": "Product Launch 2024",
      "privacy_status": "public",
      "cover_url": "https://example.com/yt-thumbnail.jpg"
    },
    "tiktok": {
      "privacy_status": "PUBLIC_TO_EVERYONE",
      "auto_add_music": true
    }
  }
}
```

#### Platform Parameters Reference

**Instagram:**
- `format`: "post" | "reel" | "story"
- `collaborators`: Array of usernames (max 10 for posts, 3 for reels)
- `first_comment`: String - comment to add after posting
- `cover_url`: String - thumbnail URL for reels
- `audio_name`: String - audio track name for reels
- `trial_strategy`: "MANUAL" | "SS_PERFORMANCE" - trial strategy for reels
- `thumb_offset`: String - thumbnail offset in milliseconds for reels
- `alt_text`: String or array (matching media order) - image alt text, max 1,000 chars
- `share_to_feed`: Boolean - reels only; `false` publishes to the Reels tab only (default shares to the feed/grid)
- `comment_dm`: Object - DM people who comment a keyword (posts, reels). See [Comment to DM](#comment-to-dm-instagram--facebook)
- `disable_comment`: Boolean - turn comments off right after publishing (posts, reels)
- `location_id`: String - numeric ID of a Facebook Page with an address to tag as the location (posts, reels; not stories)
- `user_tags`: Array of `{ username, x, y, media_index }` - tag public Instagram accounts on any format (post, reel, story). Images **require** `x` and `y` (floats `0.0`–`1.0` from the top-left corner); reels and video slides are tagged by username only (coordinates are dropped); stories accept coordinates but don't need them. `media_index` picks the carousel slide (0-based, default `0`). A leading `@` is stripped. Out-of-range coordinates, a `media_index` past the last media item, or an image tag missing `x`/`y` are rejected with a 422 naming the entry. Private accounts and accounts with tagging off are silently skipped by Instagram.

**YouTube:**
- `title`: String - video title
- `privacy_status`: "public" | "unlisted" | "private"
- `cover_url`: String - custom thumbnail URL
- `playlist_id`: String - add the video to this playlist (from `youtube_playlists_list`)
- `first_comment`: String - comment posted once YouTube finishes processing the video (max 10,000 chars). The user approves it together with the video
- `notify_subscribers`: Boolean - `false` uploads without notifying the channel's subscribers (default `true`)

**TikTok:**
- `privacy_status`: "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "FOLLOWER_OF_CREATOR" | "SELF_ONLY"
- `photo_cover_index`: Integer - index of photo to use as cover (0-based)
- `auto_add_music`: Boolean - enable automatic music
- `made_with_ai`: Boolean - mark content as AI-generated
- `disable_comment`: Boolean - disable comments
- `first_comment`: String - comment posted once the post is public (max 150 chars; TikTok Business profiles only)
- `disable_duet`: Boolean - disable duets
- `disable_stitch`: Boolean - disable stitches
- `brand_content_toggle`: Boolean - mark as paid partnership (third-party)
- `brand_organic_toggle`: Boolean - mark as paid partnership (own brand)
- `upload_as_draft`: Boolean - send to the creator's TikTok inbox instead of publishing
- `thumb_offset`: String - video cover frame in milliseconds
- `title`: String - image posts only; title above the caption, max 90 chars
- `audio_id`: String - `song_clip_id` from `tiktok_trending_music` (profiles connected on/after 2026-09-30)
- `audio_volume`: Integer 0-100 (default 50) - music volume (video)
- `video_volume`: Integer 0-100 - volume of the video's own audio when `audio_id` is set
- `strip_audio`: Boolean - remove the video's own audio track before publishing (video)

**Facebook:**
- `format`: "post" | "story" | "reel"
- `title`: String - reel title
- `collaborators`: Array or comma-separated string - reels only; Facebook Page IDs to invite (check with `facebook_reel_collaborators`)
- `comment_dm`: Object - DM people who comment a keyword (posts, reels). See [Comment to DM](#comment-to-dm-instagram--facebook)
- `first_comment`: String - comment to add after posting
- `page_id`: String - page ID for posting to company pages
- `link`: String - URL shared as a link post with preview card (text-only)
- `alt_text`: String or array - image alt text
- `cover_url`: String - cover image for feed videos and reels (URL or local file path, up to 10 MB; not stories)
- `made_with_ai`: Boolean - AI disclosure (photo posts and reels)
- `upload_as_draft`: Boolean - save as an unpublished draft in the Page's Publishing Tools instead of publishing (posts, reels). `published` then means "saved to drafts"; `first_comment` and reel `collaborators` are skipped
- `countries`: Array or comma-separated string - ISO country codes to restrict viewers to
- `location_id`: String - numeric ID of a Facebook Page with an address to tag as the location, the same ID Instagram's `location_id` takes (text, link and photo posts and reels; video feed posts ignore it; not stories)

**LinkedIn:**
- `format`: "post" | "poll"
- `organization_id`: String - organization ID for company page posts
- `reshare_urn`: String - reshare an existing LinkedIn post
- `alt_text`: String or array - image alt text
- `cover_url`: String - cover image for video posts (URL or local file path)
- `countries`: Array or comma-separated string - country targeting (organization posts only, up to 25)
- `poll_question` / `poll_options` / `poll_duration_days`: poll format — question 1-140 chars, 2-4 options of ≤30 chars, duration 1/3/7/14 days
- `document_title`: String - title shown above an attached document (defaults to the file name)
- `first_comment`: String - comment posted right after publishing as the same author (max 1,250 chars; profiles connected on/after 2026-10-28)

**Pinterest:**
- `board_id`: String - board placement from `profiles_placements` (create one with `pinterest_board_create`)
- `title`: String - pin title, max 100 chars
- `destination_link`: String - URL the pin links to
- `cover_url`: String - cover image for video pins
- `thumb_offset`: Integer - video thumbnail offset in seconds
- `alt_text`: String - image pin alt text

**Telegram:**
- `chat_id`: String, **required** — destination channel/chat ID (use `profiles_placements` to list)
- `parse_mode`: "HTML" | "MarkdownV2" — omit for plain text
- `disable_link_preview`: Boolean — suppress URL preview card
- `disable_notification`: Boolean — send silently (no notification sound)
- Character limit: 4,096 for text-only; 1,024 for the caption when media is attached (body beyond is truncated)
- Media: images ≤10 MB (×10), video ≤50 MB (×10), documents ≤50 MB (×1)
- The bot must be a member (preferably administrator with post permission) of the destination channel

**Bluesky:**
- `alt_text`: String or array - image alt text
- Character limit: 300 graphemes (emoji and combining sequences count as one)
- Auto-detects `@handle.bsky.social` mentions, `#hashtags`, and URLs and converts them to clickable facets
- Generates a link card preview from Open Graph meta when a URL is present and no media is attached
- Media: images ≤1 MB (×4), video ≤100 MB (×1, 1–60s)
- Supports threads via the standard `thread` array

**Twitter/X:**
- `format`: "post" | "poll"
- `alt_text`: String or array - image alt text, max 1,000 chars
- `poll_options` / `poll_duration_minutes`: poll format — 2-4 options of ≤25 chars, 5-10080 minutes
- `reply_settings`: "following" | "mentionedUsers" | "subscribers" | "verified" — who can reply (post and poll); everyone when omitted
- `quote_tweet_id`: String - tweet ID or URL to quote
- `reply_to_tweet_id`: String - tweet ID or URL to reply to; can't be combined with `reply_settings`
- `made_with_ai`: Boolean - label AI-generated media (ignored on tweets without media)
- `paid_partnership`: Boolean - label the tweet as a paid partnership
- In a thread, `reply_settings`, `quote_tweet_id` and `reply_to_tweet_id` apply to the first tweet; `made_with_ai` and `paid_partnership` to every tweet
- Media: up to 20 images per post; video up to 20 min, 512 MB

**Threads:**
- `alt_text`: String or array - image alt text
- `topic_tag`: String - one topic tag without `#`, max 50 chars, no periods or ampersands
- `first_comment`: String - published as a reply to the post right after publishing (max 500 chars)

For complete documentation, see the [Platform Parameters Reference](https://postproxy.dev/reference/platform-parameters/).

### Create a Draft Post

```
Create a draft post: "Review this before publishing" to linkedin
```

### Publish a Draft Post

```
Publish draft post job-123
```

### Check Post Status

```
What's the status of job job-123?
```
This will show detailed status including draft status, platform-specific errors, and publishing results.

### Delete a Post

```
Delete post job-123
```

### Get Post Stats

```
Show me the stats for post abc123
```

```
Get stats for posts abc123 and def456 filtered to Instagram only, from February 1st to today
```

### Audience Insights

```
When are my Instagram followers online? Suggest the three best hours to post.
```

```
Break down my LinkedIn company page followers by seniority and industry
```

```
What was my Instagram reach and views for September, split by reels vs posts?
```

### List Placements

```
Show me the placements for my LinkedIn profile prof123
```

### Queue Management

```
Show me all my posting queues
```

```
Create a queue called "Weekday Mornings" for profile group pg123, timezone America/New_York, with timeslots Monday through Friday at 9am
```

```
Add a post to queue q1abc with high priority: "Check out our latest feature!"
```

```
Pause queue q1abc
```

```
What's the next available slot for queue q1abc?
```

### Comment Management

```
Show me the comments on post abc123 for my Instagram profile prof456
```

```
Reply to comment cmt_abc123 on post abc123 with "Thanks for the feedback!" using profile prof456
```

```
Hide comment cmt_abc123 on post abc123 for profile prof456
```

### Direct Messages

```
List the DM chats for my Instagram profile prof456
```

```
Reply "Yes, we ship worldwide!" in chat chat_xyz789
```

```
Send a DM to the author of comment cmt_abc123 on post abc123 from profile prof456 saying "DM-ing you the details"
```

```
Open a WhatsApp chat with +1 310 555 0007 on number 1055512345 of profile prof_wa and send the order_update template in en_US with Ana and ORD-12345
```

```
Mark chat chat_wa1 as read and react to the last inbound message with 🔥
```

### WhatsApp Business Management

```
List the approved WhatsApp templates on profile prof_wa
```

```
Create a UTILITY template called appointment_reminder in en_US on profile prof_wa: "Hi {{1}}, your appointment is on {{2}} at {{3}}."
```

```
Show the quality rating and messaging tier for number 1055512345 on profile prof_wa
```

```
Update the WhatsApp business profile of number 1055512345 on prof_wa: about "Open Mon–Sat 9–18", website https://acme.example
```

```
Block +1 310 555 0099 on number 1055512345 of profile prof_wa
```

```
Report a Purchase of 49.90 USD for chat chat_wa1 on profile prof_wa with event id ord-9921
```

### Google Business Reviews

```
Show Google reviews on profile prof_gb that I haven't replied to yet
```

```
Reply to review rev_123 on prof_gb: "Thanks for stopping by, see you next time!"
```

### Ads

```
Which ad accounts do I have connected, and are they ready to run ads?
```

```
Boost post abc123 on my Meta ad account: $20/day for 7 days, people 25-45 in the US and Canada interested in yoga. Create it paused so I can review it first.
```

```
Show the whole structure of my Google Ads account with spend for the last 30 days
```

```
Which campaigns spent the most this month? Pause anything with zero clicks.
```

```
Generate keyword ideas for https://acme.example and add the 10 best ones to ad group adset_456
```

```
Is anything wrong with my ads right now? Show rejected ads and account problems.
```

```
Who changed the budget on my Meta ad account this week?
```

```
Create a paused app install campaign on Meta for my iOS app: $20/day, US, iOS 14 and above
```

```
Show the search terms that triggered my Google ads last week and add the irrelevant ones as negative keywords
```

### View History

```
Show me the last 5 posts I published
```

## Troubleshooting

### Server Won't Start

- **Check API Key**: Ensure `POSTPROXY_API_KEY` is set when registering with `claude mcp add`
- **Check Node Version**: Requires Node.js >= 18.0.0
- **Check Installation**: Verify `postproxy-mcp` is installed and in PATH
- **Check Registration**: Ensure the server is registered via `claude mcp add` and configuration is saved in `~/.claude/plugins/`

### Authentication Errors

- **AUTH_MISSING**: API key is not configured. Make sure you included `--env POSTPROXY_API_KEY=...` when running `claude mcp add`
- **AUTH_INVALID**: API key is invalid. Verify your API key is correct.

### Validation Errors

- **TARGET_NOT_FOUND**: One or more profile IDs don't exist. Use `profiles_list` to see available profiles.
- **VALIDATION_ERROR**: Post content or parameters are invalid. The API now returns detailed error messages:
  - **400 errors**: `{"status":400,"error":"Bad Request","message":"..."}`
  - **422 errors**: `{"errors": ["Error 1", "Error 2"]}` - Array of validation error messages
  - Check the error message for specific validation issues

### API Errors

- **API_ERROR**: Postproxy API returned an error. Check the error message for details.
- **Timeout**: Request took longer than 30 seconds. Check your network connection and API status.

### Platform Errors

When checking post status with `post_status`, platform-specific errors are now available in the `error` field of each platform object:
- `error: null` - Post published successfully
- `error: "Error message"` - Detailed error message from the platform API
- Common errors include authentication issues, rate limits, content violations, etc.

### Draft Post Issues

If you create a draft post (`draft: true`) but receive `draft: false` in the response:
- The response will include a `warning` field explaining that the API may have ignored the draft parameter
- This can happen if:
  - The API does not support drafts with media attachments
  - The API has specific limitations for draft posts under certain conditions
- Check the `warning` field in the response for details
- Enable debug mode (`POSTPROXY_MCP_DEBUG=1`) to see detailed logging about draft parameter handling

### Debug Mode

Enable debug logging by setting `POSTPROXY_MCP_DEBUG=1` when registering the server:

```bash
claude mcp add --transport stdio postproxy-mcp --env POSTPROXY_API_KEY=your-api-key --env POSTPROXY_BASE_URL=https://api.postproxy.dev/api --env POSTPROXY_MCP_DEBUG=1 -- postproxy-mcp
```

## Development

### Building from Source

```bash
git clone https://github.com/postproxy/postproxy-mcp
cd postproxy-mcp
npm install
npm run build
```

### Running in Development Mode

```bash
npm run dev
```

### Tests

```bash
npm test
```

### Remote Server (Cloudflare Worker)

The remote server lives in `worker/` and reuses the tool definitions from `src/server.ts`.

```bash
npm run dev:worker   # local wrangler dev server
npm run deploy       # deploy to mcp.postproxy.dev
```

## License

MIT
