/**
 * PostProxy API HTTP client
 */

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { homedir } from "node:os";
import type {
  ProfileGroup,
  Profile,
  CreatePostParams,
  CreatePostResponse,
  UpdatePostParams,
  PostDetails,
  Post,
  Placement,
  StatsResponse,
  ProfileStatsResponse,
  PostQueue,
  CreateQueueParams,
  UpdateQueueParams,
  Comment,
  CommentsListResponse,
  CreateCommentParams,
  CommentActionResponse,
  ProfileComment,
  ProfileCommentsListResponse,
  CreateProfileCommentParams,
  ListProfileCommentsParams,
  Chat,
  DirectMessage,
  ChatsListResponse,
  MessagesListResponse,
  ListChatsParams,
  CreateChatParams,
  ListMessagesParams,
  SendMessageParams,
  PrivateReplyParams,
  EditMessageParams,
  ReactMessageParams,
  UploadResponse,
  SummaryResponse,
  WhatsappTemplate,
  WhatsappTemplatesListResponse,
} from "../types/index.js";
import { createError, ErrorCodes, formatError, type ErrorCode } from "../utils/errors.js";
import { log, logError } from "../utils/logger.js";
import { isFilePath } from "../utils/validation.js";

const PACKAGE_VERSION = "1.22.1";
const USER_AGENT = `postproxy-mcp/${PACKAGE_VERSION} (node ${process.version}; ${process.platform})`;

export class PostProxyClient {
  private apiKey: string;
  private baseUrl: string;

  constructor(apiKey: string, baseUrl: string) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/$/, ""); // Remove trailing slash
  }

  /**
   * Extract array from API response
   * API returns either:
   * - Direct array: [...]
   * - Object with data field: {"data": [...]}
   * - Paginated response: {"total": N, "data": [...]}
   */
  private extractArray<T>(response: any): T[] {
    if (Array.isArray(response)) {
      return response;
    }
    if (response && typeof response === "object" && Array.isArray(response.data)) {
      return response.data;
    }
    // Return empty array if response is not in expected format
    return [];
  }

  /**
   * Expand ~ to home directory in file paths
   */
  private expandPath(filePath: string): string {
    if (filePath.startsWith("~/")) {
      return filePath.replace("~", homedir());
    }
    return filePath;
  }

  /**
   * Get MIME type based on file extension
   */
  private getMimeType(filePath: string): string {
    const ext = filePath.toLowerCase().split(".").pop();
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

  /**
   * Check if any media items are file paths (vs URLs)
   */
  private hasFilePaths(media: string[]): boolean {
    return media.some((item) => isFilePath(item));
  }

  /**
   * Platforms that accept a cover file upload (Instagram Reels, YouTube, Pinterest,
   * Facebook reels and feed videos, LinkedIn videos).
   */
  private readonly COVER_FILE_PLATFORMS = ["instagram", "youtube", "pinterest", "facebook", "linkedin"] as const;

  /**
   * Extract per-platform cover_url values that are local file paths so they can be
   * uploaded as cover_file via multipart. Returns sanitized platforms (with those
   * cover_url entries removed) plus a map of platform → local path.
   */
  private extractCoverFiles(
    platforms: Record<string, any> | undefined
  ): {
    sanitized: Record<string, Record<string, any>> | undefined;
    coverFiles: Record<string, string>;
  } {
    if (!platforms) return { sanitized: undefined, coverFiles: {} };

    const coverFiles: Record<string, string> = {};
    const sanitized: Record<string, Record<string, any>> = {};

    for (const [platform, params] of Object.entries(platforms)) {
      if (
        params &&
        typeof params === "object" &&
        typeof params.cover_url === "string" &&
        isFilePath(params.cover_url) &&
        (this.COVER_FILE_PLATFORMS as readonly string[]).includes(platform)
      ) {
        coverFiles[platform] = params.cover_url;
        const { cover_url, ...rest } = params;
        sanitized[platform] = rest;
      } else {
        sanitized[platform] = params;
      }
    }

    return { sanitized, coverFiles };
  }

  /**
   * Flatten a nested platforms object into bracket-notation FormData entries.
   * {youtube: {title: "x", tags: ["a","b"]}}
   *   → platforms[youtube][title]=x, platforms[youtube][tags][]=a, platforms[youtube][tags][]=b
   * Skips undefined/null values. Arrays use the Rails-style `[]` suffix.
   */
  private appendPlatformsAsBrackets(
    formData: FormData,
    platforms: Record<string, Record<string, any>>
  ): void {
    for (const [platform, params] of Object.entries(platforms)) {
      if (!params || typeof params !== "object") continue;
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue;
        const base = `platforms[${platform}][${key}]`;
        if (Array.isArray(value)) {
          for (const item of value) {
            if (item === undefined || item === null) continue;
            formData.append(`${base}[]`, String(item));
          }
        } else if (typeof value === "object") {
          // Nested object — serialize as JSON under the key (rare case)
          formData.append(base, JSON.stringify(value));
        } else {
          formData.append(base, String(value));
        }
      }
    }
  }

  /**
   * Append a local file to FormData under a given field name.
   */
  private appendFileField(
    formData: FormData,
    fieldName: string,
    filePath: string
  ): void {
    const expandedPath = this.expandPath(filePath);
    let fileContent: Buffer;
    try {
      fileContent = readFileSync(expandedPath);
    } catch (error) {
      throw createError(
        ErrorCodes.VALIDATION_ERROR,
        `Failed to read file: ${filePath} - ${(error as Error).message}`
      );
    }
    const fileName = basename(expandedPath);
    const mimeType = this.getMimeType(expandedPath);
    const blob = new Blob([new Uint8Array(fileContent)], { type: mimeType });
    formData.append(fieldName, blob, fileName);
    if (process.env.POSTPROXY_MCP_DEBUG === "1") {
      log(`Adding file to upload: ${fieldName} → ${fileName} (${mimeType}, ${fileContent.length} bytes)`);
    }
  }

  /**
   * Create post using multipart/form-data (for file uploads)
   * Uses form field names with brackets: post[body], profiles[], media[]
   */
  private async createPostWithFiles(
    params: CreatePostParams,
    extraHeaders: Record<string, string>
  ): Promise<CreatePostResponse> {
    const url = `${this.baseUrl}/posts`;
    const formData = new FormData();

    // Add post body
    formData.append("post[body]", params.content ?? "");

    // Add scheduled_at if provided
    if (params.schedule) {
      formData.append("post[scheduled_at]", params.schedule);
    }

    // Add draft if provided
    if (params.draft !== undefined) {
      formData.append("post[draft]", String(params.draft));
    }

    // Add profiles (platform names)
    for (const profile of params.profiles) {
      formData.append("profiles[]", profile);
    }

    // Add media files and URLs
    if (params.media && params.media.length > 0) {
      for (const mediaItem of params.media) {
        if (isFilePath(mediaItem)) {
          this.appendFileField(formData, "media[]", mediaItem);
        } else {
          // It's a URL - pass it as-is
          formData.append("media[]", mediaItem);
        }
      }
    }

    // Strip local-path cover_url entries out of the platforms JSON — those get
    // uploaded separately as platforms[<platform>][cover_file] file fields.
    const { sanitized: sanitizedPlatforms, coverFiles } = this.extractCoverFiles(params.platforms);
    const hasCoverFiles = Object.keys(coverFiles).length > 0;

    if (sanitizedPlatforms && Object.keys(sanitizedPlatforms).length > 0) {
      if (hasCoverFiles) {
        // Backend can't merge a `platforms` JSON blob with `platforms[<p>][cover_file]`
        // bracket fields — they collide. When uploading a cover file, emit every
        // platform param as bracket notation so it all lives in one parsed tree.
        this.appendPlatformsAsBrackets(formData, sanitizedPlatforms);
      } else {
        formData.append("platforms", JSON.stringify(sanitizedPlatforms));
      }
    }

    for (const [platform, filePath] of Object.entries(coverFiles)) {
      this.appendFileField(formData, `platforms[${platform}][cover_file]`, filePath);
    }

    // Add thread children
    if (params.thread && params.thread.length > 0) {
      formData.append("thread", JSON.stringify(params.thread));
    }

    // Add queue parameters
    if (params.queue_id) {
      formData.append("queue_id", params.queue_id);
      if (params.queue_priority) {
        formData.append("queue_priority", params.queue_priority);
      }
    }

    // Build headers (no Content-Type - fetch will set it with boundary for multipart)
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "User-Agent": USER_AGENT,
      ...extraHeaders,
    };

    if (process.env.POSTPROXY_MCP_DEBUG === "1") {
      log(`Creating post with file upload (multipart/form-data)`);
      log(`Profiles: ${params.profiles.join(", ")}`);
      log(`Media count: ${params.media?.length || 0}`);
    }

    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: formData,
        signal: AbortSignal.timeout(60000), // 60 second timeout for file uploads
      });

      const requestId = response.headers.get("x-request-id");

      if (!response.ok) {
        let errorMessage = `API request failed with status ${response.status}`;
        let errorDetails: any = { status: response.status, requestId };

        try {
          const errorBody = await response.json();
          if (Array.isArray(errorBody.errors)) {
            errorMessage = errorBody.errors.join("; ");
            errorDetails = { ...errorDetails, errors: errorBody.errors };
          } else if (errorBody.message) {
            errorMessage = errorBody.message;
            errorDetails = { ...errorDetails, ...errorBody };
          } else if (errorBody.error) {
            errorMessage = typeof errorBody.error === "string"
              ? errorBody.error
              : errorBody.message || errorMessage;
            errorDetails = { ...errorDetails, ...errorBody };
          }
        } catch {
          errorMessage = response.statusText || errorMessage;
        }

        let errorCode: ErrorCode = ErrorCodes.API_ERROR;
        if (response.status === 401) {
          errorCode = ErrorCodes.AUTH_INVALID;
        } else if (response.status === 404) {
          errorCode = ErrorCodes.TARGET_NOT_FOUND;
        } else if (response.status >= 400 && response.status < 500) {
          errorCode = ErrorCodes.VALIDATION_ERROR;
        }

        logError(createError(errorCode, errorMessage, errorDetails), `API POST /posts (multipart)`);
        throw createError(errorCode, errorMessage, errorDetails);
      }

      const jsonResponse = await response.json();
      if (process.env.POSTPROXY_MCP_DEBUG === "1") {
        log(`Response POST /posts (multipart)`, JSON.stringify(jsonResponse, null, 2));
      }
      return jsonResponse as CreatePostResponse;
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw createError(
          ErrorCodes.API_ERROR,
          "Request timeout - API did not respond within 60 seconds"
        );
      }
      if (error instanceof Error && "code" in error) {
        throw error;
      }
      logError(error as Error, `API POST /posts (multipart)`);
      throw formatError(error as Error, ErrorCodes.API_ERROR, { method: "POST", path: "/posts" });
    }
  }

  /**
   * Make an HTTP request to the PostProxy API
   */
  private async request<T>(
    method: string,
    path: string,
    body?: any,
    extraHeaders?: Record<string, string>
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
    };

    // Merge extra headers if provided
    if (extraHeaders) {
      Object.assign(headers, extraHeaders);
    }

    const options: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(30000), // 30 second timeout
    };

    if (body && (method === "POST" || method === "PUT" || method === "PATCH")) {
      options.body = JSON.stringify(body);
      // Log request payload in debug mode
      if (process.env.POSTPROXY_MCP_DEBUG === "1") {
        log(`Request ${method} ${path}`, JSON.stringify(body, null, 2));
      }
    }

    try {
      const response = await fetch(url, options);
      const requestId = response.headers.get("x-request-id");

      if (!response.ok) {
        let errorMessage = `API request failed with status ${response.status}`;
        let errorDetails: any = { status: response.status, requestId };

        try {
          const errorBody = await response.json();
          
          // Handle different error response formats
          if (Array.isArray(errorBody.errors)) {
            // 422 validation errors: {"errors": ["...", "..."]}
            errorMessage = errorBody.errors.join("; ");
            errorDetails = { ...errorDetails, errors: errorBody.errors };
          } else if (errorBody.message) {
            // 400 errors: {"status":400,"error":"Bad Request","message":"..."}
            errorMessage = errorBody.message;
            errorDetails = { ...errorDetails, ...errorBody };
          } else if (errorBody.error) {
            // Some errors use "error" field
            errorMessage = typeof errorBody.error === "string" 
              ? errorBody.error 
              : errorBody.message || errorMessage;
            errorDetails = { ...errorDetails, ...errorBody };
          } else {
            // Fallback: use any available message field
            errorMessage = errorBody.message || errorBody.error || errorMessage;
            errorDetails = { ...errorDetails, ...errorBody };
          }
        } catch {
          // If response is not JSON, use status text
          errorMessage = response.statusText || errorMessage;
        }

        // Map HTTP status codes to error codes
        let errorCode: ErrorCode = ErrorCodes.API_ERROR;
        if (response.status === 401) {
          errorCode = ErrorCodes.AUTH_INVALID;
        } else if (response.status === 404) {
          errorCode = ErrorCodes.TARGET_NOT_FOUND;
        } else if (response.status >= 400 && response.status < 500) {
          errorCode = ErrorCodes.VALIDATION_ERROR;
        }

        logError(createError(errorCode, errorMessage, errorDetails), `API ${method} ${path}`);
        throw createError(errorCode, errorMessage, errorDetails);
      }

      // Handle empty responses
      const contentType = response.headers.get("content-type");
      if (contentType && contentType.includes("application/json")) {
        const jsonResponse = await response.json();
        // Log response in debug mode
        if (process.env.POSTPROXY_MCP_DEBUG === "1") {
          log(`Response ${method} ${path}`, JSON.stringify(jsonResponse, null, 2));
        }
        return jsonResponse;
      }

      return {} as T;
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw createError(
          ErrorCodes.API_ERROR,
          "Request timeout - API did not respond within 30 seconds"
        );
      }

      if (error instanceof Error && "code" in error && error.code === "AUTH_INVALID") {
        throw error;
      }

      logError(error as Error, `API ${method} ${path}`);
      throw formatError(error as Error, ErrorCodes.API_ERROR, { method, path });
    }
  }

  /**
   * Get all profile groups
   */
  async getProfileGroups(): Promise<ProfileGroup[]> {
    const response = await this.request<any>("GET", "/profile_groups/");
    return this.extractArray<ProfileGroup>(response);
  }

  /**
   * Initialize a connection (OAuth/connect flow) for a profile group
   */
  async initializeProfileGroupConnection(
    profileGroupId: string,
    body: Record<string, unknown>
  ): Promise<any> {
    return this.request<any>(
      "POST",
      `/profile_groups/${encodeURIComponent(profileGroupId)}/initialize_connection`,
      body
    );
  }

  /**
   * Get profiles, optionally filtered by group ID
   */
  async getProfiles(groupId?: string | number): Promise<Profile[]> {
    const path = groupId
      ? `/profiles?profile_group_id=${encodeURIComponent(String(groupId))}`
      : "/profiles";
    const response = await this.request<any>("GET", path);
    return this.extractArray<Profile>(response);
  }

  /**
   * Get a single profile by ID
   */
  async getProfile(profileId: string): Promise<Profile> {
    return this.request<Profile>("GET", `/profiles/${encodeURIComponent(profileId)}`);
  }

  /**
   * Create a new post
   * API expects: { post: { body, scheduled_at, draft }, profiles: [...], media: [...], platforms: {...} }
   * Note: draft parameter must be inside the post object, not at the top level
   * If media contains file paths, uses multipart/form-data for file upload
   */
  async createPost(params: CreatePostParams): Promise<CreatePostResponse> {
    // Check if we need to use multipart/form-data for file uploads
    // (either media file paths or local cover_url paths for supported platforms)
    const mediaHasFiles = !!(params.media && params.media.length > 0 && this.hasFilePaths(params.media));
    const { coverFiles } = this.extractCoverFiles(params.platforms);
    const hasCoverFiles = Object.keys(coverFiles).length > 0;

    if (mediaHasFiles || hasCoverFiles) {
      const extraHeaders: Record<string, string> = {};
      if (params.idempotency_key) {
        extraHeaders["Idempotency-Key"] = params.idempotency_key;
      }
      return this.createPostWithFiles(params, extraHeaders);
    }

    // Transform to API format (JSON request for URLs only)
    const apiPayload: any = {
      post: {
        body: params.content,
      },
      profiles: params.profiles, // Array of platform names (e.g., ["twitter"])
      media: params.media || [], // Always include media field, even if empty
    };

    if (params.schedule) {
      apiPayload.post.scheduled_at = params.schedule;
    }

    // Draft parameter must be inside the post object, not at the top level
    if (params.draft !== undefined) {
      apiPayload.post.draft = params.draft;
    }

    // Thread children (X and Threads only)
    if (params.thread && params.thread.length > 0) {
      apiPayload.thread = params.thread;
    }

    // Platform-specific parameters
    // Only include platforms if it's a non-empty object with at least one platform
    // Supports all platform parameter types: strings, numbers, booleans, arrays (e.g., collaborators)
    // Empty platform objects (e.g., {"linkedin": {}}) are also supported
    if (
      params.platforms &&
      typeof params.platforms === "object" &&
      !Array.isArray(params.platforms) &&
      Object.keys(params.platforms).length > 0
    ) {
      // Validate structure: each key should be a platform name (string), value should be an object
      // Note: We only validate the top-level structure. Detailed validation happens in validation.ts
      // Platform parameter objects can contain: strings, numbers, booleans, arrays (e.g., collaborators), or be empty {}
      const isValidPlatforms = Object.entries(params.platforms).every(
        ([key, value]) =>
          typeof key === "string" &&
          typeof value === "object" &&
          value !== null &&
          !Array.isArray(value)
      );

      if (isValidPlatforms) {
        apiPayload.platforms = params.platforms;
      } else {
        log("WARNING: Invalid platforms structure, skipping platform parameters");
      }
    }

    // Queue parameters (top-level, not inside post object)
    if (params.queue_id) {
      apiPayload.queue_id = params.queue_id;
      if (params.queue_priority) {
        apiPayload.queue_priority = params.queue_priority;
      }
    }

    // Log payload in debug mode to troubleshoot draft issues
    if (process.env.POSTPROXY_MCP_DEBUG === "1") {
      log("Creating post with payload:", JSON.stringify(apiPayload, null, 2));
      log(`Draft parameter: requested=${params.draft}, sending=${apiPayload.draft}`);
      if (params.media && params.media.length > 0) {
        log(`Post includes ${params.media.length} media file(s)`);
      }
      if (params.platforms) {
        log(`Platform parameters received: ${JSON.stringify(params.platforms, null, 2)}`);
        log(`Platform parameter keys: ${Object.keys(params.platforms).join(", ")}`);
        if (apiPayload.platforms) {
          log(`Platform parameters sent to API: ${JSON.stringify(apiPayload.platforms, null, 2)}`);
        } else {
          log("WARNING: Platform parameters were provided but not included in API payload (invalid structure or empty)");
        }
      } else {
        log("No platform parameters provided");
      }
    }

    // Add idempotency key as header if provided
    const extraHeaders: Record<string, string> = {};
    if (params.idempotency_key) {
      extraHeaders["Idempotency-Key"] = params.idempotency_key;
    }

    const response = await this.request<CreatePostResponse>("POST", "/posts", apiPayload, extraHeaders);

    // Log response in debug mode, especially draft status
    if (process.env.POSTPROXY_MCP_DEBUG === "1") {
      log(`Post created: id=${response.id}, status=${response.status}, draft=${response.draft}`);
      if (params.draft === true && response.draft === false) {
        log("WARNING: Draft was requested but API returned draft=false. API may have ignored the draft parameter.");
      }
    }

    return response;
  }

  /**
   * Create a temporary file upload URL. Sandboxed environments (which can't
   * read local files for direct multipart upload) POST their file to the
   * returned upload_url, then pass the returned key in a post's media array.
   */
  async createUpload(): Promise<UploadResponse> {
    return this.request<UploadResponse>("POST", "/uploads");
  }

  /**
   * Get post details by ID
   */
  async getPost(postId: string): Promise<PostDetails> {
    return this.request<PostDetails>("GET", `/posts/${postId}`);
  }

  /**
   * List posts with optional pagination
   */
  async listPosts(limit?: number, page?: number, perPage?: number): Promise<Post[]> {
    const params = new URLSearchParams();
    // Map limit to per_page (API expects per_page, not limit)
    if (limit !== undefined) {
      params.append("per_page", String(limit));
    }
    if (page !== undefined) {
      params.append("page", String(page));
    }
    if (perPage !== undefined) {
      params.append("per_page", String(perPage));
    }
    const queryString = params.toString();
    const path = queryString ? `/posts?${queryString}` : "/posts";
    const response = await this.request<any>("GET", path);
    return this.extractArray<Post>(response);
  }

  /**
   * Update an existing post
   */
  async updatePost(postId: string, params: UpdatePostParams): Promise<PostDetails> {
    const apiPayload: any = {};

    // Build post object (merged fields)
    const postObj: any = {};
    if (params.content !== undefined) {
      postObj.body = params.content;
    }
    if (params.schedule !== undefined) {
      postObj.scheduled_at = params.schedule;
    }
    if (params.draft !== undefined) {
      postObj.draft = params.draft;
    }
    if (Object.keys(postObj).length > 0) {
      apiPayload.post = postObj;
    }

    // Profiles (full replace)
    if (params.profiles !== undefined) {
      apiPayload.profiles = params.profiles;
    }

    // Platform params (merged)
    if (params.platforms && Object.keys(params.platforms).length > 0) {
      apiPayload.platforms = params.platforms;
    }

    // Media (full replace)
    if (params.media !== undefined) {
      apiPayload.media = params.media;
    }

    // Thread (full replace)
    if (params.thread !== undefined) {
      apiPayload.thread = params.thread;
    }

    // Queue
    if (params.queue_id !== undefined) {
      apiPayload.queue_id = params.queue_id;
      if (params.queue_priority) {
        apiPayload.queue_priority = params.queue_priority;
      }
    }

    return this.request<PostDetails>("PATCH", `/posts/${postId}`, apiPayload);
  }

  /**
   * Delete a post by ID
   * @param deleteOnPlatform If true, also deletes from all published platforms before DB removal
   */
  async deletePost(postId: string, deleteOnPlatform?: boolean): Promise<void> {
    const query = deleteOnPlatform ? "?delete_on_platform=true" : "";
    await this.request<void>("DELETE", `/posts/${postId}${query}`);
  }

  /**
   * Delete a published post from social media platforms (DB record stays).
   * Async via background job. Optionally narrow by post_profile_id, profile_id, or network.
   */
  async deletePostOnPlatform(
    postId: string,
    params?: { post_profile_id?: string; profile_id?: string; network?: string }
  ): Promise<any> {
    const body: Record<string, string> = {};
    if (params?.post_profile_id) body.post_profile_id = params.post_profile_id;
    if (params?.profile_id) body.profile_id = params.profile_id;
    if (params?.network) body.network = params.network;
    return this.request<any>("POST", `/posts/${postId}/delete_on_platform`, body);
  }

  /**
   * Publish a draft post
   * Only posts with status "draft" can be published using this endpoint
   */
  async publishPost(postId: string): Promise<PostDetails> {
    return this.request<PostDetails>("POST", `/posts/${postId}/publish`);
  }

  /**
   * Get placements for a profile (Facebook pages, LinkedIn orgs, Pinterest boards)
   */
  async getPlacements(profileId: string): Promise<Placement[]> {
    const response = await this.request<any>("GET", `/profiles/${profileId}/placements`);
    return this.extractArray<Placement>(response);
  }

  /**
   * Get stats snapshots for one or more posts
   */
  async getPostStats(params: {
    post_ids: string[];
    profiles?: string;
    from?: string;
    to?: string;
  }): Promise<StatsResponse> {
    const queryParams = new URLSearchParams();
    queryParams.append("post_ids", params.post_ids.join(","));
    if (params.profiles) {
      queryParams.append("profiles", params.profiles);
    }
    if (params.from) {
      queryParams.append("from", params.from);
    }
    if (params.to) {
      queryParams.append("to", params.to);
    }
    return this.request<StatsResponse>("GET", `/posts/stats?${queryParams.toString()}`);
  }

  /**
   * Get stats timeseries for a single profile.
   * placement_id is required for facebook, linkedin, and telegram profiles.
   */
  async getProfileStats(params: {
    profile_id: string;
    placement_id?: string;
    from?: string;
    to?: string;
  }): Promise<ProfileStatsResponse> {
    const queryParams = new URLSearchParams();
    if (params.placement_id) {
      queryParams.append("placement_id", params.placement_id);
    }
    if (params.from) {
      queryParams.append("from", params.from);
    }
    if (params.to) {
      queryParams.append("to", params.to);
    }
    const qs = queryParams.toString();
    const path = `/profiles/${params.profile_id}/stats${qs ? `?${qs}` : ""}`;
    return this.request<ProfileStatsResponse>("GET", path);
  }

  /**
   * Activity snapshot across posts, engagement, comments, reviews and DMs.
   * `window` is one of 24h / 7d / 30d; from/to override it with an explicit range.
   */
  async getSummary(params: {
    window?: string;
    from?: string;
    to?: string;
    profile_group_id?: string;
  } = {}): Promise<SummaryResponse> {
    const queryParams = new URLSearchParams();
    if (params.window) {
      queryParams.append("window", params.window);
    }
    if (params.from) {
      queryParams.append("from", params.from);
    }
    if (params.to) {
      queryParams.append("to", params.to);
    }
    if (params.profile_group_id) {
      queryParams.append("profile_group_id", params.profile_group_id);
    }
    const qs = queryParams.toString();
    return this.request<SummaryResponse>("GET", `/summary${qs ? `?${qs}` : ""}`);
  }

  /**
   * List all queues, optionally filtered by profile group
   */
  async listQueues(profileGroupId?: string): Promise<PostQueue[]> {
    const path = profileGroupId
      ? `/post_queues?profile_group_id=${profileGroupId}`
      : "/post_queues";
    const response = await this.request<any>("GET", path);
    return this.extractArray<PostQueue>(response);
  }

  /**
   * Get a single queue by ID
   */
  async getQueue(queueId: string): Promise<PostQueue> {
    return this.request<PostQueue>("GET", `/post_queues/${queueId}`);
  }

  /**
   * Get the next available timeslot for a queue
   */
  async getQueueNextSlot(queueId: string): Promise<{ next_slot: string }> {
    return this.request<{ next_slot: string }>("GET", `/post_queues/${queueId}/next_slot`);
  }

  /**
   * Create a new queue
   */
  async createQueue(params: CreateQueueParams): Promise<PostQueue> {
    const apiPayload: any = {
      profile_group_id: params.profile_group_id,
      post_queue: {
        name: params.name,
      },
    };
    if (params.description !== undefined) {
      apiPayload.post_queue.description = params.description;
    }
    if (params.timezone) {
      apiPayload.post_queue.timezone = params.timezone;
    }
    if (params.jitter !== undefined) {
      apiPayload.post_queue.jitter = params.jitter;
    }
    if (params.timeslots && params.timeslots.length > 0) {
      apiPayload.post_queue.queue_timeslots_attributes = params.timeslots;
    }
    return this.request<PostQueue>("POST", "/post_queues", apiPayload);
  }

  /**
   * Update a queue
   */
  async updateQueue(queueId: string, params: UpdateQueueParams): Promise<PostQueue> {
    const apiPayload: any = { post_queue: {} };
    if (params.name !== undefined) {
      apiPayload.post_queue.name = params.name;
    }
    if (params.description !== undefined) {
      apiPayload.post_queue.description = params.description;
    }
    if (params.timezone !== undefined) {
      apiPayload.post_queue.timezone = params.timezone;
    }
    if (params.enabled !== undefined) {
      apiPayload.post_queue.enabled = params.enabled;
    }
    if (params.jitter !== undefined) {
      apiPayload.post_queue.jitter = params.jitter;
    }
    if (params.timeslots && params.timeslots.length > 0) {
      apiPayload.post_queue.queue_timeslots_attributes = params.timeslots;
    }
    return this.request<PostQueue>("PATCH", `/post_queues/${queueId}`, apiPayload);
  }

  /**
   * Delete a queue
   */
  async deleteQueue(queueId: string): Promise<void> {
    await this.request<void>("DELETE", `/post_queues/${queueId}`);
  }

  /**
   * List comments for a post
   */
  async listComments(
    postId: string,
    profileId: string,
    page?: number,
    perPage?: number,
    range?: { from?: string; to?: string }
  ): Promise<CommentsListResponse> {
    const params = new URLSearchParams();
    params.append("profile_id", profileId);
    if (page !== undefined) {
      params.append("page", String(page));
    }
    if (perPage !== undefined) {
      params.append("per_page", String(perPage));
    }
    if (range?.from) {
      params.append("from", range.from);
    }
    if (range?.to) {
      params.append("to", range.to);
    }
    return this.request<CommentsListResponse>(
      "GET",
      `/posts/${postId}/comments?${params.toString()}`
    );
  }

  /**
   * Get a single comment
   */
  async getComment(postId: string, commentId: string, profileId: string): Promise<Comment> {
    return this.request<Comment>(
      "GET",
      `/posts/${postId}/comments/${commentId}?profile_id=${profileId}`
    );
  }

  /**
   * Create a comment or reply on a post
   */
  async createComment(
    postId: string,
    profileId: string,
    params: CreateCommentParams
  ): Promise<Comment> {
    return this.request<Comment>(
      "POST",
      `/posts/${postId}/comments?profile_id=${profileId}`,
      params
    );
  }

  /**
   * Delete a comment
   */
  async deleteComment(
    postId: string,
    commentId: string,
    profileId: string
  ): Promise<CommentActionResponse> {
    return this.request<CommentActionResponse>(
      "DELETE",
      `/posts/${postId}/comments/${commentId}?profile_id=${profileId}`
    );
  }

  /**
   * Edit a comment
   */
  async editComment(
    postId: string,
    commentId: string,
    profileId: string,
    body: string
  ): Promise<CommentActionResponse> {
    return this.request<CommentActionResponse>(
      "PATCH",
      `/posts/${postId}/comments/${commentId}?profile_id=${profileId}`,
      { body }
    );
  }

  /**
   * Hide a comment
   */
  async hideComment(
    postId: string,
    commentId: string,
    profileId: string
  ): Promise<CommentActionResponse> {
    return this.request<CommentActionResponse>(
      "POST",
      `/posts/${postId}/comments/${commentId}/hide?profile_id=${profileId}`
    );
  }

  /**
   * Unhide a comment
   */
  async unhideComment(
    postId: string,
    commentId: string,
    profileId: string
  ): Promise<CommentActionResponse> {
    return this.request<CommentActionResponse>(
      "POST",
      `/posts/${postId}/comments/${commentId}/unhide?profile_id=${profileId}`
    );
  }

  /**
   * Like a comment
   */
  async likeComment(
    postId: string,
    commentId: string,
    profileId: string
  ): Promise<CommentActionResponse> {
    return this.request<CommentActionResponse>(
      "POST",
      `/posts/${postId}/comments/${commentId}/like?profile_id=${profileId}`
    );
  }

  /**
   * Unlike a comment
   */
  async unlikeComment(
    postId: string,
    commentId: string,
    profileId: string
  ): Promise<CommentActionResponse> {
    return this.request<CommentActionResponse>(
      "POST",
      `/posts/${postId}/comments/${commentId}/unlike?profile_id=${profileId}`
    );
  }

  /**
   * List profile-scoped comments (Google Business reviews + your replies)
   */
  async listProfileComments(
    profileId: string,
    params?: ListProfileCommentsParams
  ): Promise<ProfileCommentsListResponse> {
    const qs = new URLSearchParams();
    if (params?.placement_id) qs.append("placement_id", params.placement_id);
    if (params?.page !== undefined) qs.append("page", String(params.page));
    if (params?.per_page !== undefined) qs.append("per_page", String(params.per_page));
    const query = qs.toString();
    return this.request<ProfileCommentsListResponse>(
      "GET",
      `/profiles/${profileId}/comments${query ? `?${query}` : ""}`
    );
  }

  /**
   * Get a single profile comment by postproxy ID or platform external_id
   */
  async getProfileComment(profileId: string, commentId: string): Promise<ProfileComment> {
    return this.request<ProfileComment>(
      "GET",
      `/profiles/${profileId}/comments/${encodeURIComponent(commentId)}`
    );
  }

  /**
   * Reply to an existing profile comment (GBP review)
   */
  async createProfileComment(
    profileId: string,
    params: CreateProfileCommentParams
  ): Promise<ProfileComment> {
    return this.request<ProfileComment>(
      "POST",
      `/profiles/${profileId}/comments`,
      params
    );
  }

  /**
   * Delete your reply to a profile comment. The original review remains.
   */
  async deleteProfileComment(
    profileId: string,
    commentId: string
  ): Promise<CommentActionResponse> {
    return this.request<CommentActionResponse>(
      "DELETE",
      `/profiles/${profileId}/comments/${encodeURIComponent(commentId)}`
    );
  }

  // ─── Direct Messages: chats ────────────────────────────────────────

  /**
   * List chats for a DM-capable profile (ordered by last_message_at desc)
   */
  async listChats(profileId: string, params?: ListChatsParams): Promise<ChatsListResponse> {
    const qs = new URLSearchParams();
    if (params?.page !== undefined) qs.append("page", String(params.page));
    if (params?.per_page !== undefined) qs.append("per_page", String(params.per_page));
    if (params?.before) qs.append("before", params.before);
    if (params?.after) qs.append("after", params.after);
    const query = qs.toString();
    return this.request<ChatsListResponse>(
      "GET",
      `/profiles/${profileId}/chats${query ? `?${query}` : ""}`
    );
  }

  /**
   * Find or create a chat by participant (idempotent)
   */
  async createChat(profileId: string, params: CreateChatParams): Promise<Chat> {
    return this.request<Chat>("POST", `/profiles/${profileId}/chats`, params);
  }

  /**
   * Get a single chat by postproxy ID or external_conversation_id
   */
  async getChat(chatId: string): Promise<Chat> {
    return this.request<Chat>("GET", `/chats/${encodeURIComponent(chatId)}`);
  }

  /**
   * Archive a chat (Bluesky only)
   */
  async archiveChat(chatId: string): Promise<Chat> {
    return this.request<Chat>("POST", `/chats/${encodeURIComponent(chatId)}/archive`);
  }

  /**
   * Unarchive a chat (Bluesky only)
   */
  async unarchiveChat(chatId: string): Promise<Chat> {
    return this.request<Chat>("DELETE", `/chats/${encodeURIComponent(chatId)}/archive`);
  }

  /**
   * Mark a chat as read. On WhatsApp this sends the read receipt for the newest
   * inbound message; other networks only stamp metadata.read_at.
   */
  async markReadChat(chatId: string): Promise<Chat> {
    return this.request<Chat>("POST", `/chats/${encodeURIComponent(chatId)}/mark_read`);
  }

  /**
   * Meta handover protocol (Facebook & Instagram): move control of a
   * conversation between apps. action is pass | take | release | request.
   */
  async chatThreadControl(
    chatId: string,
    action: "pass" | "take" | "release" | "request",
    body: { target_app_id?: string; metadata?: string }
  ): Promise<Chat> {
    return this.request<Chat>(
      "POST",
      `/chats/${encodeURIComponent(chatId)}/${action}_thread_control`,
      body
    );
  }

  /**
   * Ask Meta which app currently controls the conversation (Facebook & Instagram).
   */
  async getChatThreadOwner(chatId: string): Promise<any> {
    return this.request<any>("GET", `/chats/${encodeURIComponent(chatId)}/thread_owner`);
  }

  // ─── Direct Messages: messages ─────────────────────────────────────

  /**
   * List messages in a chat (ordered most-recent first)
   */
  async listMessages(
    chatId: string,
    params?: ListMessagesParams
  ): Promise<MessagesListResponse> {
    const qs = new URLSearchParams();
    if (params?.page !== undefined) qs.append("page", String(params.page));
    if (params?.per_page !== undefined) qs.append("per_page", String(params.per_page));
    if (params?.direction) qs.append("direction", params.direction);
    if (params?.status) qs.append("status", params.status);
    const query = qs.toString();
    return this.request<MessagesListResponse>(
      "GET",
      `/chats/${encodeURIComponent(chatId)}/messages${query ? `?${query}` : ""}`
    );
  }

  /**
   * Send an outbound message. When media contains a local file path the send
   * goes out as multipart; otherwise (text, or media URLs) it's a JSON request.
   */
  async sendMessage(chatId: string, params: SendMessageParams): Promise<DirectMessage> {
    const mediaHasFiles =
      !!(params.media && params.media.length > 0 && this.hasFilePaths(params.media));
    if (mediaHasFiles) {
      return this.sendMessageWithFiles(chatId, params);
    }
    const payload: any = {};
    if (params.body !== undefined) payload.body = params.body;
    if (params.media && params.media.length > 0) payload.media = params.media;
    if (params.tag) payload.tag = params.tag;
    if (params.reply_to_external_id) payload.reply_to_external_id = params.reply_to_external_id;
    if (params.reply_markup) payload.reply_markup = params.reply_markup;
    if (params.quick_replies && params.quick_replies.length > 0) {
      payload.quick_replies = params.quick_replies;
    }
    if (params.buttons && params.buttons.length > 0) payload.buttons = params.buttons;
    if (params.card) payload.card = params.card;
    if (params.template) payload.template = params.template;
    if (params.interactive) payload.interactive = params.interactive;
    if (params.location) payload.location = params.location;
    if (params.contacts && params.contacts.length > 0) payload.contacts = params.contacts;
    if (params.category) payload.category = params.category;
    if (params.link_preview !== undefined) payload.link_preview = params.link_preview;
    if (params.voice_note !== undefined) payload.voice_note = params.voice_note;
    if (params.filename) payload.filename = params.filename;
    return this.request<DirectMessage>(
      "POST",
      `/chats/${encodeURIComponent(chatId)}/messages`,
      payload
    );
  }

  /**
   * Send a message with a local-file attachment via multipart/form-data.
   */
  private async sendMessageWithFiles(
    chatId: string,
    params: SendMessageParams
  ): Promise<DirectMessage> {
    const url = `${this.baseUrl}/chats/${encodeURIComponent(chatId)}/messages`;
    const formData = new FormData();

    if (params.body !== undefined) formData.append("body", params.body);
    if (params.media && params.media.length > 0) {
      for (const mediaItem of params.media) {
        if (isFilePath(mediaItem)) {
          this.appendFileField(formData, "media[]", mediaItem);
        } else {
          formData.append("media[]", mediaItem);
        }
      }
    }
    if (params.tag) formData.append("tag", params.tag);
    if (params.reply_to_external_id) {
      formData.append("reply_to_external_id", params.reply_to_external_id);
    }
    if (params.reply_markup) {
      formData.append("reply_markup", JSON.stringify(params.reply_markup));
    }
    if (params.link_preview !== undefined) formData.append("link_preview", String(params.link_preview));
    if (params.voice_note !== undefined) formData.append("voice_note", String(params.voice_note));
    if (params.filename) formData.append("filename", params.filename);
    // Bracketed fields, not JSON — the messages endpoint requires an actual
    // array of objects, and appends per entry in key order so Rack starts a
    // new hash on each repeat. buttons/card never reach here: they can't be
    // combined with media (validateDmInteractive rejects that upfront).
    for (const quickReply of params.quick_replies ?? []) {
      formData.append("quick_replies[][content_type]", "text");
      formData.append("quick_replies[][title]", quickReply.title);
      formData.append("quick_replies[][payload]", quickReply.payload);
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "User-Agent": USER_AGENT,
    };

    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: formData,
        signal: AbortSignal.timeout(60000), // 60 second timeout for file uploads
      });

      const requestId = response.headers.get("x-request-id");

      if (!response.ok) {
        let errorMessage = `API request failed with status ${response.status}`;
        let errorDetails: any = { status: response.status, requestId };

        try {
          const errorBody = await response.json();
          if (Array.isArray(errorBody.errors)) {
            errorMessage = errorBody.errors.join("; ");
            errorDetails = { ...errorDetails, errors: errorBody.errors };
          } else if (errorBody.message) {
            errorMessage = errorBody.message;
            errorDetails = { ...errorDetails, ...errorBody };
          } else if (errorBody.error) {
            errorMessage = typeof errorBody.error === "string"
              ? errorBody.error
              : errorBody.message || errorMessage;
            errorDetails = { ...errorDetails, ...errorBody };
          }
        } catch {
          errorMessage = response.statusText || errorMessage;
        }

        let errorCode: ErrorCode = ErrorCodes.API_ERROR;
        if (response.status === 401) {
          errorCode = ErrorCodes.AUTH_INVALID;
        } else if (response.status === 404) {
          errorCode = ErrorCodes.TARGET_NOT_FOUND;
        } else if (response.status >= 400 && response.status < 500) {
          errorCode = ErrorCodes.VALIDATION_ERROR;
        }

        logError(
          createError(errorCode, errorMessage, errorDetails),
          `API POST /chats/:id/messages (multipart)`
        );
        throw createError(errorCode, errorMessage, errorDetails);
      }

      const jsonResponse = await response.json();
      return jsonResponse as DirectMessage;
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw createError(
          ErrorCodes.API_ERROR,
          "Request timeout - API did not respond within 60 seconds"
        );
      }
      if (error instanceof Error && "code" in error) {
        throw error;
      }
      logError(error as Error, `API POST /chats/:id/messages (multipart)`);
      throw formatError(error as Error, ErrorCodes.API_ERROR, {
        method: "POST",
        path: `/chats/${chatId}/messages`,
      });
    }
  }

  /**
   * Get a single message by postproxy ID or platform external_id
   */
  async getMessage(messageId: string): Promise<DirectMessage> {
    return this.request<DirectMessage>("GET", `/messages/${encodeURIComponent(messageId)}`);
  }

  /**
   * Edit an outbound message (Telegram only)
   */
  async editMessage(messageId: string, params: EditMessageParams): Promise<DirectMessage> {
    return this.request<DirectMessage>(
      "PATCH",
      `/messages/${encodeURIComponent(messageId)}`,
      params
    );
  }

  /**
   * React to a message (Facebook & Instagram only)
   */
  async reactMessage(messageId: string, params: ReactMessageParams): Promise<DirectMessage> {
    return this.request<DirectMessage>(
      "POST",
      `/messages/${encodeURIComponent(messageId)}/react`,
      params
    );
  }

  /**
   * Remove this account's reaction from a message
   */
  async unreactMessage(messageId: string): Promise<DirectMessage> {
    return this.request<DirectMessage>(
      "DELETE",
      `/messages/${encodeURIComponent(messageId)}/unreact`
    );
  }

  /**
   * Send a DM in reply to a comment (Instagram & Facebook only)
   */
  async privateReplyToComment(
    postId: string,
    commentId: string,
    profileId: string,
    params: PrivateReplyParams
  ): Promise<DirectMessage> {
    return this.request<DirectMessage>(
      "POST",
      `/posts/${postId}/comments/${encodeURIComponent(commentId)}/private_reply?profile_id=${profileId}`,
      params
    );
  }

  // ---------------------------------------------------------------------------
  // Google Business Profile management
  //
  // These proxy Google's own resource shapes through unchanged, so the responses
  // stay `any` on purpose: a caller has to be able to PATCH back exactly what it
  // GET'd, and the nested shapes vary by location eligibility.
  // ---------------------------------------------------------------------------

  private googleBusinessPath(
    profileId: string,
    action: string,
    query: Record<string, string | undefined> = {}
  ): string {
    return this.profilePath(profileId, "google_business", action, query);
  }

  /** `/profiles/:id/<network>/<action>?query` for the per-network profile endpoints. */
  private profilePath(
    profileId: string,
    network: string,
    action: string,
    query: Record<string, string | undefined> = {}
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

  async getGoogleBusinessLocation(
    profileId: string,
    locationId: string,
    readMask?: string
  ): Promise<any> {
    return this.request<any>(
      "GET",
      this.googleBusinessPath(profileId, "location", {
        location_id: locationId,
        read_mask: readMask,
      })
    );
  }

  async updateGoogleBusinessLocation(profileId: string, body: any): Promise<any> {
    return this.request<any>("PATCH", this.googleBusinessPath(profileId, "update_location"), body);
  }

  async listGoogleBusinessCategories(
    profileId: string,
    query: Record<string, string | undefined>
  ): Promise<any> {
    return this.request<any>(
      "GET",
      this.googleBusinessPath(profileId, "available_location_categories", query)
    );
  }

  async updateGoogleBusinessHours(profileId: string, body: any): Promise<any> {
    return this.request<any>("PATCH", this.googleBusinessPath(profileId, "update_hours"), body);
  }

  async getGoogleBusinessAttributes(profileId: string, locationId: string): Promise<any> {
    return this.request<any>(
      "GET",
      this.googleBusinessPath(profileId, "attributes", { location_id: locationId })
    );
  }

  async listGoogleBusinessAvailableAttributes(
    profileId: string,
    query: Record<string, string | undefined>
  ): Promise<any> {
    return this.request<any>(
      "GET",
      this.googleBusinessPath(profileId, "available_attributes", query)
    );
  }

  async updateGoogleBusinessAttributes(profileId: string, body: any): Promise<any> {
    return this.request<any>(
      "PATCH",
      this.googleBusinessPath(profileId, "update_attributes"),
      body
    );
  }

  async getGoogleBusinessServiceList(profileId: string, locationId: string): Promise<any> {
    return this.request<any>(
      "GET",
      this.googleBusinessPath(profileId, "service_list", { location_id: locationId })
    );
  }

  async updateGoogleBusinessServiceList(profileId: string, body: any): Promise<any> {
    return this.request<any>(
      "PATCH",
      this.googleBusinessPath(profileId, "update_service_list"),
      body
    );
  }

  async getGoogleBusinessFoodMenus(
    profileId: string,
    locationId: string,
    fields?: string
  ): Promise<any> {
    return this.request<any>(
      "GET",
      this.googleBusinessPath(profileId, "food_menus", { location_id: locationId, fields })
    );
  }

  async updateGoogleBusinessFoodMenus(profileId: string, body: any): Promise<any> {
    return this.request<any>(
      "PATCH",
      this.googleBusinessPath(profileId, "update_food_menus"),
      body
    );
  }

  async listGoogleBusinessPlaceActionLinks(
    profileId: string,
    query: Record<string, string | undefined>
  ): Promise<any> {
    return this.request<any>(
      "GET",
      this.googleBusinessPath(profileId, "place_action_links", query)
    );
  }

  async listInstagramAvailableAudio(
    profileId: string,
    query: Record<string, string | undefined>
  ): Promise<any> {
    return this.request<any>("GET", this.profilePath(profileId, "instagram", "available_audio", query));
  }

  async listInstagramCollaborationInvites(profileId: string, after?: string): Promise<any> {
    return this.request<any>(
      "GET",
      this.profilePath(profileId, "instagram", "collaboration_invites", { after })
    );
  }

  async respondInstagramCollaborationInvite(
    profileId: string,
    mediaId: string,
    accept: boolean
  ): Promise<any> {
    return this.request<any>(
      "POST",
      this.profilePath(
        profileId,
        "instagram",
        accept ? "accept_collaboration_invite" : "decline_collaboration_invite"
      ),
      { media_id: mediaId }
    );
  }

  // ─── Facebook Page ────────────────────────────────────────────────

  async facebookGet(profileId: string, action: string, query: Record<string, unknown>): Promise<any> {
    const stringQuery: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) stringQuery[key] = String(value);
    }
    return this.request<any>("GET", this.profilePath(profileId, "facebook", action, stringQuery));
  }

  async facebookWrite(profileId: string, method: string, action: string, body: any): Promise<any> {
    return this.request<any>(method, this.profilePath(profileId, "facebook", action), body);
  }

  // ─── Generic per-network profile endpoints ────────────────────────

  /** GET `/profiles/:id/<network>/<action>`. Arrays are sent comma-separated. */
  async profileNetworkGet(
    profileId: string,
    network: string,
    action: string,
    query: Record<string, unknown> = {}
  ): Promise<any> {
    const stringQuery: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      stringQuery[key] = Array.isArray(value) ? value.join(",") : String(value);
    }
    return this.request<any>("GET", this.profilePath(profileId, network, action, stringQuery));
  }

  /** POST/PATCH `/profiles/:id/<network>/<action>` with a JSON body. */
  async profileNetworkWrite(
    profileId: string,
    method: string,
    network: string,
    action: string,
    body: any
  ): Promise<any> {
    return this.request<any>(method, this.profilePath(profileId, network, action), body);
  }

  // ─── Ads ──────────────────────────────────────────────────────────

  /** Send a request built by buildAdsRequest (src/tools/ads-definitions.ts). */
  async adsRequest(
    method: string,
    path: string,
    body?: Record<string, unknown>,
    headers?: Record<string, string>
  ): Promise<any> {
    return this.request<any>(method, path, body, headers);
  }

  // ─── TikTok ───────────────────────────────────────────────────────

  async listTiktokTrendingMusic(
    profileId: string,
    query: Record<string, string | undefined>
  ): Promise<any> {
    return this.request<any>("GET", this.profilePath(profileId, "tiktok", "trending_music", query));
  }

  async getTiktokCreatorInfo(profileId: string): Promise<any> {
    return this.request<any>("GET", this.profilePath(profileId, "tiktok", "creator_info"));
  }

  async getGoogleBusinessSearchKeywords(
    profileId: string,
    query: Record<string, string | undefined>
  ): Promise<any> {
    return this.request<any>("GET", this.googleBusinessPath(profileId, "search_keywords", query));
  }

  // ─── Pinterest boards ─────────────────────────────────────────────

  async createPinterestBoard(
    profileId: string,
    body: { name: string; description?: string; privacy?: string }
  ): Promise<any> {
    return this.request<any>("POST", this.profilePath(profileId, "pinterest", "create_board"), body);
  }

  async deletePinterestBoard(profileId: string, boardId: string): Promise<any> {
    return this.request<any>(
      "DELETE",
      this.profilePath(profileId, "pinterest", "delete_board", { board_id: boardId })
    );
  }

  // ─── YouTube playlists ────────────────────────────────────────────

  async listYouTubePlaylists(profileId: string, pageToken?: string): Promise<any> {
    return this.request<any>(
      "GET",
      this.profilePath(profileId, "youtube", "playlists", { page_token: pageToken })
    );
  }

  async createYouTubePlaylist(
    profileId: string,
    body: { title: string; description?: string; privacy_status?: string }
  ): Promise<any> {
    return this.request<any>("POST", this.profilePath(profileId, "youtube", "create_playlist"), body);
  }

  async updateYouTubePlaylist(
    profileId: string,
    body: { playlist_id: string; title?: string; description?: string; privacy_status?: string }
  ): Promise<any> {
    return this.request<any>("PATCH", this.profilePath(profileId, "youtube", "update_playlist"), body);
  }

  async deleteYouTubePlaylist(profileId: string, playlistId: string): Promise<any> {
    return this.request<any>(
      "DELETE",
      this.profilePath(profileId, "youtube", "delete_playlist", { playlist_id: playlistId })
    );
  }

  async listGoogleBusinessAvailablePlaceActionTypes(
    profileId: string,
    query: Record<string, string | undefined>
  ): Promise<any> {
    return this.request<any>(
      "GET",
      this.googleBusinessPath(profileId, "available_place_action_types", query)
    );
  }

  async createGoogleBusinessPlaceActionLink(profileId: string, body: any): Promise<any> {
    return this.request<any>(
      "POST",
      this.googleBusinessPath(profileId, "create_place_action_link"),
      body
    );
  }

  async updateGoogleBusinessPlaceActionLink(profileId: string, body: any): Promise<any> {
    return this.request<any>(
      "PATCH",
      this.googleBusinessPath(profileId, "update_place_action_link"),
      body
    );
  }

  // The DELETE endpoints take their arguments in the query string rather than a
  // body: `request` only serializes bodies for POST/PUT/PATCH, and DELETE bodies
  // are routinely dropped in transit. Rails reads query and body the same way.
  async deleteGoogleBusinessPlaceActionLink(
    profileId: string,
    locationId: string,
    name: string
  ): Promise<any> {
    return this.request<any>(
      "DELETE",
      this.googleBusinessPath(profileId, "delete_place_action_link", {
        location_id: locationId,
        name,
      })
    );
  }

  async listGoogleBusinessMedia(
    profileId: string,
    query: Record<string, string | undefined>
  ): Promise<any> {
    return this.request<any>("GET", this.googleBusinessPath(profileId, "media", query));
  }

  async createGoogleBusinessMedia(profileId: string, body: any): Promise<any> {
    return this.request<any>("POST", this.googleBusinessPath(profileId, "create_media"), body);
  }

  async deleteGoogleBusinessMedia(
    profileId: string,
    locationId: string,
    mediaName: string
  ): Promise<any> {
    return this.request<any>(
      "DELETE",
      this.googleBusinessPath(profileId, "delete_media", {
        location_id: locationId,
        media_name: mediaName,
      })
    );
  }

  // ─── WhatsApp ──────────────────────────────────────────────────────

  private whatsappPath(
    profileId: string,
    action: string,
    query: Record<string, unknown> = {}
  ): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        params.append(key, Array.isArray(value) ? value.join(",") : String(value));
      }
    }
    const qs = params.toString();
    return `/profiles/${encodeURIComponent(profileId)}/whatsapp/${action}${qs ? `?${qs}` : ""}`;
  }

  async whatsappGet(profileId: string, action: string, query: Record<string, unknown>): Promise<any> {
    return this.request<any>("GET", this.whatsappPath(profileId, action, query));
  }

  async whatsappWrite(profileId: string, method: string, action: string, body: any): Promise<any> {
    return this.request<any>(method, this.whatsappPath(profileId, action), body);
  }

  // DELETE args go in the query string, same as the Google Business deletes.
  async whatsappDelete(profileId: string, action: string, query: Record<string, unknown>): Promise<any> {
    return this.request<any>("DELETE", this.whatsappPath(profileId, action, query));
  }

  private whatsappTemplatesPath(
    profileId: string,
    templateId?: string,
    query: Record<string, string | undefined> = {}
  ): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        params.append(key, value);
      }
    }
    const qs = params.toString();
    const base = `/profiles/${encodeURIComponent(profileId)}/templates`;
    return `${base}${templateId ? `/${encodeURIComponent(templateId)}` : ""}${qs ? `?${qs}` : ""}`;
  }

  async listWhatsappTemplates(
    profileId: string,
    query: Record<string, string | undefined>
  ): Promise<WhatsappTemplatesListResponse> {
    return this.request<WhatsappTemplatesListResponse>("GET", this.whatsappTemplatesPath(profileId, undefined, query));
  }

  async getWhatsappTemplate(profileId: string, templateId: string, language?: string): Promise<WhatsappTemplate> {
    return this.request<WhatsappTemplate>("GET", this.whatsappTemplatesPath(profileId, templateId, { language }));
  }

  async createWhatsappTemplate(profileId: string, body: any): Promise<WhatsappTemplate> {
    return this.request<WhatsappTemplate>("POST", this.whatsappTemplatesPath(profileId), body);
  }

  async updateWhatsappTemplate(
    profileId: string,
    templateId: string,
    body: any,
    language?: string
  ): Promise<WhatsappTemplate> {
    return this.request<WhatsappTemplate>(
      "PATCH",
      this.whatsappTemplatesPath(profileId, templateId, { language }),
      body
    );
  }

  async deleteWhatsappTemplate(profileId: string, templateId: string, language?: string): Promise<any> {
    return this.request<any>("DELETE", this.whatsappTemplatesPath(profileId, templateId, { language }));
  }

  async getWhatsappTemplateLibrary(profileId: string, name: string, language?: string): Promise<any> {
    return this.request<any>("GET", this.whatsappTemplatesPath(profileId, "library", { name, language }));
  }
}
