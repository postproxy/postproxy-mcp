/**
 * TypeScript types for PostProxy API responses and requests
 */

export interface ProfileGroup {
  id: string;
  name: string;
  profiles_count: number;
  created_at?: string;
  updated_at?: string;
}

export interface Profile {
  id: string;
  name: string;
  platform: string;
  profile_group_id: string;
  expires_at: string | null;
  post_count: number;
  username?: string;
  avatar_url?: string;
}

export interface ThreadChild {
  body: string;
  media?: string[];
}

export interface MediaAttachment {
  id: string;
  status: "pending" | "processed" | "failed";
  error_message: string | null;
  content_type: string;
  source_url: string | null;
  url: string | null;
  platforms?: MediaPlatformError[];
}

/**
 * Per-platform error for a single media attachment.
 * Surfaced when an upload was rejected by one platform but accepted by others
 * (e.g. Instagram rejected aspect ratio while Twitter accepted the file).
 */
export interface MediaPlatformError {
  platform: string;
  status: string;
  error: string;
  error_details?: PlatformErrorDetails | null;
}

export interface CreatePostParams {
  content: string;
  profile_group_id?: number; // Not used by API, kept for compatibility
  profiles: string[]; // Platform names (e.g., ["twitter"]), not profile IDs
  schedule?: string;
  media?: string[];
  idempotency_key?: string;
  draft?: boolean; // If true, creates a draft post that won't publish automatically
  platforms?: PlatformParams; // Platform-specific parameters
  thread?: ThreadChild[]; // Thread posts (supported on X and Threads)
  queue_id?: string; // Queue ID to add post to
  queue_priority?: "high" | "medium" | "low"; // Queue priority (default: medium)
}

export interface CreatePostResponse {
  id: string;
  body?: string; // API returns "body" field
  content?: string; // Some responses use "content"
  status: "draft" | "pending" | "processing" | "processed" | "scheduled" | "media_processing_failed";
  draft: boolean;
  scheduled_at: string | null;
  created_at: string;
  media?: MediaAttachment[];
  platforms: PlatformOutcome[];
  thread?: Array<{ id: string; body: string; media?: MediaAttachment[] }>;
}

export interface PlatformErrorDetails {
  platform_error_code: string | null;
  platform_error_subcode: string | null;
  platform_error_message: string | null;
  postproxy_note: string | null;
}

export interface PlatformOutcome {
  platform: string;
  status: "pending" | "processing" | "published" | "failed" | "deleted";
  params: Record<string, any>;
  attempted_at: string | null;
  insights?: {
    impressions?: number;
    on?: string;
    [key: string]: any;
  };
  url?: string;
  permalink?: string | null; // API returns the published post link as "permalink"
  post_id?: string;
  error?: string | null; // Error summary (null on success)
  error_details?: PlatformErrorDetails | null; // Structured platform error info
}

export interface PostDetails {
  id: string;
  body?: string; // API returns "body" field
  content?: string; // Some responses use "content"
  status: "draft" | "pending" | "processing" | "processed" | "scheduled" | "media_processing_failed";
  draft: boolean;
  scheduled_at: string | null;
  created_at: string;
  updated_at?: string;
  source?: string; // Origin of the post, e.g. "postproxy" or "imported"
  queue_id?: string | null;
  media?: MediaAttachment[];
  platforms: PlatformOutcome[];
  thread?: Array<{ id: string; body: string; media?: MediaAttachment[] }>;
}

export interface Post {
  id: string;
  body?: string; // API returns "body" field
  content?: string; // Some responses use "content"
  status: "draft" | "pending" | "processing" | "processed" | "scheduled" | "media_processing_failed";
  draft: boolean;
  scheduled_at: string | null;
  created_at: string;
  updated_at?: string;
  source?: string; // Origin of the post, e.g. "postproxy" or "imported"
  queue_id?: string | null;
  media?: MediaAttachment[];
  platforms: PlatformOutcome[];
  thread?: Array<{ id: string; body: string; media?: MediaAttachment[] }>;
}

/**
 * Comment-to-DM automation (Instagram and Facebook feed posts and reels).
 * Pass null on post_update to turn it off.
 */
export interface CommentDmParams {
  keywords: string[]; // Any one matching keyword triggers the DM (whole words, typo-tolerant)
  text?: string; // DM text; required unless elements is set
  quick_replies?: unknown[];
  buttons?: unknown[];
  card?: Record<string, unknown>;
  elements?: unknown[];
  public_reply?: string; // Also reply publicly on the comment
  delay_seconds?: number; // 0-3600, default 0
}

/**
 * Platform-specific parameters for Instagram
 */
export interface InstagramParams {
  format?: "post" | "reel" | "story";
  collaborators?: string[]; // Array of usernames (up to 10 for posts, 3 for reels)
  first_comment?: string;
  cover_url?: string; // For reels
  audio_name?: string; // For reels; ignored when audio_id is set
  audio_id?: string; // Reel soundtrack from instagram_available_audio (Facebook Login profiles only)
  audio_volume?: number; // 1-100, volume of the attached audio (Facebook Login profiles only)
  video_volume?: number; // 1-100, volume of the video's own sound when audio_id is set
  strip_audio?: boolean; // Remove the video's own audio track (reels, video stories)
  trial_strategy?: "MANUAL" | "SS_PERFORMANCE"; // For reels
  thumb_offset?: string; // Thumbnail offset in milliseconds for reels
  user_tags?: Array<{ username: string; x?: number; y?: number; media_index?: number }>;
  made_with_ai?: boolean; // Disclose AI-generated content
  alt_text?: string | string[]; // One string, or one per media item in order
  disable_comment?: boolean; // Turn comments off right after publishing (posts, reels)
  location_id?: string; // Numeric id of a Facebook Page with an address (posts, reels; not stories)
  share_to_feed?: boolean; // Reels: false publishes to the Reels tab only
  comment_dm?: CommentDmParams | null; // DM people who comment a keyword (posts, reels)
}

/**
 * Platform-specific parameters for YouTube
 */
export interface YouTubeParams {
  title?: string; // Video title
  privacy_status?: "public" | "unlisted" | "private"; // Video visibility
  cover_url?: string; // Custom thumbnail URL
  made_for_kids?: boolean; // Whether the video is made for kids
  tags?: string[]; // Tags for the video
  category_id?: string; // YouTube video category ID (defaults to "22" / People & Blogs)
  contains_synthetic_media?: boolean; // Disclose if the video contains altered or synthetic (AI-generated) content
  playlist_id?: string; // Add the video to this playlist (from youtube_playlists_list)
  first_comment?: string; // Posted once YouTube finishes processing the video (max 10,000 chars)
  notify_subscribers?: boolean; // false uploads without notifying subscribers (default true)
}

/**
 * Platform-specific parameters for TikTok
 */
export interface TikTokParams {
  format?: "video" | "image"; // Content format (video is default)
  privacy_status?: "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "FOLLOWER_OF_CREATOR" | "SELF_ONLY";
  photo_cover_index?: number; // Index (0-based) of photo to use as cover (image format)
  auto_add_music?: boolean; // Enable automatic music (image format)
  made_with_ai?: boolean; // Mark content as AI-generated (video format)
  disable_comment?: boolean; // Disable comments
  first_comment?: string; // TikTok Business profiles only (max 150 chars); posted once the post is public
  disable_duet?: boolean; // Disable duets (video format)
  disable_stitch?: boolean; // Disable stitches (video format)
  brand_content_toggle?: boolean; // Mark as paid partnership promoting a third-party business
  brand_organic_toggle?: boolean; // Mark as paid partnership promoting your own brand
  upload_as_draft?: boolean; // Send to the creator's TikTok inbox instead of publishing
  thumb_offset?: string; // Video cover frame in milliseconds
  title?: string; // Image posts: title above the caption, max 90 chars (truncated)
  audio_id?: string; // song_clip_id from tiktok_trending_music (Business API profiles)
  audio_volume?: number; // 0-100, default 50, volume of the attached music (video)
  video_volume?: number; // 0-100, volume of the video's own audio when audio_id is set
  strip_audio?: boolean; // Remove the video's own audio track before publishing (video)
}

/**
 * Platform-specific parameters for Facebook
 */
export interface FacebookParams {
  format?: "post" | "story" | "reel";
  title?: string; // Title of the reel
  first_comment?: string; // Comment to add after posting
  page_id?: string; // Page ID when you have multiple pages
  link?: string; // Link post with preview card; text-only, can't combine with media
  alt_text?: string | string[];
  cover_url?: string; // Cover image for feed videos and reels (URL or local file path), up to 10 MB
  made_with_ai?: boolean; // Photo posts and reels
  upload_as_draft?: boolean; // Save as an unpublished draft in the Page's Publishing Tools (posts, reels)
  countries?: string | string[]; // ISO 3166-1 alpha-2 country restriction
  location_id?: string | number; // Numeric id of a Facebook Page with an address (text/link/photo posts, reels; ignored on video feed posts; not stories)
  collaborators?: string | string[]; // Reels: Facebook Page IDs to invite as collaborators
  comment_dm?: CommentDmParams | null; // DM people who comment a keyword (posts, reels)
}

/**
 * Platform-specific parameters for LinkedIn
 */
export interface LinkedInParams {
  format?: "post" | "poll";
  organization_id?: string; // Post on behalf of an organization/company page
  reshare_urn?: string; // Reshare an existing LinkedIn post
  alt_text?: string | string[];
  cover_url?: string; // Cover image for video posts (URL or local file path)
  countries?: string | string[]; // Org pages only; ISO 3166-1 alpha-2, up to 25
  poll_question?: string; // poll format: 1-140 chars
  poll_options?: string[]; // poll format: 2-4 choices, max 30 chars each
  poll_duration_days?: 1 | 3 | 7 | 14; // poll format, default 7
  document_title?: string; // Title shown above an attached document; defaults to the file name
  first_comment?: string; // Posted right after publishing as the same author (max 1,250 chars)
}

/**
 * Platform-specific parameters for Pinterest
 */
export interface PinterestParams {
  cover_url?: string; // Cover image for video pins (URL or local file path)
  board_id?: string;
  title?: string;
  destination_link?: string; // URL the pin links to (max 2,048 chars)
  thumb_offset?: number; // Video thumbnail offset in seconds
  alt_text?: string; // Image pins; truncated to 500 chars
}

/**
 * Platform-specific parameters for Twitter/X
 */
export interface TwitterParams {
  format?: "post" | "poll";
  alt_text?: string | string[];
  poll_options?: string[]; // poll format: 2-4 choices, max 25 chars each
  poll_duration_minutes?: number; // poll format: 5-10080
  reply_settings?: "following" | "mentionedUsers" | "subscribers" | "verified"; // post + poll; omitted = everyone
  quote_tweet_id?: string; // Tweet ID or URL; first tweet only in a thread
  reply_to_tweet_id?: string; // Tweet ID or URL; first tweet only; not with reply_settings
  made_with_ai?: boolean; // AI-generated media label; ignored without media
  paid_partnership?: boolean; // Paid partnership label
}

/**
 * Platform-specific parameters for Threads
 */
export interface ThreadsParams {
  alt_text?: string | string[];
  topic_tag?: string; // One tag, no leading #, max 50 chars, no periods or ampersands
  first_comment?: string; // Published as a reply right after publishing (max 500 chars)
}

/**
 * Platform-specific parameters for Bluesky
 */
export interface BlueskyParams {
  alt_text?: string | string[];
}

/**
 * Platform-specific parameters for Telegram
 */
export interface TelegramParams {
  chat_id: string;
  parse_mode?: "HTML" | "MarkdownV2";
  disable_link_preview?: boolean;
  disable_notification?: boolean;
}

/**
 * Platform-specific parameters for Google Business (local posts on a Business Profile location).
 * `location_id` is required by the API; kept optional in TS to allow partial-update flows.
 */
export interface GoogleBusinessParams {
  format?: "standard" | "event" | "offer";
  location_id?: string;
  language_code?: string;
  cta_action_type?: "LEARN_MORE" | "BOOK" | "ORDER" | "SHOP" | "SIGN_UP" | "CALL";
  cta_url?: string;
  event_title?: string;
  event_start_date?: string;
  event_end_date?: string;
  event_start_time?: string;
  event_end_time?: string;
  offer_coupon_code?: string;
  offer_redeem_url?: string;
  offer_terms?: string;
}

/**
 * Union type for all platform-specific parameters
 */
export interface PlatformParams {
  instagram?: InstagramParams;
  youtube?: YouTubeParams;
  tiktok?: TikTokParams;
  facebook?: FacebookParams;
  linkedin?: LinkedInParams;
  pinterest?: PinterestParams;
  twitter?: TwitterParams;
  threads?: ThreadsParams;
  bluesky?: BlueskyParams;
  telegram?: TelegramParams;
  google_business?: GoogleBusinessParams;
}

/**
 * Placement for a profile (Facebook pages, LinkedIn organizations, Pinterest boards)
 */
export interface Placement {
  id: string | null;
  name: string;
}

/**
 * Post stats snapshot record
 */
export interface StatsRecord {
  stats: Record<string, number>;
  recorded_at: string;
}

/**
 * Platform stats for a post
 */
export interface PlatformStats {
  profile_id: string;
  platform: string;
  records: StatsRecord[];
}

/**
 * Stats response for a single post
 */
export interface PostStats {
  platforms: PlatformStats[];
}

/**
 * Full stats response keyed by post ID
 */
export interface StatsResponse {
  data: Record<string, PostStats>;
}

/**
 * Stats timeseries for a single profile
 */
export interface ProfileStatsResponse {
  data: {
    profile_id: string;
    platform: string;
    placement_id: string | null;
    records: Array<{
      stats: Record<string, any>;
      recorded_at: string;
    }>;
  };
}

/**
 * Queue timeslot definition
 */
export interface QueueTimeslot {
  id: number;
  day: number; // 0=Sunday through 6=Saturday
  time: string; // HH:MM format
}

/**
 * Post queue
 */
export interface PostQueue {
  id: string;
  name: string;
  description: string | null;
  timezone: string;
  enabled: boolean;
  jitter: number;
  profile_group_id: string;
  timeslots: QueueTimeslot[];
  posts_count: number;
}

/**
 * Parameters for creating a queue
 */
export interface CreateQueueParams {
  profile_group_id: string;
  name: string;
  description?: string;
  timezone?: string;
  jitter?: number;
  timeslots?: Array<{ day: number; time: string }>;
}

/**
 * Parameters for updating a post
 */
export interface UpdatePostParams {
  content?: string;
  profiles?: string[];
  schedule?: string;
  draft?: boolean;
  media?: string[];
  platforms?: PlatformParams;
  thread?: ThreadChild[];
  queue_id?: string;
  queue_priority?: "high" | "medium" | "low";
}

/**
 * Parameters for updating a queue
 */
export interface UpdateQueueParams {
  name?: string;
  description?: string;
  timezone?: string;
  enabled?: boolean;
  jitter?: number;
  timeslots?: Array<{ day: number; time: string } | { id: number; _destroy: true }>;
}

/**
 * Comment object returned by the Comments API
 */
export interface Comment {
  id: string;
  external_id: string | null;
  body: string;
  status: "synced" | "pending" | "published" | "failed";
  author_username: string | null;
  author_avatar_url: string | null;
  author_external_id: string | null;
  parent_external_id: string | null;
  like_count: number;
  is_hidden: boolean;
  permalink: string | null;
  platform_data: any | null;
  posted_at: string | null;
  created_at: string;
  replies?: Comment[];
  attachments?: CommentAttachment[];
}

/**
 * Media attached to a synced comment (Facebook, Threads, Bluesky).
 * Instagram/YouTube/LinkedIn comments are text-only.
 */
export interface CommentAttachment {
  id: string;
  type: "image" | "video" | "audio" | "gif" | "external" | "file";
  url: string | null;
  status: string;
  external_id?: string | null;
}

/**
 * Paginated response for listing comments
 */
export interface CommentsListResponse {
  total: number;
  page: number;
  per_page: number;
  data: Comment[];
}

/**
 * Parameters for creating a comment
 */
export interface CreateCommentParams {
  text?: string;
  parent_id?: string;
  /** One attachment URL. Facebook: image. Threads: image or video. */
  media?: string[];
}

/**
 * Accepted response for async comment actions (delete, hide, unhide, like, unlike)
 */
export interface CommentActionResponse {
  accepted: boolean;
}

/**
 * Profile-scoped comment (currently Google Business reviews).
 * Reviews live on a location/placement, not on a post.
 */
export interface ProfileComment {
  id: string;
  external_id: string | null;
  parent_external_id: string | null;
  placement_id: string | null;
  body: string;
  status: "synced" | "pending" | "published" | "failed" | "failed_waiting_for_retry";
  author_username: string | null;
  author_avatar_url: string | null;
  platform_data: any | null;
  posted_at: string | null;
  created_at: string;
  error_message?: string | null;
  replies?: ProfileComment[];
}

export interface ProfileCommentsListResponse {
  total: number;
  page: number;
  per_page: number;
  data: ProfileComment[];
}

export interface CreateProfileCommentParams {
  parent_id: string;
  text: string;
}

export interface ListProfileCommentsParams {
  placement_id?: string;
  page?: number;
  per_page?: number;
}

// ─── Direct Messages (chats & messages) ──────────────────────────────

/**
 * A reaction entry on a DM message.
 */
export interface DMReaction {
  sender_external_id: string;
  emoji: string;
  reaction: string;
  at: string;
}

/**
 * A quick-reply chip on an outbound Meta DM. Rendered above the participant's
 * composer and gone once one is tapped.
 */
export interface DMQuickReply {
  content_type?: "text";
  title: string; // max 20 chars
  payload: string; // max 1000 chars, echoed back in tapped_action
}

/**
 * A button attached to an outbound Meta DM (generic-template element).
 */
export interface DMButton {
  type: "web_url" | "postback";
  title: string; // max 20 chars
  url?: string; // web_url buttons — must be https://
  payload?: string; // postback buttons — max 1000 chars
}

/**
 * Extra generic-template fields for the card carrying `buttons`.
 */
export interface DMCard {
  subtitle?: string; // max 80 chars
  image_url?: string; // https:// only
  default_action?: { type: "web_url"; url: string };
}

/**
 * Set on an inbound message created by a tap on an interactive element you
 * sent — a quick reply, a button postback, an ice breaker, or a Telegram
 * callback query.
 */
export interface DMTappedAction {
  kind: "quick_reply" | "postback" | "callback_query";
  payload: string;
  title: string | null;
}

/**
 * Media attachment on a DM message (inbound or outbound).
 */
export interface DMAttachment {
  id: string;
  type: "image" | "video" | "audio" | "sticker" | "file";
  url: string | null;
  status: "pending" | "processed" | "failed";
  external_id?: string | null;
}

/**
 * A chat (1:1 conversation) on a DM-capable profile.
 */
export interface Chat {
  id: string;
  profile_id: string;
  platform: string; // facebook | instagram | telegram | bluesky | whatsapp
  external_placement_id?: string | null; // WhatsApp phone number id / Facebook page id
  group?: boolean; // WhatsApp group chat
  participant_external_id: string;
  participant_username: string | null;
  participant_name: string | null;
  participant_avatar_url: string | null;
  external_conversation_id: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  last_message_at: string | null;
  metadata: Record<string, any> | null;
  archived?: boolean; // present on Bluesky archive/unarchive responses
  within_messaging_window?: boolean; // WhatsApp only
  created_at: string;
}

/**
 * A direct message within a chat.
 */
export interface DirectMessage {
  id: string;
  chat_id: string;
  external_id: string | null;
  direction: "inbound" | "outbound";
  body: string;
  status: "pending" | "published" | "failed_waiting_for_retry" | "failed" | "received";
  tag: string | null;
  external_comment_id?: string | null;
  error_message: string | null;
  platform_data: Record<string, any> | null;
  external_posted_at: string | null;
  external_delivered_at?: string | null;
  external_read_at?: string | null;
  external_edited_at?: string | null;
  reply_to_external_id?: string | null;
  reply_markup?: Record<string, any> | null;
  quick_replies?: DMQuickReply[] | null;
  buttons?: DMButton[] | null;
  card?: DMCard | null;
  tapped_action?: DMTappedAction | null;
  interactive?: Record<string, any> | null; // WhatsApp interactive payload
  location?: WhatsappLocation | null; // WhatsApp location message
  contacts?: Record<string, any>[] | null; // WhatsApp contact cards
  template?: WhatsappMessageTemplateRef | null; // WhatsApp template send
  external_deleted_at?: string | null;
  reactions?: DMReaction[];
  attachments?: DMAttachment[];
  is_unsupported?: boolean;
  created_at: string;
}

export interface ChatsListResponse {
  total: number;
  page: number;
  per_page: number;
  data: Chat[];
}

export interface MessagesListResponse {
  total: number;
  page: number;
  per_page: number;
  data: DirectMessage[];
}

export interface ListChatsParams {
  page?: number;
  per_page?: number;
  before?: string;
  after?: string;
}

export interface CreateChatParams {
  participant_external_id: string;
  placement_id?: string; // required for WhatsApp (phone number id), optional Facebook page id
  participant_username?: string;
  participant_name?: string;
}

export interface ListMessagesParams {
  page?: number;
  per_page?: number;
  direction?: "inbound" | "outbound";
  status?: string;
}

export interface SendMessageParams {
  body?: string;
  media?: string[]; // max 1; URL or local file path
  tag?: "HUMAN_AGENT";
  reply_to_external_id?: string;
  reply_markup?: Record<string, any>;
  quick_replies?: DMQuickReply[]; // Facebook/Instagram only, max 13
  buttons?: DMButton[]; // Facebook/Instagram only, max 3
  card?: DMCard; // requires buttons
  template?: WhatsappTemplateSend; // WhatsApp only
  interactive?: Record<string, any>; // WhatsApp only
  location?: WhatsappLocation; // WhatsApp only
  contacts?: Record<string, any>[]; // WhatsApp only
  category?: "utility"; // WhatsApp only
  link_preview?: boolean; // WhatsApp only
  voice_note?: boolean; // WhatsApp only
  filename?: string; // WhatsApp only
}

export interface WhatsappLocation {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}

export interface WhatsappTemplateSend {
  id?: string;
  name?: string;
  language?: string;
  variables?: string[];
  button_params?: { index: number; sub_type: string; parameters?: unknown[] }[];
  header_media?: { link?: string; id?: string };
  header_location?: WhatsappLocation;
}

export interface WhatsappMessageTemplateRef {
  id: string;
  external_id: string | null;
  name: string;
  language: string;
  variables: string[] | null;
}

export interface WhatsappTemplate {
  id: string;
  external_id: string | null;
  profile_id: string;
  name: string;
  language: string;
  category: string | null;
  status: string | null;
  parameter_format: string | null;
  components: unknown[] | null;
  message_send_ttl_seconds?: number;
  rejected_reason?: string;
  quality_score?: Record<string, any>;
  variable_count: number;
  created_at: string;
  updated_at: string;
}

export interface WhatsappTemplatesListResponse {
  data: WhatsappTemplate[];
}

export interface PrivateReplyParams {
  text: string;
  quick_replies?: DMQuickReply[]; // max 13
  buttons?: DMButton[]; // max 3
  card?: DMCard; // requires buttons
}

export interface EditMessageParams {
  body?: string;
  reply_markup?: Record<string, any>;
}

export interface ReactMessageParams {
  reaction?: string;
  emoji?: string;
}

export interface UploadResponse {
  key: string; // signed token to pass in a post's media array
  upload_url: string; // tmpfiles.postproxy.dev URL the file is uploaded to
  browser_url?: string; // HTML upload form for the user (fallback when the agent can't POST)
  expires_in: number; // seconds until the upload URL expires
  instructions?: {
    automatic: string;
    fallback: string;
    next_step: string;
  };
}

/**
 * Activity snapshot returned by GET /api/summary.
 *
 * The engagement objects are open maps — the metric keys vary by network — and
 * `engagement` / `dms` are null when those features are off for the account.
 */
export interface SummaryResponse {
  window: {
    label: string | null;
    from: string;
    to: string;
    previous_from: string | null;
    backlog_from: string;
  };
  posts: {
    published: number;
    published_previous: number | null;
    failed: number;
    scheduled_ahead: number;
    next_scheduled_at: string | null;
    by_platform: Record<string, { published: number; failed: number }>;
  };
  engagement: {
    total: Record<string, number>;
    by_platform: Record<string, Record<string, number>>;
    posts_with_insights: number;
    insights_capped_at?: number;
  } | null;
  comments: {
    received: number;
    received_previous: number | null;
    awaiting_reply: number;
    by_platform: Record<string, number>;
  };
  reviews: {
    received: number;
    received_previous: number | null;
    awaiting_reply: number;
  };
  dms: {
    inbound: number;
    outbound: number;
    chats_awaiting_reply: number;
    reply_window_closing: number;
  } | null;
  api: {
    calls: number;
    calls_previous: number | null;
  };
}
