/**
 * YouTube approval policy, shared by the stdio server and the Cloudflare worker
 * (so: no Node imports here).
 *
 * YouTube's developer policies require the user to approve every upload and
 * comment. An agent may therefore only prepare a YouTube post: it is saved as a
 * draft, and the user publishes it from the Postproxy app.
 */

export const DEFAULT_APP_URL = "https://app.postproxy.dev";

const YOUTUBE = "youtube";

/** Names the API accepts in `profiles` in place of a profile ID. */
const OTHER_NETWORKS = new Set([
  "facebook",
  "instagram",
  "tiktok",
  "linkedin",
  "twitter",
  "threads",
  "pinterest",
  "bluesky",
  "telegram",
  "google_business",
  "whatsapp",
]);

export interface YouTubePolicyPost {
  status?: string;
  draft?: boolean;
  scheduled_at?: string | null;
  platforms?: Array<{ platform: string }>;
}

/**
 * Whether any of the given profiles (IDs or network names) is a YouTube channel.
 * IDs are resolved through `lookupPlatform`. A failed lookup rejects, so a caller
 * never publishes without knowing the answer.
 */
export async function targetsYouTube(
  profiles: string[],
  lookupPlatform: (profileId: string) => Promise<string | undefined>
): Promise<boolean> {
  if (profiles.includes(YOUTUBE)) return true;

  const ids = [...new Set(profiles)].filter((profile) => !OTHER_NETWORKS.has(profile));
  const platforms = await Promise.all(
    ids.map(async (id) => {
      const platform = await lookupPlatform(id);
      if (!platform) throw new Error(`Could not determine the platform of profile ${id}`);
      return platform;
    })
  );
  return platforms.includes(YOUTUBE);
}

export function postTargetsYouTube(post: YouTubePolicyPost): boolean {
  return (post.platforms || []).some((entry) => entry.platform === YOUTUBE);
}

/**
 * Force a draft and drop everything that could publish without the user.
 * schedule/queue must go: the API marks a draft with a future time "scheduled",
 * and the scheduler publishes it. first_comment stays: the app shows it on the
 * post, so the user approves it together with the upload.
 */
export function applyYouTubeDraftPolicy<T extends Record<string, any>>(
  args: T
): { args: T & { draft: true }; ignored: string[] } {
  const result: Record<string, any> = { ...args, draft: true };
  const ignored: string[] = [];

  for (const key of ["schedule", "queue_id", "queue_priority"]) {
    if (result[key] !== undefined) ignored.push(key);
    delete result[key];
  }

  return { args: result as T & { draft: true }, ignored };
}

/**
 * What post_update may do to a post that targets YouTube:
 * - "draft": edit it, keeping it a draft
 * - "published": already out, the API only allows text edits
 * - "refuse": it has a publish time, so an edit could go out unapproved
 */
export function youTubeUpdateMode(post: YouTubePolicyPost): "draft" | "published" | "refuse" {
  if (post.draft || post.status === "draft") return post.scheduled_at ? "refuse" : "draft";
  return post.status === "processed" || post.status === "processing" ? "published" : "refuse";
}

export function approvalUrl(postId: string, appUrl: string = DEFAULT_APP_URL): string {
  return `${appUrl.replace(/\/$/, "")}/posts/${encodeURIComponent(postId)}`;
}

export function approvalFields(postId: string, ignored: string[], appUrl?: string): Record<string, unknown> {
  const url = approvalUrl(postId, appUrl);
  return {
    requires_user_approval: true,
    approval_url: url,
    ...(ignored.length > 0 ? { ignored_parameters: ignored } : {}),
    message:
      "Saved as a draft, not published. YouTube's rules require you to approve each upload yourself. " +
      `Once the media has finished processing, open ${url}, review the post and click Publish.`,
  };
}

export function notADraftWarning(postId: string, appUrl?: string): string {
  return (
    "Warning: this post targets YouTube and was requested as a draft, but the API returned draft: false. " +
    `It may already be published or scheduled. Check it at ${approvalUrl(postId, appUrl)}.`
  );
}

export function publishRefusal(postId: string, appUrl?: string): string {
  return (
    "YouTube's rules require the user to approve each upload, so this post can't be published from here. " +
    `Ask the user to open ${approvalUrl(postId, appUrl)}, review the post and click Publish.`
  );
}

export function updateRefusal(postId: string, appUrl?: string): string {
  return (
    "This post targets YouTube and has a publish time, so it can't be changed from here: YouTube's rules require " +
    `the user to approve what gets published. Ask the user to edit it at ${approvalUrl(postId, appUrl)}.`
  );
}

export function commentRefusal(postId: string, appUrl?: string): string {
  return (
    "YouTube doesn't allow comments to be posted, edited or deleted by an AI agent through this connector. " +
    `Use YouTube or the Postproxy app: ${approvalUrl(postId, appUrl)}`
  );
}
