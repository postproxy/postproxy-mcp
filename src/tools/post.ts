/**
 * Post tools: post.publish, post.status, post.delete
 */

import type { PostProxyClient } from "../api/client.js";
import type { PlatformErrorDetails } from "../types/index.js";
import { PostPublishSchema } from "../utils/validation.js";
import { generateIdempotencyKey } from "../utils/idempotency.js";
import { createError, ErrorCodes } from "../utils/errors.js";
import { logError } from "../utils/logger.js";
import {
  applyYouTubeDraftPolicy,
  approvalFields,
  notADraftWarning,
  postTargetsYouTube,
  publishRefusal,
  targetsYouTube,
  updateRefusal,
  youTubeUpdateMode,
} from "../utils/youtube-policy.js";

async function checkTargetsYouTube(client: PostProxyClient, profiles: string[]): Promise<boolean> {
  try {
    return await targetsYouTube(profiles, async (id) => (await client.getProfile(id)).platform);
  } catch (error) {
    throw createError(ErrorCodes.API_ERROR, `Failed to look up profiles: ${(error as Error).message}`);
  }
}

export async function handlePostPublish(
  client: PostProxyClient,
  args: {
    content?: string;
    profiles: string[];
    schedule?: string;
    media?: string[];
    idempotency_key?: string;
    require_confirmation?: boolean;
    draft?: boolean;
    platforms?: Record<string, Record<string, any>>;
    thread?: Array<{ body: string; media?: string[] }>;
    queue_id?: string;
    queue_priority?: "high" | "medium" | "low";
  }
) {
  // Validate input
  try {
    PostPublishSchema.parse(args);
  } catch (error: any) {
    throw createError(ErrorCodes.VALIDATION_ERROR, `Invalid input: ${error.message}`);
  }

  // YouTube posts are only ever saved as drafts; the user publishes them in the app
  const isYouTube = await checkTargetsYouTube(client, args.profiles);
  let ignored: string[] = [];
  if (isYouTube) ({ args, ignored } = applyYouTubeDraftPolicy(args));

  // Stories may omit content (validated above)
  const content = args.content ?? "";

  // If require_confirmation, return summary without publishing
  if (args.require_confirmation) {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              summary: {
                profiles: args.profiles,
                content_preview: content.substring(0, 100) + (content.length > 100 ? "..." : ""),
                media_count: args.media?.length || 0,
                schedule_time: args.schedule,
                draft: args.draft || false,
                platforms: args.platforms || {},
                thread: args.thread || [],
                ...(isYouTube ? { requires_user_approval: true, ignored_parameters: ignored } : {}),
              },
            },
            null,
            2
          ),
        },
      ],
    };
  }

  // Note: The API accepts both profile IDs (hashids) and platform names (e.g., "linkedin", "twitter")
  // We pass the profiles array directly without conversion
  // Platform parameter validation is optional - if provided, it should match the platforms being posted to

  // Generate idempotency key if not provided
  const idempotencyKey = args.idempotency_key || generateIdempotencyKey(
    content,
    args.profiles,
    args.schedule,
    args.media
  );

  // Validate draft parameter is correctly passed
  // Ensure draft is explicitly set (true, false, or undefined) and will be handled correctly
  const draftValue = args.draft !== undefined ? args.draft : undefined;

  // Create post
  try {
    const response = await client.createPost({
      content,
      profiles: args.profiles, // API accepts both profile IDs (hashids) and platform names
      schedule: args.schedule,
      media: args.media,
      idempotency_key: idempotencyKey,
      draft: draftValue, // Explicitly pass draft value (true, false, or undefined)
      platforms: args.platforms, // Platform-specific parameters
      thread: args.thread, // Thread children (X and Threads only)
      queue_id: args.queue_id,
      queue_priority: args.queue_priority,
    });

    // Check if draft was requested but API ignored it
    // Use strict boolean comparison to ensure we catch all cases
    const wasDraftRequested = args.draft === true;
    const isDraftInResponse = Boolean(response.draft) === true;
    const wasProcessedImmediately = response.status === "processed" && wasDraftRequested;

    // Draft is ignored if: it was requested AND (it's not in response OR post was processed immediately)
    const draftIgnored = wasDraftRequested && (!isDraftInResponse || wasProcessedImmediately);

    // Build response object
    const responseData: any = {
      post_id: response.id,
      status: response.status,
      draft: response.draft,
      scheduled_at: response.scheduled_at,
      created_at: response.created_at,
    };

    // Always include warning field if draft was ignored
    if (isYouTube) {
      if (draftIgnored) responseData.warning = notADraftWarning(response.id);
      else Object.assign(responseData, approvalFields(response.id, ignored));
    } else if (draftIgnored) {
      responseData.warning = "Warning: Draft was requested but API returned draft: false. The post may have been processed immediately. This can happen if the API does not support drafts with media or other parameters.";
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(responseData, null, 2),
        },
      ],
    };
  } catch (error) {
    logError(error as Error, "post.publish");
    throw createError(
      ErrorCodes.PUBLISH_FAILED,
      `Failed to publish post: ${(error as Error).message}`
    );
  }
}

export async function handlePostStatus(
  client: PostProxyClient,
  args: { post_id: string }
) {
  if (!args.post_id) {
    throw createError(ErrorCodes.VALIDATION_ERROR, "post_id is required");
  }

  try {
    const postDetails = await client.getPost(args.post_id);

    // Parse platforms into per-platform format
    const platforms: Array<{
      platform: string;
      status: "pending" | "processing" | "published" | "failed" | "deleted";
      url?: string;
      post_id?: string;
      error?: string | null;
      error_details?: PlatformErrorDetails | null;
      attempted_at: string | null;
      insights?: any;
    }> = [];

    if (postDetails.platforms) {
      for (const platform of postDetails.platforms) {
        platforms.push({
          platform: platform.platform,
          status: platform.status,
          url: platform.url || platform.permalink || undefined,
          post_id: platform.post_id,
          error: platform.error || null,
          error_details: platform.error_details ?? null,
          attempted_at: platform.attempted_at,
          insights: platform.insights,
        });
      }
    }

    // Determine overall status from post status and platform statuses
    let overallStatus: "pending" | "processing" | "complete" | "failed" | "draft" | "media_processing_failed" = "pending";

    // Handle draft status first
    if (postDetails.status === "media_processing_failed") {
      overallStatus = "media_processing_failed";
    } else if (postDetails.status === "draft" || postDetails.draft === true) {
      overallStatus = "draft";
    } else if (postDetails.status === "scheduled") {
      overallStatus = "pending";
    } else if (postDetails.status === "processing") {
      overallStatus = "processing";
    } else if (postDetails.status === "processed") {
      if (platforms.length === 0) {
        overallStatus = "pending";
      } else {
        const allPublished = platforms.every((p) => p.status === "published");
        const allFailed = platforms.every((p) => p.status === "failed");
        const anyPending = platforms.some((p) => p.status === "pending" || p.status === "processing");

        if (anyPending) {
          // Only if there are pending/processing platforms - this is truly processing
          overallStatus = "processing";
        } else if (allPublished) {
          overallStatus = "complete";
        } else if (allFailed) {
          overallStatus = "failed";
        } else {
          // Mixed statuses (some published, some failed) - processing is complete
          // Use "complete" since processing is finished, details are in platforms
          overallStatus = "complete";
        }
      }
    } else if (postDetails.status === "pending") {
      overallStatus = "pending";
    }

    const result: any = {
      post_id: args.post_id,
      overall_status: overallStatus,
      draft: postDetails.draft || false,
      status: postDetails.status,
      content: postDetails.body || postDetails.content || "",
      scheduled_at: postDetails.scheduled_at || null,
      created_at: postDetails.created_at,
      source: postDetails.source ?? null,
      queue_id: postDetails.queue_id ?? null,
      platforms,
    };

    if (postDetails.media && postDetails.media.length > 0) {
      result.media = postDetails.media;
    }

    if (postDetails.thread && postDetails.thread.length > 0) {
      result.thread = postDetails.thread;
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  } catch (error) {
    logError(error as Error, "post.status");
    throw createError(
      ErrorCodes.API_ERROR,
      `Failed to get post status: ${(error as Error).message}`
    );
  }
}

export async function handlePostPublishDraft(
  client: PostProxyClient,
  args: { post_id: string }
) {
  if (!args.post_id) {
    throw createError(ErrorCodes.VALIDATION_ERROR, "post_id is required");
  }

  try {
    // First check if the post exists and is a draft
    const postDetails = await client.getPost(args.post_id);
    
    if (!postDetails.draft && postDetails.status !== "draft") {
      throw createError(
        ErrorCodes.VALIDATION_ERROR,
        `Post ${args.post_id} is not a draft and cannot be published using this endpoint`
      );
    }

    if (postTargetsYouTube(postDetails)) {
      throw createError(ErrorCodes.VALIDATION_ERROR, publishRefusal(args.post_id));
    }

    // Publish the draft post
    const publishedPost = await client.publishPost(args.post_id);

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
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
          ),
        },
      ],
    };
  } catch (error) {
    logError(error as Error, "post.publish_draft");
    
    // Re-throw validation errors as-is
    if (error instanceof Error && "code" in error && error.code === ErrorCodes.VALIDATION_ERROR) {
      throw error;
    }
    
    throw createError(
      ErrorCodes.API_ERROR,
      `Failed to publish draft post: ${(error as Error).message}`
    );
  }
}

export async function handlePostUpdate(
  client: PostProxyClient,
  args: {
    post_id: string;
    content?: string;
    profiles?: string[];
    schedule?: string;
    draft?: boolean;
    media?: string[];
    platforms?: Record<string, Record<string, any>>;
    thread?: Array<{ body: string; media?: string[] }>;
    queue_id?: string;
    queue_priority?: "high" | "medium" | "low";
  }
) {
  if (!args.post_id) {
    throw createError(ErrorCodes.VALIDATION_ERROR, "post_id is required");
  }

  try {
    const existing = await client.getPost(args.post_id);
    const isYouTube = args.profiles
      ? await checkTargetsYouTube(client, args.profiles)
      : postTargetsYouTube(existing);
    const mode = isYouTube ? youTubeUpdateMode(existing) : undefined;
    let ignored: string[] = [];
    if (mode === "refuse") {
      throw createError(ErrorCodes.VALIDATION_ERROR, updateRefusal(args.post_id));
    }
    if (mode === "draft") ({ args, ignored } = applyYouTubeDraftPolicy(args));

    const response = await client.updatePost(args.post_id, {
      content: args.content,
      profiles: args.profiles,
      schedule: args.schedule,
      draft: args.draft,
      media: args.media,
      platforms: args.platforms,
      thread: args.thread,
      queue_id: args.queue_id,
      queue_priority: args.queue_priority,
    });

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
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
                  ? approvalFields(args.post_id, ignored)
                  : { warning: notADraftWarning(args.post_id) }),
            },
            null,
            2
          ),
        },
      ],
    };
  } catch (error) {
    logError(error as Error, "post.update");

    if (error instanceof Error && "code" in error) {
      throw error;
    }

    throw createError(
      ErrorCodes.API_ERROR,
      `Failed to update post: ${(error as Error).message}`
    );
  }
}

export async function handlePostDelete(
  client: PostProxyClient,
  args: { post_id: string; delete_on_platform?: boolean }
) {
  if (!args.post_id) {
    throw createError(ErrorCodes.VALIDATION_ERROR, "post_id is required");
  }

  try {
    await client.deletePost(args.post_id, args.delete_on_platform);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              post_id: args.post_id,
              deleted: true,
              delete_on_platform: args.delete_on_platform || false,
            },
            null,
            2
          ),
        },
      ],
    };
  } catch (error) {
    logError(error as Error, "post.delete");
    throw createError(
      ErrorCodes.API_ERROR,
      `Failed to delete post: ${(error as Error).message}`
    );
  }
}

export async function handlePostDeleteOnPlatform(
  client: PostProxyClient,
  args: {
    post_id: string;
    post_profile_id?: string;
    profile_id?: string;
    network?: string;
  }
) {
  if (!args.post_id) {
    throw createError(ErrorCodes.VALIDATION_ERROR, "post_id is required");
  }

  try {
    const response = await client.deletePostOnPlatform(args.post_id, {
      post_profile_id: args.post_profile_id,
      profile_id: args.profile_id,
      network: args.network,
    });
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              post_id: args.post_id,
              scope: args.post_profile_id
                ? { post_profile_id: args.post_profile_id }
                : args.profile_id
                  ? { profile_id: args.profile_id }
                  : args.network
                    ? { network: args.network }
                    : "all",
              accepted: true,
              response,
            },
            null,
            2
          ),
        },
      ],
    };
  } catch (error) {
    logError(error as Error, "post.delete_on_platform");
    throw createError(
      ErrorCodes.API_ERROR,
      `Failed to delete post on platform: ${(error as Error).message}`
    );
  }
}

export async function handlePostStats(
  client: PostProxyClient,
  args: {
    post_ids: string[];
    profiles?: string;
    from?: string;
    to?: string;
  }
) {
  if (!args.post_ids || args.post_ids.length === 0) {
    throw createError(ErrorCodes.VALIDATION_ERROR, "post_ids is required and must not be empty");
  }

  if (args.post_ids.length > 50) {
    throw createError(ErrorCodes.VALIDATION_ERROR, "Maximum 50 post IDs allowed");
  }

  try {
    const response = await client.getPostStats({
      post_ids: args.post_ids,
      profiles: args.profiles,
      from: args.from,
      to: args.to,
    });

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(response, null, 2),
        },
      ],
    };
  } catch (error) {
    logError(error as Error, "post.stats");
    throw createError(
      ErrorCodes.API_ERROR,
      `Failed to retrieve post stats: ${(error as Error).message}`
    );
  }
}
