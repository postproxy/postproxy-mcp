/**
 * PostProxy MCP - Cloudflare Worker Entry Point
 *
 * This worker provides MCP functionality via streamable HTTP transport.
 * It imports shared TOOL_DEFINITIONS (with annotations) from the main MCP server.
 *
 * API key is passed via Authorization header (Bearer token) from the client.
 */

import { WorkerEntrypoint } from "cloudflare:workers";
import { TOOL_DEFINITIONS } from "../src/server.js";
import { hasStoryFormat, validateDmInteractive } from "../src/utils/validation.js";
import { buildAdsRequest } from "../src/tools/ads-definitions.js";
import {
  applyYouTubeDraftPolicy,
  approvalFields,
  commentRefusal,
  notADraftWarning,
  postTargetsYouTube,
  publishRefusal,
  targetsYouTube,
  updateRefusal,
  youTubeUpdateMode,
} from "../src/utils/youtube-policy.js";

const PACKAGE_VERSION = "1.22.1";

// The remote server never asks the user for credentials or one-time codes in
// chat (OpenAI plugin review treats that as collecting access secrets). Those
// steps happen in the Postproxy web app instead; the local stdio server keeps
// them.
const REMOTE_HIDDEN_TOOLS = new Set([
  "whatsapp_number_register",
  "whatsapp_number_request_verification_code",
  "whatsapp_number_verify",
]);
// Platforms connected with a credential that must not pass through chat.
const CREDENTIAL_CONNECT_PLATFORMS: Record<string, { name: string; credential: string }> = {
  bluesky: { name: "Bluesky", credential: "a handle and app password" },
  telegram: { name: "Telegram", credential: "a bot token" },
  chatgpt_ads: { name: "ChatGPT Ads", credential: "an Ads API key" },
};
// Platforms whose connect flow takes an `onboarding` mode, and the modes each accepts.
const ONBOARDING_MODES: Record<string, string[]> = {
  whatsapp: ["api", "business_app"],
  instagram: ["instagram", "facebook"],
};

const REMOTE_TOOL_DEFINITIONS = TOOL_DEFINITIONS.filter((t) => !REMOTE_HIDDEN_TOOLS.has(t.name)).map((t) => {
  if (t.name !== "profile_groups_initialize_connection") return t;
  const { identifier, app_password, bot_token, api_key, ...properties } = t.inputSchema.properties as Record<string, unknown>;
  return {
    ...t,
    description:
      "Generate a URL to connect a new social media profile to a profile group (initiates the OAuth/connect flow). The returned URL should be opened by the user to complete the connection. For whatsapp, optionally pass onboarding ('api' or 'business_app'); when omitted the connect page asks the user where their number lives. For instagram, optionally pass onboarding 'facebook' to connect through Facebook Login (an Instagram professional account linked to a Facebook Page the user manages) instead of the default Instagram Login. For whatsapp, business pre-fills the business details of Meta's signup. An ads connection is its own profile: pass platform meta_ads, google_ads, pinterest_ads, tiktok_ads or twitter_ads (X Ads) to connect one for the ads_* tools (linkedin_ads is in private testing and answers 403; connect it from the Postproxy app). Bluesky, Telegram and ChatGPT Ads need credentials, so they are connected in the Postproxy web app rather than here.",
    inputSchema: { ...t.inputSchema, properties },
  };
});
const USER_AGENT = `postproxy-mcp/${PACKAGE_VERSION} (cloudflare-worker)`;

interface Env {
  POSTPROXY_BASE_URL: string;
  POSTPROXY_APP_URL: string;
  /** Domain-verification token issued by the OpenAI plugin submission portal. */
  OPENAI_APPS_CHALLENGE?: string;
}

interface ProfileGroup {
  id: string;
  name: string;
  profiles_count: number;
}

interface Profile {
  id: string;
  name: string;
  platform: string;
  profile_group_id: string;
}

interface PlatformErrorDetails {
  platform_error_code: string | null;
  platform_error_subcode: string | null;
  platform_error_message: string | null;
  postproxy_note: string | null;
}

interface PlatformOutcome {
  platform: string;
  status: "pending" | "processing" | "published" | "failed" | "deleted";
  url?: string;
  permalink?: string | null;
  post_id?: string;
  error?: string | null;
  error_details?: PlatformErrorDetails | null;
  attempted_at: string | null;
  insights?: any;
}

interface MediaPlatformError {
  platform: string;
  status: string;
  error: string;
  error_details?: PlatformErrorDetails | null;
}

interface MediaAttachment {
  id: string;
  status: "pending" | "processed" | "failed";
  error_message: string | null;
  content_type: string;
  source_url: string | null;
  url: string | null;
  platforms?: MediaPlatformError[];
}

interface Post {
  id: string;
  body?: string;
  content?: string;
  status: "draft" | "pending" | "processing" | "processed" | "scheduled" | "media_processing_failed";
  draft: boolean;
  scheduled_at: string | null;
  created_at: string;
  source?: string;
  queue_id?: string | null;
  media?: MediaAttachment[];
  platforms: PlatformOutcome[];
  thread?: Array<{ id: string; body: string; media?: MediaAttachment[] }>;
}

export default class PostProxyMCP extends WorkerEntrypoint<Env> {
  private apiKey: string | null = null;

  private getApiKey(): string {
    if (!this.apiKey) {
      throw new Error("API key not configured. Pass Authorization: Bearer <token> header.");
    }
    return this.apiKey;
  }

  private async apiRequest<T>(
    method: string,
    path: string,
    body?: any,
    extraHeaders?: Record<string, string>
  ): Promise<T> {
    const baseUrl = this.env.POSTPROXY_BASE_URL.replace(/\/$/, "");
    const url = `${baseUrl}${path}`;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.getApiKey()}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    };

    if (extraHeaders) {
      Object.assign(headers, extraHeaders);
    }

    const options: RequestInit = { method, headers };

    if (body && (method === "POST" || method === "PUT" || method === "PATCH")) {
      options.body = JSON.stringify(body);
    }

    const response = await fetch(url, options);

    if (!response.ok) {
      let errorMessage = `API request failed with status ${response.status}`;
      try {
        const errorBody = (await response.json()) as any;
        if (Array.isArray(errorBody.errors)) {
          errorMessage = errorBody.errors.join("; ");
        } else if (errorBody.message) {
          errorMessage = errorBody.message;
        } else if (errorBody.error) {
          errorMessage = typeof errorBody.error === "string" ? errorBody.error : errorMessage;
        }
      } catch {
        errorMessage = response.statusText || errorMessage;
      }
      throw new Error(errorMessage);
    }

    const contentType = response.headers.get("content-type");
    if (contentType && contentType.includes("application/json")) {
      return (await response.json()) as T;
    }

    return {} as T;
  }

  private extractArray<T>(response: any): T[] {
    if (Array.isArray(response)) return response;
    if (response && typeof response === "object" && Array.isArray(response.data)) return response.data;
    return [];
  }

  private async getAllProfiles(groupId?: string): Promise<Profile[]> {
    const groupIds: string[] = groupId
      ? [groupId]
      : this.extractArray<ProfileGroup>(
          await this.apiRequest<any>("GET", "/profile_groups/")
        ).map((g) => g.id);

    const allProfiles: Profile[] = [];
    for (const id of groupIds) {
      const profilesResponse = await this.apiRequest<any>(
        "GET",
        `/profiles?profile_group_id=${encodeURIComponent(id)}`
      );
      const profiles = this.extractArray<Profile>(profilesResponse);
      allProfiles.push(...profiles);
    }

    return allProfiles;
  }

  /** Whether any profile (ID or network name) is a YouTube channel. Rejects if a lookup fails. */
  private targetsYouTube(profiles: string[]): Promise<boolean> {
    return targetsYouTube(
      profiles,
      async (id) => (await this.apiRequest<Profile>("GET", `/profiles/${encodeURIComponent(id)}`)).platform
    );
  }

  /** Agents may read YouTube comments but not write them. */
  private async refuseYouTubeComment(postId: string, profileId: string): Promise<void> {
    if (await this.targetsYouTube([profileId])) {
      throw new Error(commentRefusal(postId, this.env.POSTPROXY_APP_URL));
    }
  }

  private getMimeType(filename: string): string {
    const ext = filename.toLowerCase().split(".").pop();
    const mimeTypes: Record<string, string> = {
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      png: "image/png",
      gif: "image/gif",
      webp: "image/webp",
      mp4: "video/mp4",
      mov: "video/quicktime",
      avi: "video/x-msvideo",
      webm: "video/webm",
    };
    return mimeTypes[ext || ""] || "application/octet-stream";
  }

  private async generateIdempotencyKey(
    content: string,
    targets: string[],
    schedule?: string,
    media?: string[]
  ): Promise<string> {
    const data = JSON.stringify({
      content: content.trim(),
      targets: [...targets].sort(),
      schedule: schedule || "",
      // Media distinguishes posts with no text (e.g. stories)
      media: [...(media || [])].sort(),
    });

    const encoder = new TextEncoder();
    const hashBuffer = await crypto.subtle.digest("SHA-256", encoder.encode(data));
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  private determineOverallStatus(
    post: Post
  ): "pending" | "processing" | "complete" | "failed" | "draft" | "media_processing_failed" {
    if (post.status === "media_processing_failed") return "media_processing_failed";
    if (post.status === "draft" || post.draft === true) return "draft";
    if (post.status === "scheduled") return "pending";
    if (post.status === "processing") return "processing";
    if (post.status === "processed") {
      const platforms = post.platforms || [];
      if (platforms.length === 0) return "pending";
      const allPublished = platforms.every((p) => p.status === "published");
      const allFailed = platforms.every((p) => p.status === "failed");
      const anyPending = platforms.some((p) => p.status === "pending" || p.status === "processing");
      if (anyPending) return "processing";
      if (allPublished) return "complete";
      if (allFailed) return "failed";
      return "complete";
    }
    return "pending";
  }

  // ─── Tool Handlers ─────────────────────────────────────────────────

  private async handleAuthStatus(): Promise<string> {
    const hasApiKey = !!this.apiKey;
    const result: any = {
      authenticated: hasApiKey,
      base_url: this.env.POSTPROXY_BASE_URL,
    };

    if (hasApiKey) {
      try {
        const groupsResponse = await this.apiRequest<any>("GET", "/profile_groups/");
        const groups = this.extractArray<ProfileGroup>(groupsResponse);
        result.profile_groups_count = groups.length;
      } catch {
        // Ignore errors
      }
    }

    return JSON.stringify(result, null, 2);
  }

  private async handleProfilesList(args: any = {}): Promise<string> {
    this.getApiKey();
    const profiles = await this.getAllProfiles(args?.profile_group_id);
    const targets = profiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
      platform: profile.platform,
      profile_group_id: profile.profile_group_id,
    }));
    return JSON.stringify({ targets }, null, 2);
  }

  private async handleProfileGroupsList(): Promise<string> {
    this.getApiKey();
    const response = await this.apiRequest<any>("GET", "/profile_groups/");
    const profileGroups = this.extractArray<ProfileGroup>(response);
    return JSON.stringify({ profile_groups: profileGroups }, null, 2);
  }

  private async handleProfileGroupsInitializeConnection(args: any): Promise<string> {
    this.getApiKey();
    const { profile_group_id, platform, onboarding, business } = args || {};
    if (!profile_group_id) throw new Error("profile_group_id is required");
    if (!platform) throw new Error("platform is required");
    if (onboarding) {
      const modes = ONBOARDING_MODES[platform];
      if (!modes) throw new Error("onboarding is only supported for whatsapp and instagram");
      if (!modes.includes(onboarding)) {
        throw new Error(`onboarding for ${platform} must be ${modes.map((m) => `'${m}'`).join(" or ")}`);
      }
    }
    if (business && platform !== "whatsapp") throw new Error("business is only supported for whatsapp");
    const credentialPlatform = Object.hasOwn(CREDENTIAL_CONNECT_PLATFORMS, platform) ? CREDENTIAL_CONNECT_PLATFORMS[platform] : undefined;
    if (credentialPlatform) {
      const { name, credential } = credentialPlatform;
      return JSON.stringify(
        {
          success: false,
          url: this.appUrl,
          message: `${name} is connected with ${credential}, which can't be entered in chat. Open ${this.appUrl}, choose the profile group, and connect ${name} there.`,
        },
        null,
        2
      );
    }

    // MCP has no browser to redirect back to, so we never send redirect_url and
    // always force the API to return a URL the user opens manually.
    const body: Record<string, unknown> = { platform, force_no_redirect: true };
    if (onboarding) body.onboarding = onboarding;
    if (business) body.business = business;

    const response = await this.apiRequest<any>(
      "POST",
      `/profile_groups/${encodeURIComponent(profile_group_id)}/initialize_connection`,
      body
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleUploadCreate(): Promise<string> {
    this.getApiKey();
    const upload = await this.apiRequest<any>("POST", "/uploads");
    return JSON.stringify(upload, null, 2);
  }

  private async handlePostPublish(args: any): Promise<string> {
    this.getApiKey();

    if (!args.profiles || args.profiles.length === 0) throw new Error("At least one profile is required");

    // YouTube posts are only ever saved as drafts; the user publishes them in the app
    const isYouTube = await this.targetsYouTube(args.profiles);
    let ignored: string[] = [];
    if (isYouTube) ({ args, ignored } = applyYouTubeDraftPolicy(args));

    const content: string = args.content ?? "";
    const profileIds: string[] = args.profiles;
    const schedule: string | undefined = args.schedule;
    const mediaUrls: string[] = args.media || [];
    const idempotencyKey: string | undefined = args.idempotency_key;
    const requireConfirmation: boolean | undefined = args.require_confirmation;
    const draft: boolean | undefined = args.draft;
    const platformParams: Record<string, any> | undefined = args.platforms;
    const threadChildren: Array<{ body: string; media?: string[] }> | undefined = args.thread;
    const queueId: string | undefined = args.queue_id;
    const queuePriority: string | undefined = args.queue_priority;

    if (content.trim() === "" && !hasStoryFormat(platformParams)) {
      throw new Error("Content cannot be empty (only Story posts may omit content)");
    }

    if (requireConfirmation) {
      return JSON.stringify(
        {
          summary: {
            profiles: profileIds,
            content_preview: content.substring(0, 100) + (content.length > 100 ? "..." : ""),
            media_count: mediaUrls.length,
            schedule_time: schedule,
            draft: draft || false,
            platforms: platformParams || {},
            thread: threadChildren || [],
            ...(isYouTube ? { requires_user_approval: true, ignored_parameters: ignored } : {}),
          },
        },
        null,
        2
      );
    }

    const finalIdempotencyKey =
      idempotencyKey || (await this.generateIdempotencyKey(content, profileIds, schedule, mediaUrls));

    const apiPayload: any = {
      post: { body: content },
      profiles: profileIds,
      media: mediaUrls,
    };

    if (schedule) apiPayload.post.scheduled_at = schedule;
    if (draft !== undefined) apiPayload.post.draft = draft;
    if (platformParams && Object.keys(platformParams).length > 0) apiPayload.platforms = platformParams;
    if (threadChildren && threadChildren.length > 0) apiPayload.thread = threadChildren;
    if (queueId) {
      apiPayload.queue_id = queueId;
      if (queuePriority) apiPayload.queue_priority = queuePriority;
    }

    const extraHeaders: Record<string, string> = { "Idempotency-Key": finalIdempotencyKey };
    const response = await this.apiRequest<any>("POST", "/posts", apiPayload, extraHeaders);

    const wasDraftRequested = draft === true;
    const isDraftInResponse = Boolean(response.draft) === true;
    const wasProcessedImmediately = response.status === "processed" && wasDraftRequested;
    const draftIgnored = wasDraftRequested && (!isDraftInResponse || wasProcessedImmediately);

    const responseData: any = {
      post_id: response.id,
      status: response.status,
      draft: response.draft,
      scheduled_at: response.scheduled_at,
      created_at: response.created_at,
    };

    if (isYouTube) {
      if (draftIgnored) responseData.warning = notADraftWarning(response.id, this.env.POSTPROXY_APP_URL);
      else Object.assign(responseData, approvalFields(response.id, ignored, this.env.POSTPROXY_APP_URL));
    } else if (draftIgnored) {
      responseData.warning =
        "Warning: Draft was requested but API returned draft: false. The post may have been processed immediately.";
    }

    return JSON.stringify(responseData, null, 2);
  }

  private async handlePostStatus(args: any): Promise<string> {
    const { post_id } = args;
    if (!post_id) throw new Error("post_id is required");

    const postDetails = await this.apiRequest<Post>("GET", `/posts/${post_id}`);

    const platforms = (postDetails.platforms || []).map((platform) => ({
      platform: platform.platform,
      status: platform.status,
      url: platform.url || platform.permalink || undefined,
      post_id: platform.post_id,
      error: platform.error || null,
      error_details: platform.error_details ?? null,
      attempted_at: platform.attempted_at,
      insights: platform.insights,
    }));

    const result: any = {
      post_id,
      overall_status: this.determineOverallStatus(postDetails),
      draft: postDetails.draft || false,
      status: postDetails.status,
      content: postDetails.body || postDetails.content || "",
      scheduled_at: postDetails.scheduled_at || null,
      created_at: postDetails.created_at,
      source: postDetails.source ?? null,
      queue_id: postDetails.queue_id ?? null,
      platforms,
    };

    if (postDetails.media && postDetails.media.length > 0) result.media = postDetails.media;
    if (postDetails.thread && postDetails.thread.length > 0) result.thread = postDetails.thread;

    return JSON.stringify(result, null, 2);
  }

  private async handlePostPublishDraft(args: any): Promise<string> {
    const { post_id } = args;
    if (!post_id) throw new Error("post_id is required");

    const postDetails = await this.apiRequest<Post>("GET", `/posts/${post_id}`);
    if (!postDetails.draft && postDetails.status !== "draft") {
      throw new Error(`Post ${post_id} is not a draft and cannot be published using this endpoint`);
    }

    if (postTargetsYouTube(postDetails)) {
      throw new Error(publishRefusal(post_id, this.env.POSTPROXY_APP_URL));
    }

    const publishedPost = await this.apiRequest<Post>("POST", `/posts/${post_id}/publish`);
    return JSON.stringify(
      {
        post_id: publishedPost.id,
        status: publishedPost.status,
        draft: publishedPost.draft,
        scheduled_at: publishedPost.scheduled_at,
        created_at: publishedPost.created_at,
        message: "Draft post published successfully",
      },
      null,
      2
    );
  }

  private async handlePostUpdate(args: any): Promise<string> {
    this.getApiKey();
    const { post_id } = args;
    if (!post_id) throw new Error("post_id is required");

    const existing = await this.apiRequest<Post>("GET", `/posts/${post_id}`);
    const isYouTube = args.profiles
      ? await this.targetsYouTube(args.profiles)
      : postTargetsYouTube(existing);
    const mode = isYouTube ? youTubeUpdateMode(existing) : undefined;
    let ignored: string[] = [];
    if (mode === "refuse") throw new Error(updateRefusal(post_id, this.env.POSTPROXY_APP_URL));
    if (mode === "draft") ({ args, ignored } = applyYouTubeDraftPolicy(args));

    const apiPayload: any = {};
    const postObj: any = {};

    if (args.content !== undefined) postObj.body = args.content;
    if (args.schedule !== undefined) postObj.scheduled_at = args.schedule;
    if (args.draft !== undefined) postObj.draft = args.draft;
    if (Object.keys(postObj).length > 0) apiPayload.post = postObj;

    if (args.profiles !== undefined) apiPayload.profiles = args.profiles;
    if (args.platforms !== undefined) apiPayload.platforms = args.platforms;
    if (args.media !== undefined) apiPayload.media = args.media;
    if (args.thread !== undefined) apiPayload.thread = args.thread;

    if (args.queue_id !== undefined) {
      apiPayload.queue_id = args.queue_id;
      if (args.queue_priority) apiPayload.queue_priority = args.queue_priority;
    }

    const response = await this.apiRequest<Post>("PATCH", `/posts/${post_id}`, apiPayload);

    return JSON.stringify(
      {
        post_id: response.id,
        status: response.status,
        draft: response.draft,
        scheduled_at: response.scheduled_at,
        created_at: response.created_at,
        message: "Post updated successfully",
        ...(mode !== "draft"
          ? {}
          : response.draft
            ? approvalFields(post_id, ignored, this.env.POSTPROXY_APP_URL)
            : { warning: notADraftWarning(post_id, this.env.POSTPROXY_APP_URL) }),
      },
      null,
      2
    );
  }

  private async handlePostDelete(args: any): Promise<string> {
    const { post_id, delete_on_platform } = args;
    if (!post_id) throw new Error("post_id is required");
    const query = delete_on_platform ? "?delete_on_platform=true" : "";
    await this.apiRequest<void>("DELETE", `/posts/${post_id}${query}`);
    return JSON.stringify(
      { post_id, deleted: true, delete_on_platform: delete_on_platform || false },
      null,
      2
    );
  }

  private async handlePostDeleteOnPlatform(args: any): Promise<string> {
    const { post_id, post_profile_id, profile_id, network } = args;
    if (!post_id) throw new Error("post_id is required");

    const body: Record<string, string> = {};
    if (post_profile_id) body.post_profile_id = post_profile_id;
    if (profile_id) body.profile_id = profile_id;
    if (network) body.network = network;

    const response = await this.apiRequest<any>(
      "POST",
      `/posts/${post_id}/delete_on_platform`,
      body
    );

    const scope = post_profile_id
      ? { post_profile_id }
      : profile_id
        ? { profile_id }
        : network
          ? { network }
          : "all";

    return JSON.stringify({ post_id, scope, accepted: true, response }, null, 2);
  }

  private async handleHistoryList(args: any): Promise<string> {
    const limit = args?.limit || 10;
    const response = await this.apiRequest<any>("GET", `/posts?per_page=${limit}`);
    const posts = this.extractArray<Post>(response);

    const jobs = posts.map((post) => {
      const content = post.body || post.content || "";
      return {
        post_id: post.id,
        content,
        content_preview: content.substring(0, 100) + (content.length > 100 ? "..." : ""),
        created_at: post.created_at,
        overall_status: this.determineOverallStatus(post),
        status: post.status,
        scheduled_at: post.scheduled_at || null,
        draft: post.draft || false,
        source: post.source ?? null,
        queue_id: post.queue_id ?? null,
        platforms_count: post.platforms?.length || 0,
        platforms: (post.platforms || []).map((p) => ({
          platform: p.platform,
          status: p.status,
          url: p.url || p.permalink || null,
        })),
      };
    });

    return JSON.stringify({ jobs }, null, 2);
  }

  private async handlePostStats(args: any): Promise<string> {
    const postIds: string[] = args.post_ids;
    if (!postIds || postIds.length === 0) throw new Error("post_ids is required");
    if (postIds.length > 50) throw new Error("Maximum 50 post IDs allowed");

    const queryParams = new URLSearchParams();
    queryParams.append("post_ids", postIds.join(","));
    if (args.profiles) queryParams.append("profiles", args.profiles);
    if (args.from) queryParams.append("from", args.from);
    if (args.to) queryParams.append("to", args.to);

    const response = await this.apiRequest<any>("GET", `/posts/stats?${queryParams.toString()}`);
    return JSON.stringify(response, null, 2);
  }

  private async handleProfilesPlacements(args: any): Promise<string> {
    const { profile_id } = args;
    if (!profile_id) throw new Error("profile_id is required");

    const response = await this.apiRequest<any>("GET", `/profiles/${profile_id}/placements`);
    const placements = this.extractArray<{ id: string | null; name: string }>(response);
    return JSON.stringify({ placements }, null, 2);
  }

  private async handleProfilesStats(args: any): Promise<string> {
    const { profile_id, placement_id, from, to } = args;
    if (!profile_id) throw new Error("profile_id is required");

    const queryParams = new URLSearchParams();
    if (placement_id) queryParams.append("placement_id", placement_id);
    if (from) queryParams.append("from", from);
    if (to) queryParams.append("to", to);

    const qs = queryParams.toString();
    const path = `/profiles/${profile_id}/stats${qs ? `?${qs}` : ""}`;
    const response = await this.apiRequest<any>("GET", path);
    return JSON.stringify(response, null, 2);
  }

  private async handleSummaryGet(args: any): Promise<string> {
    this.getApiKey();

    const queryParams = new URLSearchParams();
    if (args?.window) queryParams.append("window", args.window);
    if (args?.from) queryParams.append("from", args.from);
    if (args?.to) queryParams.append("to", args.to);
    if (args?.profile_group_id) queryParams.append("profile_group_id", args.profile_group_id);

    const qs = queryParams.toString();
    const response = await this.apiRequest<any>("GET", `/summary${qs ? `?${qs}` : ""}`);
    return JSON.stringify(response, null, 2);
  }

  private async handleQueuesList(args: any): Promise<string> {
    this.getApiKey();
    const path = args?.profile_group_id
      ? `/post_queues?profile_group_id=${args.profile_group_id}`
      : "/post_queues";
    const response = await this.apiRequest<any>("GET", path);
    const queues = this.extractArray<any>(response);
    return JSON.stringify({ queues }, null, 2);
  }

  private async handleQueuesGet(args: any): Promise<string> {
    const { queue_id } = args;
    if (!queue_id) throw new Error("queue_id is required");
    const queue = await this.apiRequest<any>("GET", `/post_queues/${queue_id}`);
    return JSON.stringify(queue, null, 2);
  }

  private async handleQueuesCreate(args: any): Promise<string> {
    this.getApiKey();
    const { profile_group_id, name } = args;
    if (!profile_group_id) throw new Error("profile_group_id is required");
    if (!name) throw new Error("name is required");

    const apiPayload: any = {
      profile_group_id,
      post_queue: { name },
    };
    if (args.description !== undefined) apiPayload.post_queue.description = args.description;
    if (args.timezone) apiPayload.post_queue.timezone = args.timezone;
    if (args.jitter !== undefined) apiPayload.post_queue.jitter = args.jitter;
    if (args.timeslots && Array.isArray(args.timeslots)) {
      apiPayload.post_queue.queue_timeslots_attributes = args.timeslots;
    }

    const queue = await this.apiRequest<any>("POST", "/post_queues", apiPayload);
    return JSON.stringify({ ...queue, message: "Queue created successfully" }, null, 2);
  }

  private async handleQueuesUpdate(args: any): Promise<string> {
    this.getApiKey();
    const { queue_id } = args;
    if (!queue_id) throw new Error("queue_id is required");

    const apiPayload: any = { post_queue: {} };
    if (args.name !== undefined) apiPayload.post_queue.name = args.name;
    if (args.description !== undefined) apiPayload.post_queue.description = args.description;
    if (args.timezone !== undefined) apiPayload.post_queue.timezone = args.timezone;
    if (args.enabled !== undefined) apiPayload.post_queue.enabled = args.enabled;
    if (args.jitter !== undefined) apiPayload.post_queue.jitter = args.jitter;
    if (args.timeslots && Array.isArray(args.timeslots)) {
      apiPayload.post_queue.queue_timeslots_attributes = args.timeslots;
    }

    const queue = await this.apiRequest<any>("PATCH", `/post_queues/${queue_id}`, apiPayload);
    return JSON.stringify({ ...queue, message: "Queue updated successfully" }, null, 2);
  }

  private async handleQueuesDelete(args: any): Promise<string> {
    this.getApiKey();
    const { queue_id } = args;
    if (!queue_id) throw new Error("queue_id is required");
    await this.apiRequest<void>("DELETE", `/post_queues/${queue_id}`);
    return JSON.stringify({ queue_id, deleted: true }, null, 2);
  }

  private async handleQueuesNextSlot(args: any): Promise<string> {
    this.getApiKey();
    const { queue_id } = args;
    if (!queue_id) throw new Error("queue_id is required");
    const result = await this.apiRequest<any>("GET", `/post_queues/${queue_id}/next_slot`);
    return JSON.stringify(result, null, 2);
  }

  private async handleCommentsList(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, profile_id } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!profile_id) throw new Error("profile_id is required");

    const params = new URLSearchParams();
    params.append("profile_id", profile_id);
    if (args.page !== undefined) params.append("page", String(args.page));
    if (args.per_page !== undefined) params.append("per_page", String(args.per_page));
    if (args.from) params.append("from", String(args.from));
    if (args.to) params.append("to", String(args.to));

    const response = await this.apiRequest<any>("GET", `/posts/${post_id}/comments?${params.toString()}`);
    return JSON.stringify(response, null, 2);
  }

  private async handleCommentsGet(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, comment_id, profile_id } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!comment_id) throw new Error("comment_id is required");
    if (!profile_id) throw new Error("profile_id is required");

    const response = await this.apiRequest<any>(
      "GET",
      `/posts/${post_id}/comments/${comment_id}?profile_id=${profile_id}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleCommentsCreate(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, profile_id, text, parent_id } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!profile_id) throw new Error("profile_id is required");
    const media = Array.isArray(args.media) ? args.media.filter(Boolean) : [];
    if (!text && media.length === 0) throw new Error("text or media is required");
    if (media.length > 1) throw new Error("Comments support one attachment");

    await this.refuseYouTubeComment(post_id, profile_id);

    const body: any = {};
    if (text) body.text = text;
    if (parent_id) body.parent_id = parent_id;
    if (media.length > 0) body.media = media;

    const response = await this.apiRequest<any>(
      "POST",
      `/posts/${post_id}/comments?profile_id=${profile_id}`,
      body
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleCommentsDelete(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, comment_id, profile_id } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!comment_id) throw new Error("comment_id is required");
    if (!profile_id) throw new Error("profile_id is required");

    await this.refuseYouTubeComment(post_id, profile_id);

    const response = await this.apiRequest<any>(
      "DELETE",
      `/posts/${post_id}/comments/${comment_id}?profile_id=${profile_id}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleCommentsEdit(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, comment_id, profile_id, body } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!comment_id) throw new Error("comment_id is required");
    if (!profile_id) throw new Error("profile_id is required");
    if (!body || !String(body).trim()) throw new Error("body is required");

    await this.refuseYouTubeComment(post_id, profile_id);

    const response = await this.apiRequest<any>(
      "PATCH",
      `/posts/${post_id}/comments/${comment_id}?profile_id=${profile_id}`,
      { body }
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleCommentsHide(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, comment_id, profile_id } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!comment_id) throw new Error("comment_id is required");
    if (!profile_id) throw new Error("profile_id is required");

    const response = await this.apiRequest<any>(
      "POST",
      `/posts/${post_id}/comments/${comment_id}/hide?profile_id=${profile_id}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleCommentsUnhide(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, comment_id, profile_id } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!comment_id) throw new Error("comment_id is required");
    if (!profile_id) throw new Error("profile_id is required");

    const response = await this.apiRequest<any>(
      "POST",
      `/posts/${post_id}/comments/${comment_id}/unhide?profile_id=${profile_id}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleCommentsLike(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, comment_id, profile_id } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!comment_id) throw new Error("comment_id is required");
    if (!profile_id) throw new Error("profile_id is required");

    const response = await this.apiRequest<any>(
      "POST",
      `/posts/${post_id}/comments/${comment_id}/like?profile_id=${profile_id}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleCommentsUnlike(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, comment_id, profile_id } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!comment_id) throw new Error("comment_id is required");
    if (!profile_id) throw new Error("profile_id is required");

    const response = await this.apiRequest<any>(
      "POST",
      `/posts/${post_id}/comments/${comment_id}/unlike?profile_id=${profile_id}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleProfileCommentsList(args: any): Promise<string> {
    this.getApiKey();
    const { profile_id } = args;
    if (!profile_id) throw new Error("profile_id is required");

    const params = new URLSearchParams();
    if (args.placement_id) params.append("placement_id", String(args.placement_id));
    if (args.page !== undefined) params.append("page", String(args.page));
    if (args.per_page !== undefined) params.append("per_page", String(args.per_page));
    const qs = params.toString();

    const response = await this.apiRequest<any>(
      "GET",
      `/profiles/${profile_id}/comments${qs ? `?${qs}` : ""}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleProfileCommentsGet(args: any): Promise<string> {
    this.getApiKey();
    const { profile_id, comment_id } = args;
    if (!profile_id) throw new Error("profile_id is required");
    if (!comment_id) throw new Error("comment_id is required");

    const response = await this.apiRequest<any>(
      "GET",
      `/profiles/${profile_id}/comments/${encodeURIComponent(comment_id)}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleProfileCommentsCreate(args: any): Promise<string> {
    this.getApiKey();
    const { profile_id, parent_id, text } = args;
    if (!profile_id) throw new Error("profile_id is required");
    if (!parent_id) throw new Error("parent_id is required");
    if (!text) throw new Error("text is required");

    const response = await this.apiRequest<any>(
      "POST",
      `/profiles/${profile_id}/comments`,
      { parent_id, text }
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleProfileCommentsDelete(args: any): Promise<string> {
    this.getApiKey();
    const { profile_id, comment_id } = args;
    if (!profile_id) throw new Error("profile_id is required");
    if (!comment_id) throw new Error("comment_id is required");

    const response = await this.apiRequest<any>(
      "DELETE",
      `/profiles/${profile_id}/comments/${encodeURIComponent(comment_id)}`
    );
    return JSON.stringify(response, null, 2);
  }

  // ─── Direct Messages ───────────────────────────────────────────────

  private async handleDmChatsList(args: any): Promise<string> {
    this.getApiKey();
    const { profile_id } = args;
    if (!profile_id) throw new Error("profile_id is required");

    const params = new URLSearchParams();
    if (args.page !== undefined) params.append("page", String(args.page));
    if (args.per_page !== undefined) params.append("per_page", String(args.per_page));
    if (args.before) params.append("before", String(args.before));
    if (args.after) params.append("after", String(args.after));
    const qs = params.toString();

    const response = await this.apiRequest<any>(
      "GET",
      `/profiles/${profile_id}/chats${qs ? `?${qs}` : ""}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmChatCreate(args: any): Promise<string> {
    this.getApiKey();
    const { profile_id, participant_external_id, placement_id, participant_username, participant_name } = args;
    if (!profile_id) throw new Error("profile_id is required");
    if (!participant_external_id) throw new Error("participant_external_id is required");

    const body: any = { participant_external_id };
    if (placement_id) body.placement_id = placement_id;
    if (participant_username) body.participant_username = participant_username;
    if (participant_name) body.participant_name = participant_name;

    const response = await this.apiRequest<any>(
      "POST",
      `/profiles/${profile_id}/chats`,
      body
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmChatGet(args: any): Promise<string> {
    this.getApiKey();
    const { chat_id } = args;
    if (!chat_id) throw new Error("chat_id is required");

    const response = await this.apiRequest<any>(
      "GET",
      `/chats/${encodeURIComponent(chat_id)}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmMessagesList(args: any): Promise<string> {
    this.getApiKey();
    const { chat_id } = args;
    if (!chat_id) throw new Error("chat_id is required");

    const params = new URLSearchParams();
    if (args.page !== undefined) params.append("page", String(args.page));
    if (args.per_page !== undefined) params.append("per_page", String(args.per_page));
    if (args.direction) params.append("direction", String(args.direction));
    if (args.status) params.append("status", String(args.status));
    const qs = params.toString();

    const response = await this.apiRequest<any>(
      "GET",
      `/chats/${encodeURIComponent(chat_id)}/messages${qs ? `?${qs}` : ""}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmMessageSend(args: any): Promise<string> {
    this.getApiKey();
    const { chat_id } = args;
    if (!chat_id) throw new Error("chat_id is required");

    const hasBody = typeof args.body === "string" && args.body.length > 0;
    const hasMedia = Array.isArray(args.media) && args.media.length > 0;
    const hasWhatsappPayload =
      !!args.template ||
      !!args.interactive ||
      !!args.location ||
      (Array.isArray(args.contacts) && args.contacts.length > 0);
    if (!hasBody && !hasMedia && !hasWhatsappPayload) {
      throw new Error("body, media, template, interactive, location or contacts is required");
    }
    if (Array.isArray(args.media) && args.media.length > 1) {
      throw new Error("Direct messages support one attachment per send");
    }
    const interactiveError = validateDmInteractive(args);
    if (interactiveError) throw new Error(interactiveError);

    const body: any = {};
    if (args.body !== undefined) body.body = args.body;
    if (hasMedia) body.media = args.media; // URL/base64 only — Worker has no filesystem
    if (args.tag) body.tag = args.tag;
    if (args.reply_to_external_id) body.reply_to_external_id = args.reply_to_external_id;
    if (args.reply_markup) body.reply_markup = args.reply_markup;
    if (Array.isArray(args.quick_replies) && args.quick_replies.length > 0) {
      body.quick_replies = args.quick_replies;
    }
    if (Array.isArray(args.buttons) && args.buttons.length > 0) body.buttons = args.buttons;
    if (args.card) body.card = args.card;
    if (args.template) body.template = args.template;
    if (args.interactive) body.interactive = args.interactive;
    if (args.location) body.location = args.location;
    if (Array.isArray(args.contacts) && args.contacts.length > 0) body.contacts = args.contacts;
    if (args.category) body.category = args.category;
    if (args.link_preview !== undefined) body.link_preview = args.link_preview;
    if (args.voice_note !== undefined) body.voice_note = args.voice_note;
    if (args.filename) body.filename = args.filename;

    const response = await this.apiRequest<any>(
      "POST",
      `/chats/${encodeURIComponent(chat_id)}/messages`,
      body
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmMessageGet(args: any): Promise<string> {
    this.getApiKey();
    const { message_id } = args;
    if (!message_id) throw new Error("message_id is required");

    const response = await this.apiRequest<any>(
      "GET",
      `/messages/${encodeURIComponent(message_id)}`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmMessageEdit(args: any): Promise<string> {
    this.getApiKey();
    const { message_id } = args;
    if (!message_id) throw new Error("message_id is required");
    if (args.body === undefined && args.reply_markup === undefined) {
      throw new Error("body or reply_markup is required");
    }

    const body: any = {};
    if (args.body !== undefined) body.body = args.body;
    if (args.reply_markup !== undefined) body.reply_markup = args.reply_markup;

    const response = await this.apiRequest<any>(
      "PATCH",
      `/messages/${encodeURIComponent(message_id)}`,
      body
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmMessageReact(args: any): Promise<string> {
    this.getApiKey();
    const { message_id } = args;
    if (!message_id) throw new Error("message_id is required");

    const body: any = {};
    if (args.reaction) body.reaction = args.reaction;
    if (args.emoji) body.emoji = args.emoji;

    const response = await this.apiRequest<any>(
      "POST",
      `/messages/${encodeURIComponent(message_id)}/react`,
      body
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmMessageUnreact(args: any): Promise<string> {
    this.getApiKey();
    const { message_id } = args;
    if (!message_id) throw new Error("message_id is required");

    const response = await this.apiRequest<any>(
      "DELETE",
      `/messages/${encodeURIComponent(message_id)}/unreact`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmChatArchive(args: any): Promise<string> {
    this.getApiKey();
    const { chat_id } = args;
    if (!chat_id) throw new Error("chat_id is required");

    const response = await this.apiRequest<any>(
      "POST",
      `/chats/${encodeURIComponent(chat_id)}/archive`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmChatUnarchive(args: any): Promise<string> {
    this.getApiKey();
    const { chat_id } = args;
    if (!chat_id) throw new Error("chat_id is required");

    const response = await this.apiRequest<any>(
      "DELETE",
      `/chats/${encodeURIComponent(chat_id)}/archive`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmChatMarkRead(args: any): Promise<string> {
    this.getApiKey();
    const { chat_id } = args;
    if (!chat_id) throw new Error("chat_id is required");

    const response = await this.apiRequest<any>(
      "POST",
      `/chats/${encodeURIComponent(chat_id)}/mark_read`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmChatThreadControl(
    args: any,
    action: "pass" | "take" | "release" | "request"
  ): Promise<string> {
    this.getApiKey();
    const { chat_id, target_app_id, metadata } = args ?? {};
    if (!chat_id) throw new Error("chat_id is required");
    if (action === "pass" && !target_app_id) throw new Error("target_app_id is required");
    if (target_app_id !== undefined && !/^\d+$/.test(String(target_app_id))) {
      throw new Error("target_app_id must be a numeric Meta app ID");
    }

    const body: Record<string, unknown> = {};
    if (action === "pass") body.target_app_id = String(target_app_id);
    if (metadata !== undefined) body.metadata = metadata;

    const response = await this.apiRequest<any>(
      "POST",
      `/chats/${encodeURIComponent(chat_id)}/${action}_thread_control`,
      body
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmChatThreadOwner(args: any): Promise<string> {
    this.getApiKey();
    const { chat_id } = args ?? {};
    if (!chat_id) throw new Error("chat_id is required");

    const response = await this.apiRequest<any>(
      "GET",
      `/chats/${encodeURIComponent(chat_id)}/thread_owner`
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleDmCommentPrivateReply(args: any): Promise<string> {
    this.getApiKey();
    const { post_id, comment_id, profile_id, text } = args;
    if (!post_id) throw new Error("post_id is required");
    if (!comment_id) throw new Error("comment_id is required");
    if (!profile_id) throw new Error("profile_id is required");
    if (!text) throw new Error("text is required");
    // A private reply carries its text in `text`; the shared validator reads `body`.
    const interactiveError = validateDmInteractive({ ...args, body: text });
    if (interactiveError) throw new Error(interactiveError);

    const body: any = { text };
    if (Array.isArray(args.quick_replies) && args.quick_replies.length > 0) {
      body.quick_replies = args.quick_replies;
    }
    if (Array.isArray(args.buttons) && args.buttons.length > 0) body.buttons = args.buttons;
    if (args.card) body.card = args.card;

    const response = await this.apiRequest<any>(
      "POST",
      `/posts/${post_id}/comments/${encodeURIComponent(comment_id)}/private_reply?profile_id=${profile_id}`,
      body
    );
    return JSON.stringify(response, null, 2);
  }

  // ─── Google Business Profile ───────────────────────────────────────
  //
  // Google's shapes pass through untouched in both directions, so a caller can
  // PATCH back what it GET'd. Every call needs location_id (the placement id
  // from profiles_placements).

  private googleBusinessPath(
    profileId: string,
    action: string,
    query: Record<string, unknown> = {}
  ): string {
    return this.profilePath(profileId, "google_business", action, query);
  }

  /** `/profiles/:id/<network>/<action>?query` for the per-network profile endpoints. */
  private profilePath(
    profileId: string,
    network: string,
    action: string,
    query: Record<string, unknown> = {}
  ): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        params.append(key, String(value));
      }
    }
    const qs = params.toString();
    return `/profiles/${encodeURIComponent(profileId)}/${network}/${action}${qs ? `?${qs}` : ""}`;
  }

  /** Every ads_* tool: one /ads endpoint each, routed by the shared table. */
  private async handleAdsTool(name: string, args: any): Promise<string> {
    this.getApiKey();
    const request = buildAdsRequest(name, args);
    const response = await this.apiRequest<any>(request.method, request.path, request.body, request.headers);
    return JSON.stringify(response, null, 2);
  }

  private requireArgs(args: any, keys: string[]): void {
    for (const key of keys) {
      const value = args?.[key];
      if (value === undefined || value === null || value === "") {
        throw new Error(`${key} is required`);
      }
    }
  }

  private async profileApi(
    args: any,
    method: string,
    network: string,
    action: string,
    required: string[],
    { query = {}, body }: { query?: Record<string, unknown>; body?: any } = {}
  ): Promise<string> {
    this.requireArgs(args, ["profile_id", ...required]);
    const response = await this.apiRequest<any>(
      method,
      this.profilePath(args.profile_id, network, action, query),
      body
    );
    return JSON.stringify(response, null, 2);
  }

  private requireGoogleBusinessArgs(args: any, keys: string[]): void {
    for (const key of keys) {
      const value = args?.[key];
      if (value === undefined || value === null || value === "") {
        throw new Error(`${key} is required`);
      }
    }
  }

  private async googleBusinessGet(args: any, action: string, required: string[], query: Record<string, unknown>): Promise<string> {
    this.requireGoogleBusinessArgs(args, ["profile_id", ...required]);
    const response = await this.apiRequest<any>(
      "GET",
      this.googleBusinessPath(args.profile_id, action, query)
    );
    return JSON.stringify(response, null, 2);
  }

  private async googleBusinessWrite(args: any, method: string, action: string, required: string[]): Promise<string> {
    this.requireGoogleBusinessArgs(args, ["profile_id", ...required]);
    const { profile_id, ...body } = args;
    const response = await this.apiRequest<any>(
      method,
      this.googleBusinessPath(profile_id, action),
      body
    );
    return JSON.stringify(response, null, 2);
  }

  // DELETE args go in the query string: apiRequest only serializes bodies for
  // POST/PUT/PATCH, and DELETE bodies are routinely dropped in transit.
  private async googleBusinessDelete(args: any, action: string, required: string[], query: Record<string, unknown>): Promise<string> {
    this.requireGoogleBusinessArgs(args, ["profile_id", ...required]);
    const response = await this.apiRequest<any>(
      "DELETE",
      this.googleBusinessPath(args.profile_id, action, query)
    );
    return JSON.stringify(response, null, 2);
  }

  /** GET a per-network profile endpoint, passing every argument but profile_id as the query. */
  private async profileRead(args: any, network: string, action: string, required: string[] = []): Promise<string> {
    const { profile_id, ...rest } = args ?? {};
    const query: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rest)) {
      query[key] = Array.isArray(value) ? value.join(",") : value;
    }
    return this.profileApi(args, "GET", network, action, required, { query });
  }

  private async handleInstagramAvailableAudio(args: any): Promise<string> {
    return this.profileApi(args, "GET", "instagram", "available_audio", [], {
      query: { audio_type: args?.audio_type, search_query: args?.search_query },
    });
  }

  private async handleInstagramCollaborationInvitesList(args: any): Promise<string> {
    return this.profileApi(args, "GET", "instagram", "collaboration_invites", [], {
      query: { after: args?.after },
    });
  }

  private async handleInstagramCollaborationInviteRespond(args: any, accept: boolean): Promise<string> {
    const action = accept ? "accept_collaboration_invite" : "decline_collaboration_invite";
    return this.profileApi(args, "POST", "instagram", action, ["media_id"], {
      body: { media_id: args?.media_id },
    });
  }

  // ─── Facebook Page ────────────────────────────────────────────────

  private static readonly FACEBOOK_PAGE_UPDATE_FIELDS = [
    "about", "description", "general_info", "company_overview", "mission", "products",
    "founded", "website", "phone", "emails", "impressum", "price_range",
    "hours", "is_always_open", "temporary_status",
  ];

  private async facebookPageGet(args: any, action: string, required: string[] = []): Promise<string> {
    const { profile_id, ...query } = args ?? {};
    return this.profileApi(args, "GET", "facebook", action, ["page_id", ...required], { query });
  }

  private async facebookPageWrite(args: any, method: string, action: string, required: string[] = []): Promise<string> {
    const { profile_id, ...body } = args ?? {};
    return this.profileApi(args, method, "facebook", action, ["page_id", ...required], { body });
  }

  private async handleFacebookPageUpdate(args: any): Promise<string> {
    if (!PostProxyMCP.FACEBOOK_PAGE_UPDATE_FIELDS.some((field) => args?.[field] !== undefined)) {
      throw new Error(
        `At least one field to update is required: ${PostProxyMCP.FACEBOOK_PAGE_UPDATE_FIELDS.join(", ")}`
      );
    }
    return this.facebookPageWrite(args, "PATCH", "update_page");
  }

  private async handleFacebookReelCollaborators(args: any): Promise<string> {
    return this.profileApi(args, "GET", "facebook", "reel_collaborators", ["post_id"], {
      query: { post_id: args?.post_id },
    });
  }

  // ─── TikTok ───────────────────────────────────────────────────────

  private async handleTiktokTrendingMusic(args: any): Promise<string> {
    return this.profileApi(args, "GET", "tiktok", "trending_music", [], {
      query: { genre: args?.genre, date_range: args?.date_range, country_code: args?.country_code },
    });
  }

  private async handleTiktokCreatorInfo(args: any): Promise<string> {
    return this.profileApi(args, "GET", "tiktok", "creator_info", []);
  }

  // ─── Pinterest boards ──────────────────────────────────────────────

  private async handlePinterestBoardCreate(args: any): Promise<string> {
    if (args?.privacy !== undefined && !["PUBLIC", "PROTECTED"].includes(args.privacy)) {
      throw new Error("privacy must be PUBLIC or PROTECTED");
    }
    const { profile_id, ...body } = args ?? {};
    return this.profileApi(args, "POST", "pinterest", "create_board", ["name"], { body });
  }

  private async handlePinterestBoardDelete(args: any): Promise<string> {
    return this.profileApi(args, "DELETE", "pinterest", "delete_board", ["board_id"], {
      query: { board_id: args?.board_id },
    });
  }

  // ─── YouTube playlists ─────────────────────────────────────────────

  private checkYouTubePrivacy(privacy: unknown): void {
    if (privacy !== undefined && !["public", "unlisted", "private"].includes(privacy as string)) {
      throw new Error("privacy_status must be one of public, unlisted, private");
    }
  }

  private async handleYouTubePlaylistsList(args: any): Promise<string> {
    return this.profileApi(args, "GET", "youtube", "playlists", [], {
      query: { page_token: args?.page_token },
    });
  }

  private async handleYouTubePlaylistCreate(args: any): Promise<string> {
    if (typeof args?.title === "string" && args.title.length > 150) {
      throw new Error("title must be at most 150 characters");
    }
    this.checkYouTubePrivacy(args?.privacy_status);
    const { profile_id, ...body } = args ?? {};
    return this.profileApi(args, "POST", "youtube", "create_playlist", ["title"], { body });
  }

  private async handleYouTubePlaylistUpdate(args: any): Promise<string> {
    this.checkYouTubePrivacy(args?.privacy_status);
    const { profile_id, ...body } = args ?? {};
    return this.profileApi(args, "PATCH", "youtube", "update_playlist", ["playlist_id"], { body });
  }

  private async handleYouTubePlaylistDelete(args: any): Promise<string> {
    return this.profileApi(args, "DELETE", "youtube", "delete_playlist", ["playlist_id"], {
      query: { playlist_id: args?.playlist_id },
    });
  }

  private async handleGoogleBusinessLocationGet(args: any): Promise<string> {
    return this.googleBusinessGet(args, "location", ["location_id"], {
      location_id: args?.location_id,
      read_mask: args?.read_mask,
    });
  }

  private async handleGoogleBusinessLocationUpdate(args: any): Promise<string> {
    return this.googleBusinessWrite(args, "PATCH", "update_location", ["location_id", "fields"]);
  }

  private async handleGoogleBusinessCategoriesList(args: any): Promise<string> {
    return this.googleBusinessGet(args, "available_location_categories", ["location_id", "region_code"], {
      location_id: args?.location_id,
      region_code: args?.region_code,
      language_code: args?.language_code,
      filter: args?.filter,
      view: args?.view,
      page_size: args?.page_size,
      page_token: args?.page_token,
    });
  }

  private async handleGoogleBusinessHoursUpdate(args: any): Promise<string> {
    return this.googleBusinessWrite(args, "PATCH", "update_hours", ["location_id", "fields"]);
  }

  private async handleGoogleBusinessAttributesGet(args: any): Promise<string> {
    return this.googleBusinessGet(args, "attributes", ["location_id"], {
      location_id: args?.location_id,
    });
  }

  private async handleGoogleBusinessAttributesAvailable(args: any): Promise<string> {
    return this.googleBusinessGet(args, "available_attributes", ["location_id"], {
      location_id: args?.location_id,
      category_name: args?.category_name,
      region_code: args?.region_code,
      language_code: args?.language_code,
      show_all: args?.show_all,
      page_size: args?.page_size,
      page_token: args?.page_token,
    });
  }

  private async handleGoogleBusinessAttributesUpdate(args: any): Promise<string> {
    return this.googleBusinessWrite(args, "PATCH", "update_attributes", ["location_id", "attributes"]);
  }

  private async handleGoogleBusinessServiceListGet(args: any): Promise<string> {
    return this.googleBusinessGet(args, "service_list", ["location_id"], {
      location_id: args?.location_id,
    });
  }

  private async handleGoogleBusinessServiceListUpdate(args: any): Promise<string> {
    return this.googleBusinessWrite(args, "PATCH", "update_service_list", ["location_id", "serviceItems"]);
  }

  private async handleGoogleBusinessFoodMenusGet(args: any): Promise<string> {
    return this.googleBusinessGet(args, "food_menus", ["location_id"], {
      location_id: args?.location_id,
      fields: Array.isArray(args?.fields) ? args.fields.join(",") : args?.fields,
    });
  }

  private async handleGoogleBusinessFoodMenusUpdate(args: any): Promise<string> {
    return this.googleBusinessWrite(args, "PATCH", "update_food_menus", ["location_id", "menus"]);
  }

  private async handleGoogleBusinessPlaceActionLinksList(args: any): Promise<string> {
    return this.googleBusinessGet(args, "place_action_links", ["location_id"], {
      location_id: args?.location_id,
      page_size: args?.page_size,
      page_token: args?.page_token,
    });
  }

  private async handleGoogleBusinessPlaceActionTypesAvailable(args: any): Promise<string> {
    return this.googleBusinessGet(args, "available_place_action_types", ["location_id"], {
      location_id: args?.location_id,
      language_code: args?.language_code,
      page_size: args?.page_size,
      page_token: args?.page_token,
    });
  }

  private async handleGoogleBusinessPlaceActionLinkCreate(args: any): Promise<string> {
    return this.googleBusinessWrite(args, "POST", "create_place_action_link", [
      "location_id",
      "uri",
      "place_action_type",
    ]);
  }

  private async handleGoogleBusinessPlaceActionLinkUpdate(args: any): Promise<string> {
    return this.googleBusinessWrite(args, "PATCH", "update_place_action_link", [
      "location_id",
      "name",
      "fields",
    ]);
  }

  private async handleGoogleBusinessPlaceActionLinkDelete(args: any): Promise<string> {
    return this.googleBusinessDelete(args, "delete_place_action_link", ["location_id", "name"], {
      location_id: args?.location_id,
      name: args?.name,
    });
  }

  private async handleGoogleBusinessMediaList(args: any): Promise<string> {
    return this.googleBusinessGet(args, "media", ["location_id"], {
      location_id: args?.location_id,
      page_size: args?.page_size,
      page_token: args?.page_token,
    });
  }

  private async handleGoogleBusinessMediaCreate(args: any): Promise<string> {
    return this.googleBusinessWrite(args, "POST", "create_media", ["location_id", "media_url"]);
  }

  private async handleGoogleBusinessMediaDelete(args: any): Promise<string> {
    return this.googleBusinessDelete(args, "delete_media", ["location_id", "media_name"], {
      location_id: args?.location_id,
      media_name: args?.media_name,
    });
  }

  private async handleGoogleBusinessSearchKeywords(args: any): Promise<string> {
    for (const key of ["from_month", "to_month"]) {
      const value = args?.[key];
      if (value !== undefined && value !== "" && !/^\d{4}-\d{2}$/.test(String(value))) {
        throw new Error(`${key} must be YYYY-MM`);
      }
    }
    return this.googleBusinessGet(args, "search_keywords", ["location_id"], {
      location_id: args?.location_id,
      from_month: args?.from_month,
      to_month: args?.to_month,
    });
  }

  // ─── WhatsApp ──────────────────────────────────────────────────────
  //
  // The WABA is the profile, each phone number a placement: phone-scoped calls
  // take phone_number_id (the placement id from profiles_placements),
  // templates and the Conversions dataset only profile_id.

  private whatsappPath(profileId: string, action: string, query: Record<string, unknown> = {}): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        params.append(key, Array.isArray(value) ? value.join(",") : String(value));
      }
    }
    const qs = params.toString();
    return `/profiles/${encodeURIComponent(profileId)}/whatsapp/${action}${qs ? `?${qs}` : ""}`;
  }

  private whatsappTemplatesPath(profileId: string, templateId?: string, query: Record<string, unknown> = {}): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        params.append(key, String(value));
      }
    }
    const qs = params.toString();
    const base = `/profiles/${encodeURIComponent(profileId)}/templates`;
    return `${base}${templateId ? `/${encodeURIComponent(templateId)}` : ""}${qs ? `?${qs}` : ""}`;
  }

  private requireWhatsappArgs(args: any, keys: string[]): void {
    for (const key of keys) {
      const value = args?.[key];
      if (value === undefined || value === null || value === "") {
        throw new Error(`${key} is required`);
      }
    }
  }

  private async whatsappGet(args: any, action: string, required: string[] = []): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id", "phone_number_id", ...required]);
    const { profile_id, ...query } = args;
    const response = await this.apiRequest<any>("GET", this.whatsappPath(profile_id, action, query));
    return JSON.stringify(response, null, 2);
  }

  private async whatsappWrite(args: any, method: string, action: string, required: string[] = []): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id", "phone_number_id", ...required]);
    const { profile_id, ...body } = args;
    const response = await this.apiRequest<any>(method, this.whatsappPath(profile_id, action), body);
    return JSON.stringify(response, null, 2);
  }

  // DELETE args go in the query string, same as the Google Business deletes.
  private async whatsappDelete(args: any, action: string, required: string[] = []): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id", "phone_number_id", ...required]);
    const { profile_id, ...query } = args;
    const response = await this.apiRequest<any>("DELETE", this.whatsappPath(profile_id, action, query));
    return JSON.stringify(response, null, 2);
  }

  private async handleWhatsappTemplatesList(args: any): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id"]);
    const response = await this.apiRequest<any>(
      "GET",
      this.whatsappTemplatesPath(args.profile_id, undefined, {
        name: args?.name,
        language: args?.language,
        status: args?.status,
        refresh: args?.refresh,
      })
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleWhatsappTemplateGet(args: any): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id", "template_id"]);
    const response = await this.apiRequest<any>(
      "GET",
      this.whatsappTemplatesPath(args.profile_id, args.template_id, { language: args?.language })
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleWhatsappTemplateCreate(args: any): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id", "name", "category", "language"]);
    const { profile_id, ...body } = args;
    const response = await this.apiRequest<any>("POST", this.whatsappTemplatesPath(profile_id), body);
    return JSON.stringify(response, null, 2);
  }

  private async handleWhatsappTemplateUpdate(args: any): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id", "template_id"]);
    if (args.components === undefined && args.message_send_ttl_seconds === undefined) {
      throw new Error("components or message_send_ttl_seconds is required");
    }
    const { profile_id, template_id, language, ...body } = args;
    const response = await this.apiRequest<any>(
      "PATCH",
      this.whatsappTemplatesPath(profile_id, template_id, { language }),
      body
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleWhatsappTemplateDelete(args: any): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id", "template_id"]);
    const response = await this.apiRequest<any>(
      "DELETE",
      this.whatsappTemplatesPath(args.profile_id, args.template_id, { language: args?.language })
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleWhatsappTemplateLibraryGet(args: any): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id", "name"]);
    const response = await this.apiRequest<any>(
      "GET",
      this.whatsappTemplatesPath(args.profile_id, "library", { name: args.name, language: args?.language })
    );
    return JSON.stringify(response, null, 2);
  }

  private async handleWhatsappNumberInfo(args: any): Promise<string> {
    return this.whatsappGet(args, "number_info");
  }

  private async handleWhatsappNumberRegister(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "register_phone_number");
  }

  private async handleWhatsappNumberRequestVerificationCode(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "request_verification_code");
  }

  private async handleWhatsappNumberVerify(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "verify_phone_number", ["code"]);
  }

  private async handleWhatsappBusinessProfileGet(args: any): Promise<string> {
    return this.whatsappGet(args, "business_profile");
  }

  private async handleWhatsappBusinessProfileUpdate(args: any): Promise<string> {
    return this.whatsappWrite(args, "PATCH", "update_business_profile");
  }

  private async handleWhatsappBusinessProfilePhotoUpdate(args: any): Promise<string> {
    if (!args?.url && !args?.data) throw new Error("url or data is required");
    return this.whatsappWrite(args, "POST", "update_business_profile_photo");
  }

  private async handleWhatsappDisplayNameGet(args: any): Promise<string> {
    return this.whatsappGet(args, "display_name");
  }

  private async handleWhatsappDisplayNameRequestChange(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "request_display_name_change", ["display_name"]);
  }

  private async handleWhatsappUsernameGet(args: any): Promise<string> {
    return this.whatsappGet(args, "username");
  }

  private async handleWhatsappUsernameSet(args: any): Promise<string> {
    return this.whatsappWrite(args, "PUT", "set_username", ["username"]);
  }

  private async handleWhatsappUsernameDelete(args: any): Promise<string> {
    return this.whatsappDelete(args, "delete_username");
  }

  private async handleWhatsappUsernameSuggestions(args: any): Promise<string> {
    return this.whatsappGet(args, "username_suggestions");
  }

  private async handleWhatsappBlockedUsersList(args: any): Promise<string> {
    return this.whatsappGet(args, "blocked_users");
  }

  private async handleWhatsappBlockedUserStatus(args: any): Promise<string> {
    return this.whatsappGet(args, "blocked_user_status", ["user"]);
  }

  private async handleWhatsappUsersBlock(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "block_users", ["users"]);
  }

  private async handleWhatsappUsersUnblock(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "unblock_users", ["users"]);
  }

  private async handleWhatsappGroupsList(args: any): Promise<string> {
    return this.whatsappGet(args, "groups");
  }

  private async handleWhatsappGroupCreate(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "create_group", ["subject"]);
  }

  private async handleWhatsappGroupGet(args: any): Promise<string> {
    return this.whatsappGet(args, "group", ["group_id"]);
  }

  private async handleWhatsappGroupUpdate(args: any): Promise<string> {
    return this.whatsappWrite(args, "PATCH", "update_group", ["group_id"]);
  }

  private async handleWhatsappGroupDelete(args: any): Promise<string> {
    return this.whatsappDelete(args, "delete_group", ["group_id"]);
  }

  private async handleWhatsappGroupParticipantsAdd(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "add_group_participants", ["group_id", "phone_numbers"]);
  }

  private async handleWhatsappGroupParticipantsRemove(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "remove_group_participants", ["group_id", "phone_numbers"]);
  }

  private async handleWhatsappGroupInviteLinkCreate(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "create_group_invite_link", ["group_id"]);
  }

  private async handleWhatsappGroupJoinRequestsList(args: any): Promise<string> {
    return this.whatsappGet(args, "group_join_requests", ["group_id"]);
  }

  private async handleWhatsappGroupJoinRequestsApprove(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "approve_group_join_requests", ["group_id", "phone_numbers"]);
  }

  private async handleWhatsappGroupJoinRequestsReject(args: any): Promise<string> {
    return this.whatsappWrite(args, "POST", "reject_group_join_requests", ["group_id", "phone_numbers"]);
  }

  private async handleWhatsappDatasetGet(args: any): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id"]);
    const response = await this.apiRequest<any>("GET", this.whatsappPath(args.profile_id, "dataset"));
    return JSON.stringify(response, null, 2);
  }

  private async handleWhatsappDatasetCreate(args: any): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id"]);
    const response = await this.apiRequest<any>("POST", this.whatsappPath(args.profile_id, "create_dataset"), {});
    return JSON.stringify(response, null, 2);
  }

  private async handleWhatsappConversionEventSend(args: any): Promise<string> {
    this.getApiKey();
    this.requireWhatsappArgs(args, ["profile_id", "event_name", "event_id"]);
    if (!args.chat_id && !args.phone) throw new Error("chat_id or phone is required");
    const { profile_id, ...body } = args;
    const response = await this.apiRequest<any>("POST", this.whatsappPath(profile_id, "send_conversion_event"), body);
    return JSON.stringify(response, null, 2);
  }

  // ─── MCP JSON-RPC Handler ──────────────────────────────────────────

  private async handleToolCall(name: string, args: any): Promise<string> {
    if (REMOTE_HIDDEN_TOOLS.has(name)) throw new Error(`Unknown tool: ${name}`);
    switch (name) {
      case "auth_status":
        return await this.handleAuthStatus();
      case "summary_get":
        return await this.handleSummaryGet(args);
      case "profiles_list":
        return await this.handleProfilesList(args);
      case "profile_groups_list":
        return await this.handleProfileGroupsList();
      case "profile_groups_initialize_connection":
        return await this.handleProfileGroupsInitializeConnection(args);
      case "upload_create":
        return await this.handleUploadCreate();
      case "profiles_placements":
        return await this.handleProfilesPlacements(args);
      case "profiles_stats":
        return await this.handleProfilesStats(args);
      case "post_publish":
        return await this.handlePostPublish(args);
      case "post_status":
        return await this.handlePostStatus(args);
      case "post_publish_draft":
        return await this.handlePostPublishDraft(args);
      case "post_update":
        return await this.handlePostUpdate(args);
      case "post_delete":
        return await this.handlePostDelete(args);
      case "post_delete_on_platform":
        return await this.handlePostDeleteOnPlatform(args);
      case "post_stats":
        return await this.handlePostStats(args);
      case "history_list":
        return await this.handleHistoryList(args);
      case "queues_list":
        return await this.handleQueuesList(args);
      case "queues_get":
        return await this.handleQueuesGet(args);
      case "queues_create":
        return await this.handleQueuesCreate(args);
      case "queues_update":
        return await this.handleQueuesUpdate(args);
      case "queues_delete":
        return await this.handleQueuesDelete(args);
      case "queues_next_slot":
        return await this.handleQueuesNextSlot(args);
      case "comments_list":
        return await this.handleCommentsList(args);
      case "comments_get":
        return await this.handleCommentsGet(args);
      case "comments_create":
        return await this.handleCommentsCreate(args);
      case "comments_delete":
        return await this.handleCommentsDelete(args);
      case "comments_edit":
        return await this.handleCommentsEdit(args);
      case "comments_hide":
        return await this.handleCommentsHide(args);
      case "comments_unhide":
        return await this.handleCommentsUnhide(args);
      case "comments_like":
        return await this.handleCommentsLike(args);
      case "comments_unlike":
        return await this.handleCommentsUnlike(args);
      case "profile_comments_list":
        return await this.handleProfileCommentsList(args);
      case "profile_comments_get":
        return await this.handleProfileCommentsGet(args);
      case "profile_comments_create":
        return await this.handleProfileCommentsCreate(args);
      case "profile_comments_delete":
        return await this.handleProfileCommentsDelete(args);
      case "dm_chats_list":
        return await this.handleDmChatsList(args);
      case "dm_chat_create":
        return await this.handleDmChatCreate(args);
      case "dm_chat_get":
        return await this.handleDmChatGet(args);
      case "dm_messages_list":
        return await this.handleDmMessagesList(args);
      case "dm_message_send":
        return await this.handleDmMessageSend(args);
      case "dm_message_get":
        return await this.handleDmMessageGet(args);
      case "dm_message_edit":
        return await this.handleDmMessageEdit(args);
      case "dm_message_react":
        return await this.handleDmMessageReact(args);
      case "dm_message_unreact":
        return await this.handleDmMessageUnreact(args);
      case "dm_chat_archive":
        return await this.handleDmChatArchive(args);
      case "dm_chat_unarchive":
        return await this.handleDmChatUnarchive(args);
      case "dm_chat_mark_read":
        return await this.handleDmChatMarkRead(args);
      case "dm_comment_private_reply":
        return await this.handleDmCommentPrivateReply(args);
      case "instagram_available_audio":
        return await this.handleInstagramAvailableAudio(args);
      case "google_business_location_get":
        return await this.handleGoogleBusinessLocationGet(args);
      case "google_business_location_update":
        return await this.handleGoogleBusinessLocationUpdate(args);
      case "google_business_categories_list":
        return await this.handleGoogleBusinessCategoriesList(args);
      case "google_business_hours_update":
        return await this.handleGoogleBusinessHoursUpdate(args);
      case "google_business_attributes_get":
        return await this.handleGoogleBusinessAttributesGet(args);
      case "google_business_attributes_available":
        return await this.handleGoogleBusinessAttributesAvailable(args);
      case "google_business_attributes_update":
        return await this.handleGoogleBusinessAttributesUpdate(args);
      case "google_business_service_list_get":
        return await this.handleGoogleBusinessServiceListGet(args);
      case "google_business_service_list_update":
        return await this.handleGoogleBusinessServiceListUpdate(args);
      case "google_business_food_menus_get":
        return await this.handleGoogleBusinessFoodMenusGet(args);
      case "google_business_food_menus_update":
        return await this.handleGoogleBusinessFoodMenusUpdate(args);
      case "google_business_place_action_links_list":
        return await this.handleGoogleBusinessPlaceActionLinksList(args);
      case "google_business_place_action_types_available":
        return await this.handleGoogleBusinessPlaceActionTypesAvailable(args);
      case "google_business_place_action_link_create":
        return await this.handleGoogleBusinessPlaceActionLinkCreate(args);
      case "google_business_place_action_link_update":
        return await this.handleGoogleBusinessPlaceActionLinkUpdate(args);
      case "google_business_place_action_link_delete":
        return await this.handleGoogleBusinessPlaceActionLinkDelete(args);
      case "google_business_media_list":
        return await this.handleGoogleBusinessMediaList(args);
      case "google_business_media_create":
        return await this.handleGoogleBusinessMediaCreate(args);
      case "google_business_media_delete":
        return await this.handleGoogleBusinessMediaDelete(args);
      case "google_business_search_keywords":
        return await this.handleGoogleBusinessSearchKeywords(args);
      case "dm_chat_thread_control_pass":
        return await this.handleDmChatThreadControl(args, "pass");
      case "dm_chat_thread_control_take":
        return await this.handleDmChatThreadControl(args, "take");
      case "dm_chat_thread_control_release":
        return await this.handleDmChatThreadControl(args, "release");
      case "dm_chat_thread_control_request":
        return await this.handleDmChatThreadControl(args, "request");
      case "dm_chat_thread_owner":
        return await this.handleDmChatThreadOwner(args);
      case "instagram_collaboration_invites_list":
        return await this.handleInstagramCollaborationInvitesList(args);
      case "instagram_collaboration_invite_accept":
        return await this.handleInstagramCollaborationInviteRespond(args, true);
      case "instagram_collaboration_invite_decline":
        return await this.handleInstagramCollaborationInviteRespond(args, false);
      case "facebook_page_get":
        return await this.facebookPageGet(args, "page");
      case "facebook_page_update":
        return await this.handleFacebookPageUpdate(args);
      case "facebook_reel_collaborators":
        return await this.handleFacebookReelCollaborators(args);
      case "instagram_tagged_media_list":
        return await this.profileRead(args, "instagram", "tagged_media");
      case "instagram_audience_demographics":
        return await this.profileRead(args, "instagram", "audience_demographics", ["breakdown"]);
      case "instagram_online_followers":
        return await this.profileRead(args, "instagram", "online_followers");
      case "instagram_account_insights":
        return await this.profileRead(args, "instagram", "account_insights");
      case "facebook_tagged_posts_list":
        return await this.facebookPageGet(args, "tagged_posts");
      case "facebook_audience_demographics":
        return await this.facebookPageGet(args, "audience_demographics", ["breakdown"]);
      case "tiktok_audience_demographics":
        return await this.profileRead(args, "tiktok", "audience_demographics", ["breakdown"]);
      case "tiktok_online_followers":
        return await this.profileRead(args, "tiktok", "online_followers");
      case "linkedin_audience_demographics":
        return await this.profileRead(args, "linkedin", "audience_demographics", ["organization_id", "breakdown"]);
      case "youtube_audience_demographics":
        return await this.profileRead(args, "youtube", "audience_demographics", ["breakdown"]);
      case "google_business_verification_options":
        return await this.googleBusinessWrite(args, "POST", "fetch_verification_options", ["location_id"]);
      case "google_business_verification_request":
        return await this.googleBusinessWrite(args, "POST", "request_verification", ["location_id", "method"]);
      case "google_business_verification_complete":
        return await this.googleBusinessWrite(args, "POST", "complete_verification", ["location_id", "name", "pin"]);
      case "google_business_verifications_list":
        return await this.profileRead(args, "google_business", "verifications", ["location_id"]);
      case "google_business_verification_state":
        return await this.profileRead(args, "google_business", "verification_state", ["location_id"]);
      case "facebook_blocked_users_list":
        return await this.facebookPageGet(args, "blocked_users");
      case "facebook_blocked_user_status":
        return await this.facebookPageGet(args, "blocked_user_status", ["user"]);
      case "facebook_users_block":
        return await this.facebookPageWrite(args, "POST", "block_users", ["users"]);
      case "facebook_users_unblock":
        return await this.facebookPageWrite(args, "POST", "unblock_users", ["users"]);
      case "tiktok_trending_music":
        return await this.handleTiktokTrendingMusic(args);
      case "tiktok_creator_info":
        return await this.handleTiktokCreatorInfo(args);
      case "pinterest_board_create":
        return await this.handlePinterestBoardCreate(args);
      case "pinterest_board_delete":
        return await this.handlePinterestBoardDelete(args);
      case "youtube_playlists_list":
        return await this.handleYouTubePlaylistsList(args);
      case "youtube_playlist_create":
        return await this.handleYouTubePlaylistCreate(args);
      case "youtube_playlist_update":
        return await this.handleYouTubePlaylistUpdate(args);
      case "youtube_playlist_delete":
        return await this.handleYouTubePlaylistDelete(args);
      case "whatsapp_templates_list":
        return await this.handleWhatsappTemplatesList(args);
      case "whatsapp_template_get":
        return await this.handleWhatsappTemplateGet(args);
      case "whatsapp_template_create":
        return await this.handleWhatsappTemplateCreate(args);
      case "whatsapp_template_update":
        return await this.handleWhatsappTemplateUpdate(args);
      case "whatsapp_template_delete":
        return await this.handleWhatsappTemplateDelete(args);
      case "whatsapp_template_library_get":
        return await this.handleWhatsappTemplateLibraryGet(args);
      case "whatsapp_number_info":
        return await this.handleWhatsappNumberInfo(args);
      case "whatsapp_number_register":
        return await this.handleWhatsappNumberRegister(args);
      case "whatsapp_number_request_verification_code":
        return await this.handleWhatsappNumberRequestVerificationCode(args);
      case "whatsapp_number_verify":
        return await this.handleWhatsappNumberVerify(args);
      case "whatsapp_business_profile_get":
        return await this.handleWhatsappBusinessProfileGet(args);
      case "whatsapp_business_profile_update":
        return await this.handleWhatsappBusinessProfileUpdate(args);
      case "whatsapp_business_profile_photo_update":
        return await this.handleWhatsappBusinessProfilePhotoUpdate(args);
      case "whatsapp_display_name_get":
        return await this.handleWhatsappDisplayNameGet(args);
      case "whatsapp_display_name_request_change":
        return await this.handleWhatsappDisplayNameRequestChange(args);
      case "whatsapp_username_get":
        return await this.handleWhatsappUsernameGet(args);
      case "whatsapp_username_set":
        return await this.handleWhatsappUsernameSet(args);
      case "whatsapp_username_delete":
        return await this.handleWhatsappUsernameDelete(args);
      case "whatsapp_username_suggestions":
        return await this.handleWhatsappUsernameSuggestions(args);
      case "whatsapp_blocked_users_list":
        return await this.handleWhatsappBlockedUsersList(args);
      case "whatsapp_blocked_user_status":
        return await this.handleWhatsappBlockedUserStatus(args);
      case "whatsapp_users_block":
        return await this.handleWhatsappUsersBlock(args);
      case "whatsapp_users_unblock":
        return await this.handleWhatsappUsersUnblock(args);
      case "whatsapp_groups_list":
        return await this.handleWhatsappGroupsList(args);
      case "whatsapp_group_create":
        return await this.handleWhatsappGroupCreate(args);
      case "whatsapp_group_get":
        return await this.handleWhatsappGroupGet(args);
      case "whatsapp_group_update":
        return await this.handleWhatsappGroupUpdate(args);
      case "whatsapp_group_delete":
        return await this.handleWhatsappGroupDelete(args);
      case "whatsapp_group_participants_add":
        return await this.handleWhatsappGroupParticipantsAdd(args);
      case "whatsapp_group_participants_remove":
        return await this.handleWhatsappGroupParticipantsRemove(args);
      case "whatsapp_group_invite_link_create":
        return await this.handleWhatsappGroupInviteLinkCreate(args);
      case "whatsapp_group_join_requests_list":
        return await this.handleWhatsappGroupJoinRequestsList(args);
      case "whatsapp_group_join_requests_approve":
        return await this.handleWhatsappGroupJoinRequestsApprove(args);
      case "whatsapp_group_join_requests_reject":
        return await this.handleWhatsappGroupJoinRequestsReject(args);
      case "whatsapp_dataset_get":
        return await this.handleWhatsappDatasetGet(args);
      case "whatsapp_dataset_create":
        return await this.handleWhatsappDatasetCreate(args);
      case "whatsapp_conversion_event_send":
        return await this.handleWhatsappConversionEventSend(args);
      case "ads_account_activity":
      case "ads_account_advertisable_applications":
      case "ads_account_assign_to_group":
      case "ads_alerts":
      case "ads_ad_import":
      case "ads_account_get":
      case "ads_account_health":
      case "ads_account_identities":
      case "ads_accounts_list":
      case "ads_ad_analytics":
      case "ads_ad_archive":
      case "ads_ad_create":
      case "ads_ad_delete":
      case "ads_ad_get":
      case "ads_ad_pause":
      case "ads_ad_preview":
      case "ads_ad_resume":
      case "ads_ad_review":
      case "ads_ad_set_analytics":
      case "ads_ad_set_archive":
      case "ads_ad_set_create":
      case "ads_ad_set_delete":
      case "ads_ad_set_get":
      case "ads_ad_set_pause":
      case "ads_ad_set_resume":
      case "ads_ad_set_update":
      case "ads_ad_sets_list":
      case "ads_ad_update":
      case "ads_ads_list":
      case "ads_campaign_ad_schedule_get":
      case "ads_campaign_ad_schedule_update":
      case "ads_campaign_analytics":
      case "ads_campaign_archive":
      case "ads_campaign_create":
      case "ads_campaign_delete":
      case "ads_campaign_get":
      case "ads_campaign_pause":
      case "ads_campaign_resume":
      case "ads_campaign_targeting_get":
      case "ads_campaign_targeting_update":
      case "ads_campaign_update":
      case "ads_campaigns_list":
      case "ads_campaigns_update_statuses":
      case "ads_dsa_recommendations":
      case "ads_insights":
      case "ads_keyword_delete":
      case "ads_keyword_historical_metrics":
      case "ads_keyword_ideas_generate":
      case "ads_keyword_update":
      case "ads_keywords_create":
      case "ads_keywords_list":
      case "ads_negative_keyword_delete":
      case "ads_negative_keywords_create":
      case "ads_negative_keywords_list":
      case "ads_post_boost":
      case "ads_search_terms_list":
      case "ads_targeting_browse":
      case "ads_targeting_search":
      case "ads_tree":
        return await this.handleAdsTool(name, args);
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  private async handleMcpRequest(body: any): Promise<any> {
    const { jsonrpc, method, params, id } = body;

    if (jsonrpc !== "2.0") {
      return { jsonrpc: "2.0", error: { code: -32600, message: "Invalid Request" }, id };
    }

    switch (method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "postproxy-mcp", version: PACKAGE_VERSION },
          },
          id,
        };

      case "notifications/initialized":
        return null;

      case "ping":
        return { jsonrpc: "2.0", result: {}, id };

      case "tools/list":
        return {
          jsonrpc: "2.0",
          result: { tools: [...REMOTE_TOOL_DEFINITIONS] },
          id,
        };

      case "tools/call": {
        const { name, arguments: args } = params || {};
        try {
          const result = await this.handleToolCall(name, args || {});
          return {
            jsonrpc: "2.0",
            result: { content: [{ type: "text", text: result }] },
            id,
          };
        } catch (e: any) {
          return {
            jsonrpc: "2.0",
            result: { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true },
            id,
          };
        }
      }

      default:
        return {
          jsonrpc: "2.0",
          error: { code: -32601, message: `Method not found: ${method}` },
          id,
        };
    }
  }

  // ─── HTTP Handler ──────────────────────────────────────────────────

  private corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-PostProxy-API-Key",
    "Access-Control-Expose-Headers": "WWW-Authenticate",
  };

  private get appUrl(): string {
    return this.env.POSTPROXY_APP_URL.replace(/\/$/, "");
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Handle CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: this.corsHeaders });
    }

    // ─── OpenAI plugin domain verification ─────────────────────────
    // The submission portal issues a token that must be served verbatim
    // from this path on the MCP host. Set OPENAI_APPS_CHALLENGE via
    // `wrangler secret put` (or [vars]) before running the check.
    if (url.pathname === "/.well-known/openai-apps-challenge") {
      const token = this.env.OPENAI_APPS_CHALLENGE;
      if (!token) {
        return new Response("Not Found", { status: 404, headers: this.corsHeaders });
      }
      return new Response(token, {
        status: 200,
        headers: { ...this.corsHeaders, "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    // ─── OAuth: protected-resource metadata (RFC 9728) ─────────────
    // MCP clients fetch this after a 401 to discover the authorization server.
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      return Response.json(
        {
          resource: url.origin,
          authorization_servers: [this.appUrl],
          scopes_supported: ["read", "write", "openid", "email"],
          bearer_methods_supported: ["header"],
          resource_name: "Postproxy MCP",
          resource_documentation: "https://postproxy.dev/getting-started/authentication/",
        },
        { headers: this.corsHeaders }
      );
    }

    // ─── OAuth: redirect authorize to app ──────────────────────────
    if (url.pathname === "/authorize" || url.pathname === "/oauth/authorize") {
      const target = new URL(`${this.appUrl}/oauth/authorize`);
      target.search = url.search;
      return Response.redirect(target.toString(), 302);
    }

    // ─── OAuth: proxy token requests to app ────────────────────────
    if (url.pathname === "/token" || url.pathname === "/oauth/token") {
      const appResponse = await fetch(`${this.appUrl}/oauth/token`, {
        method: request.method,
        headers: request.headers,
        body: request.body,
      });
      const responseHeaders = new Headers(appResponse.headers);
      Object.entries(this.corsHeaders).forEach(([k, v]) => responseHeaders.set(k, v));
      return new Response(appResponse.body, {
        status: appResponse.status,
        headers: responseHeaders,
      });
    }

    // ─── OAuth: proxy revoke requests to app ───────────────────────
    if (url.pathname === "/revoke" || url.pathname === "/oauth/revoke") {
      const appResponse = await fetch(`${this.appUrl}/oauth/revoke`, {
        method: request.method,
        headers: request.headers,
        body: request.body,
      });
      const responseHeaders = new Headers(appResponse.headers);
      Object.entries(this.corsHeaders).forEach(([k, v]) => responseHeaders.set(k, v));
      return new Response(appResponse.body, {
        status: appResponse.status,
        headers: responseHeaders,
      });
    }

    // ─── Root: public service metadata (no auth) ───────────────────
    if (url.pathname === "/") {
      if (request.method !== "GET") {
        return new Response("Method Not Allowed", { status: 405, headers: this.corsHeaders });
      }
      return Response.json(
        {
          name: "postproxy-mcp",
          version: PACKAGE_VERSION,
          description: "MCP server for Postproxy - Social Media Management",
          transport: "streamable-http",
          endpoints: { mcp: "/mcp (POST) - Streamable HTTP transport" },
          documentation: "https://postproxy.dev/getting-started/authentication/",
          authentication:
            "Handshake (initialize/ping) is public; tools/list and tools/call on /mcp require 'Authorization: Bearer YOUR_API_KEY'",
          tools: REMOTE_TOOL_DEFINITIONS.map((t) => t.name),
        },
        { headers: this.corsHeaders }
      );
    }

    // ─── MCP endpoint (auth required) ──────────────────────────────
    if (url.pathname !== "/mcp") {
      return new Response("Not Found", { status: 404, headers: this.corsHeaders });
    }

    // Extract API key from Authorization header or legacy X-PostProxy-API-Key header
    const authHeader = request.headers.get("Authorization");
    if (authHeader && authHeader.startsWith("Bearer ")) {
      this.apiKey = authHeader.slice("Bearer ".length);
    } else {
      this.apiKey = request.headers.get("X-PostProxy-API-Key") || url.searchParams.get("api_key");
    }

    // Auth model: the protocol handshake (initialize/initialized/ping) is
    // public so MCP clients and auditors can read the server's declared
    // capabilities before authenticating. Everything else — tools/list,
    // tools/call, and any future method — requires an API key. The RFC 9728
    // WWW-Authenticate header points MCP clients (e.g. Claude) at the
    // protected-resource metadata so they can discover the authorization
    // server and run the OAuth/DCR flow.
    const unauthorized = () =>
      new Response(
        JSON.stringify({
          error:
            "Missing API key. Provide via Authorization header: 'Authorization: Bearer YOUR_API_KEY'",
        }),
        {
          status: 401,
          headers: {
            ...this.corsHeaders,
            "Content-Type": "application/json",
            "WWW-Authenticate": `Bearer realm="postproxy-mcp", resource_metadata="${url.origin}/.well-known/oauth-protected-resource"`,
          },
        }
      );

    // Handle POST requests (MCP JSON-RPC)
    if (request.method === "POST") {
      let body: any;
      try {
        body = await request.json();
      } catch (e: any) {
        return Response.json(
          {
            jsonrpc: "2.0",
            error: { code: -32700, message: "Parse error" },
            id: null,
          },
          { status: 400, headers: this.corsHeaders }
        );
      }

      const PUBLIC_METHODS = new Set(["initialize", "notifications/initialized", "ping"]);
      if (!this.apiKey && !PUBLIC_METHODS.has(body?.method)) {
        return unauthorized();
      }

      try {
        const result = await this.handleMcpRequest(body);

        if (result === null) {
          return new Response(null, { status: 204, headers: this.corsHeaders });
        }

        return Response.json(result, { headers: this.corsHeaders });
      } catch (e: any) {
        return Response.json(
          {
            jsonrpc: "2.0",
            error: { code: -32603, message: `Internal error: ${e.message}` },
            id: body?.id ?? null,
          },
          { status: 500, headers: this.corsHeaders }
        );
      }
    }

    if (!this.apiKey) {
      return unauthorized();
    }

    // GET request - return server info
    return Response.json(
      {
        name: "postproxy-mcp",
        version: PACKAGE_VERSION,
        description: "MCP server for Postproxy - Social Media Management",
        tools: REMOTE_TOOL_DEFINITIONS.map((t) => t.name),
      },
      { headers: this.corsHeaders }
    );
  }
}
