/**
 * Ads tools (Meta, Google, LinkedIn, Pinterest and TikTok Ads): definitions
 * and routing in one table.
 *
 * Every ads tool maps onto exactly one `/api/ads/...` endpoint, so each entry
 * carries the HTTP method and path template next to its schema. Both runtimes
 * (stdio server and Cloudflare worker) build their requests from this table via
 * buildAdsRequest, which keeps them from drifting apart.
 *
 * This file must stay free of Node-only imports: the worker bundles it.
 */

type Method = "GET" | "POST" | "PATCH" | "DELETE";
type Props = Record<string, Record<string, unknown>>;

interface AdsToolSpec {
  name: string;
  title: string;
  method: Method;
  /** Path under /ads. `:arg` segments are filled from the tool arguments. */
  path: string;
  description: string;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  properties: Props;
  required: string[];
}

// ─── Annotations ──────────────────────────────────────────────────────

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Reads that query public market data outside the user's own account (Google Keyword Planner). */
const READ_OPEN = { ...READ, openWorldHint: true };
/** Writes that spend money, change delivery or remove objects on the ad network. */
const SPEND = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
/** Same, but repeating the call gives the same end state. */
const SPEND_IDEMPOTENT = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
/** Pausing stops spend and is undone with resume. */
const PAUSE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };

// ─── Shared schema fragments ──────────────────────────────────────────

const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const bool = (description: string) => ({ type: "boolean", description });
const strArray = (description: string) => ({ type: "array", items: { type: "string" }, description });
const obj = (description: string, properties: Props = {}) => ({
  type: "object",
  additionalProperties: true,
  properties,
  description,
});

const PROFILE_ID = str(
  "Ads profile hashid (the profile_id of an ad account in ads_accounts_list). Optional when exactly one ads profile is connected; required when several are."
);
const PROFILE_GROUP_ID = str("Profile group hashid, to scope the call to one profile group. Usually not needed.");
const AD_ACCOUNT_ID = str(
  "Ad account id: the Postproxy id (id field in ads_accounts_list), not the network's platform_id. It names one ad account of one ads profile, so no profile_id is needed with it."
);
const LIVE = bool("Refetch from the ad network before answering instead of using the last synced copy");
const VALIDATE_ONLY = bool(
  "Check the request without creating anything. Returns { valid: true, validated: [...] }. Meta and Google only (other networks answer 501). On Meta only the parameters and the campaign are dry-run; on Google the whole request is."
);
const IDEMPOTENCY_KEY = str(
  "Unique key for this create, sent as the Idempotency-Key header. Reuse the same key when retrying so the object is not created twice."
);

const CAMPAIGN_HASHID = str("Campaign id: the Postproxy id (id field of a campaign), not the network's platform_id");
const AD_SET_HASHID = str("Ad set id: the Postproxy id (id field of an ad set), not the network's platform_id");
const AD_HASHID = str("Ad id: the Postproxy id (id field of an ad), not the network's platform_id");

const STATUSES = ["active", "pending_review", "paused", "rejected", "error", "completed", "archived", "deleted"];
const ADS_PLATFORMS = ["meta_ads", "google_ads", "linkedin_ads", "pinterest_ads", "tiktok_ads", "chatgpt_ads", "twitter_ads"];
const PLATFORM_FILTER = { type: "string", enum: ADS_PLATFORMS, description: "Only objects of this ad network" };

const LIST_FILTERS: Props = {
  status: { type: "array", items: { type: "string", enum: STATUSES }, description: "Only objects in one of these statuses" },
  platform: PLATFORM_FILTER,
  profile_id: str("Only objects of this ads profile (hashid)"),
  ad_account_id: str("Only objects of this ad account (Postproxy id from ads_accounts_list)"),
  platform_id: str("The object with this network id"),
  post_id: str("Only ads boosting this Postproxy post (post hashid)"),
  platform_post_id: str("Only ads promoting the post with this network id, whether or not it was published through Postproxy"),
  has_delivery: bool("true: only objects with impressions; false: only objects with none"),
  min_spend: num("Only objects that spent at least this much, in the ad account's currency"),
  source: { type: "string", enum: ["all", "postproxy"], description: "all (default) or postproxy (created through Postproxy only)" },
  from: str("ISO 8601. Created on the network at or after this time. No effect on Google Ads."),
  to: str("ISO 8601. Created on the network at or before this time. No effect on Google Ads."),
  search: str("Name contains this text, or exact network id"),
  sort: {
    type: "string",
    enum: ["newest", "oldest", "spend_desc", "spend_asc"],
    description: "Default newest. Objects with no metrics yet come last in both spend orders.",
  },
  page: num("Page number, 1-based (default 1)"),
  per_page: num("Page size (default 25, max 100)"),
};
const INCLUDE_EMPTY = bool("false leaves out campaigns / ad sets with no ads. Default true.");
const FILTER_CAMPAIGN_ID = str("Only objects of this campaign: its Postproxy id (id field), not the network's platform_id");
const FILTER_AD_SET_ID = str("Only ads of this ad set: its Postproxy id (id field), not the network's platform_id");

const DATE_RANGE: Props = {
  from: str(
    "Start date, YYYY-MM-DD. Defaults to 30 days ago. At most 37 months back (Pinterest: 914 days; ranges older than 90 days or longer than 90 days are built as a report and may answer 429 with Retry-After: repeat the same request)."
  ),
  to: str("End date, YYYY-MM-DD. Defaults to today."),
};
const BREAKDOWNS_PROP = {
  type: "array",
  items: { type: "string" },
  description:
    "Split the metrics by these dimensions; ones the network does not offer come back in unsupported_breakdowns. Meta: age, gender, country, region, publisher_platform, platform_position, device_platform, impression_device. LinkedIn: job_title, job_function, seniority, industry, company, company_size, country, region. Pinterest (last 90 days only): age, gender, country, region, placement, device, interest, keyword. TikTok: age, gender, country, platform, placement, language. ChatGPT: country, device, platform (one per request). Google, X: none.",
};

const BUDGET = obj(
  "Budget in the ad account currency, whole units (10 = 10.00). Meta minimum is the ad account's minimum_daily_budget; LinkedIn enforces about 10 USD a day. Pinterest and ChatGPT set it on the campaign (ChatGPT: OpenAI sets a per-currency minimum, e.g. 15 EUR a day); LinkedIn, TikTok and X on the ad set. X takes daily budgets only.",
  {
    amount: num("Amount per day (daily) or for the whole run (lifetime)"),
    type: { type: "string", enum: ["daily", "lifetime"], description: "Default daily. lifetime needs schedule.end (and schedule.start on Google)." },
    level: {
      type: "string",
      enum: ["ad_set", "campaign"],
      description: "Meta only: which object owns the budget. Default ad_set. LinkedIn, TikTok and X accept only ad_set, Pinterest and ChatGPT only campaign.",
    },
  }
);
const UPDATE_BUDGET = obj("New budget: { amount, type } in the ad account currency, whole units", {
  amount: num("Amount"),
  type: { type: "string", enum: ["daily", "lifetime"] },
  shared: bool(
    "Google: must be true to change a budget that is shared with other campaigns (budget.shared is true on the campaign); the change then applies to all of them. Without it the answer is 422."
  ),
});
const SCHEDULE = obj(
  "When the ad runs. Without end it runs until paused. On Meta end must be at least 30 hours after the start. Google applies and returns times in the ad account's time zone.",
  {
    start: str("ISO 8601 start time. Defaults to now."),
    end: str("ISO 8601 end time"),
  }
);

const LOCATIONS = {
  description:
    "Meta: { countries: [ISO codes], regions: [{ key }], cities: [{ key, radius, distance_unit }], zips: [{ key }], country_groups: [...], custom_locations: [{ latitude, longitude, radius, distance_unit }] }; keys come from ads_targeting_search with type=location; a radius needs distance_unit mile or kilometer: a city radius is 10-50 miles or 17-80 kilometers, a custom location radius 0.63-50 miles or 1-80 kilometers. Google: a plain array of numeric location ids from ads_targeting_search. LinkedIn: { countries: [ISO codes] } and / or an array of location URNs. Pinterest: { countries, metros, regions (such as US-CA), zips }; regions and zips cannot be combined. TikTok: an array of ISO country codes and / or location ids. ChatGPT: { countries: [ISO codes], regions: [ids from ads_targeting_search] }. X: an array of ISO country codes and / or location ids from ads_targeting_search.",
};
const TARGETING = obj(
  "Audience. Meta defaults to US, ages 18-65. Google Search accepts only locations, excluded_locations and location_targeting_type; Google Display also placements and topics. LinkedIn, Pinterest and TikTok require locations; LinkedIn takes URNs from ads_targeting_search and no age range. ChatGPT: locations and excluded_locations only (others answer 400; leaving targeting out targets every location); on ChatGPT targeting lives on the campaign. X: locations, excluded_locations, genders, age_min / age_max (widened to one of X's age bands, read back as age_group), languages, interests; plus platforms.twitter_ads.keywords. Ids always come from ads_targeting_search on the same ads profile.",
  {
    locations: LOCATIONS,
    excluded_locations: { description: "Same shape as locations" },
    age_min: num("Minimum age. Meta; Pinterest 18-65; TikTok 13-100 (mapped to its age groups); X (widened to its nearest age band). Not LinkedIn or ChatGPT."),
    age_max: num("Maximum age. Pinterest: 65 means 65 and over."),
    genders: { type: "string", enum: ["all", "male", "female"], description: "Default all. Not Google." },
    interests: strArray("Interest ids from ads_targeting_search (type=interest). LinkedIn: URNs."),
    behaviors: strArray("Meta, LinkedIn: behavior ids / URNs from ads_targeting_search (type=behavior)"),
    languages: strArray(
      "Ids from ads_targeting_search (type=language). Meta: locale ids, not for boosts. LinkedIn: interface locales such as en_US. Pinterest: locale codes such as en-US. TikTok: language codes. X: ids from ads_targeting_search. Not accepted by Google Search or ChatGPT."
    ),
    work_positions: strArray("Meta (ads_ad_create only), LinkedIn: ids / URNs from ads_targeting_search (type=work_position)"),
    work_employers: strArray("Meta (ads_ad_create only), LinkedIn: ids / URNs from ads_targeting_search (type=work_employer)"),
    work_industries: strArray("Meta, ads_ad_create only: ids from ads_targeting_search (type=industry)"),
    income: strArray("Meta, ads_ad_create only: ids from ads_targeting_search (type=income)"),
    industries: strArray("LinkedIn: industry URNs"),
    company_sizes: strArray("LinkedIn: company size URNs"),
    seniorities: strArray("LinkedIn: seniority URNs, such as urn:li:seniority:6"),
    job_functions: strArray("LinkedIn: job function URNs"),
    skills: strArray("LinkedIn: skill URNs"),
    user_os: strArray("Meta (ads_ad_create only); TikTok: android, ios"),
    user_device: strArray("Meta (ads_ad_create only); Pinterest: android_mobile, android_tablet, ipad, iphone, web, web_mobile"),
    placements: strArray("Google Display: websites the ads may show on, such as example.com or news.example.org/sport"),
    topics: strArray("Google Display: topic ids from ads_targeting_search (type=topic)"),
    advantage_audience: bool("Meta Advantage+ audience. Default false."),
    platform_targeting: obj(
      "Raw targeting passed to the network. Meta, Pinterest (targeting_spec keys; audiences go here) and TikTok (ad group fields): merged over the rest. LinkedIn: a raw targetingCriteria object that replaces everything else in targeting. X: a list of raw { targeting_type, targeting_value, operator_type } criteria."
    ),
    location_targeting_type: {
      type: "string",
      enum: ["presence", "presence_or_interest"],
      description: "Google: reach people in the locations, or also people interested in them",
    },
  }
);
const CALL_TO_ACTION = obj(
  "Button. Meta link button: { type, link, link_title } with type LEARN_MORE, APPLY_NOW, SIGN_UP, SHOP_NOW, BOOK_TRAVEL, GET_QUOTE, CONTACT_US, DOWNLOAD or SUBSCRIBE (a boost needs goal traffic). Meta app promotion (goal app_promotion): type defaults to INSTALL_MOBILE_APP; USE_MOBILE_APP, PLAY_GAME and the link button types are accepted too. Meta messaging: { type, destination } with destination messenger, whatsapp or instagram_dm and type MESSAGE_PAGE, WHATSAPP_MESSAGE or INSTAGRAM_MESSAGE (needs goal engagement). LinkedIn (ads_ad_create only): { type, link } with type APPLY, DOWNLOAD, VIEW_QUOTE, LEARN_MORE (default), SIGN_UP, SUBSCRIBE, REGISTER, JOIN, ATTEND, REQUEST_DEMO, SEE_MORE, BUY_NOW or SHOP_NOW; text and message ads take only link. Pinterest: { type, link } where link overrides the Pin's link. TikTok: { type, link }; goal traffic needs link.",
  {
    type: str("Button type"),
    link: str("Destination URL of a link button"),
    link_title: str("Meta: link title"),
    destination: { type: "string", enum: ["messenger", "whatsapp", "instagram_dm"], description: "Meta messaging button" },
  }
);
const ATTACH_TO = obj(
  "Reuse existing objects instead of creating new ones: { campaign_id } adds a new ad set and ad to a campaign; { ad_set_id } adds only the ad (its campaign is implied). Both are Postproxy ids (id field), not platform_id. With ad_set_id, do not send budget, bid_amount or targeting, or keywords (Google); with campaign_id on a campaign that carries its own budget (always on Pinterest), no budget. Not with a campaign-level budget, special_ad_categories or ad_set_budget_sharing_enabled. A LinkedIn ad set holds one ad format, so the ad must match it. Not for Performance Max.",
  {
    campaign_id: str("Postproxy id of the campaign"),
    ad_set_id: str("Postproxy id of the ad set"),
  }
);
const ATTRIBUTION = {
  type: "array",
  items: {
    type: "object",
    properties: {
      event: { type: "string", enum: ["click", "view", "engaged_view"] },
      window_days: { type: "number", enum: [1, 7] },
    },
    required: ["event", "window_days"],
  },
  description:
    "Meta: attribution windows of the ad set, [{ event, window_days }]. Meta decides which combinations a goal allows; with the goals offered here that is 1-day click, its default.",
};
const ORGANIZATION_ID = str("LinkedIn: the Page the ad runs for. Defaults to the post's Page, then to the ad account's organization_id.");
const GOALS = ["engagement", "traffic", "awareness", "video_views"];
/** Creates also take Meta's app install goal; a boost does not. */
const CREATE_GOALS = [...GOALS, "app_promotion"];
const APP = obj(
  "Meta, required with goal app_promotion: the app to promote. id and store_url come from ads_account_advertisable_applications. skadnetwork_attribution: true marks the campaign as an iOS 14+ SKAdNetwork campaign (set when the campaign is created, cannot be changed later; target iOS with targeting.user_os).",
  {
    id: str("App id, from ads_account_advertisable_applications"),
    store_url: str("Store URL of the app, from ads_account_advertisable_applications"),
    skadnetwork_attribution: bool("iOS 14+ SKAdNetwork campaign. Default false."),
  }
);
const KEYWORDS = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: true,
    properties: {
      text: str("Keyword text. Google: up to 80 characters and 10 words. Pinterest: up to 120 characters."),
      match_type: { type: "string", enum: ["exact", "phrase", "broad"], description: "Default broad" },
      bid: num("Google: max CPC for this keyword, in the account currency. Pinterest keywords use the ad set's bid."),
    },
    required: ["text"],
  },
  description: "Keywords (Google, up to 200; Pinterest via ads_keywords_create)",
};
const NEGATIVE_KEYWORDS = { ...KEYWORDS, description: "Negative keywords: { text, match_type }. A bid is ignored." };
const BIDDING = obj(
  "Google bidding: { strategy, target_cpa, target_roas, max_cpc }. Search and Display: maximize_clicks (default, optional max_cpc ceiling), manual_cpc (needs max_cpc), maximize_conversions, target_cpa (needs target_cpa). Performance Max: maximize_conversions (default), target_cpa, maximize_conversion_value, target_roas (needs target_roas).",
  {
    strategy: {
      type: "string",
      enum: ["maximize_clicks", "manual_cpc", "maximize_conversions", "target_cpa", "maximize_conversion_value", "target_roas"],
    },
    target_cpa: num("Target cost per acquisition"),
    target_roas: num("Target return on ad spend, a ratio such as 3.5"),
    max_cpc: num("Max cost per click; only with manual_cpc or maximize_clicks"),
  }
);
const ASSETS = obj(
  "Google Performance Max and Display: image URLs, downloaded and uploaded to Google (GIF, JPG or PNG, up to 5120 KB each). Google refuses the whole call when a proportion is off.",
  {
    marketing_images: strArray("Landscape images, 1.91:1, at least 600x314. Required (Performance Max: 1 to 20)."),
    square_marketing_images: strArray("Square images, at least 300x300. Required (Performance Max: 1 to 20; Display: at most 15 with the landscape ones)."),
    portrait_marketing_images: strArray("Performance Max: up to 20 portrait images (4:5)"),
    logos: strArray("Square logos, at least 128x128. Required for Performance Max (1 to 5); Display: at most 5 with landscape_logos."),
    landscape_logos: strArray("Wide logos (4:1), up to 5"),
    youtube_video_id: str("A YouTube video id"),
  }
);
const PLATFORMS = obj(
  "Per-network extras, keyed by network. meta_ads: { thumbnail_url (required when media is a video), placement_media (ads_ad_create only: other images for chosen placements, [{ media (image URL), placements (same keys as the top-level placements) }], up to 10 — e.g. a 9:16 image in stories and reels next to a 4:5 one in feeds; the top-level placements still decides where the ad runs; images only and every image must be a different picture; the ad needs instagram_account_id unless placements.publisher_platforms leaves Instagram out; not with a video, carousel_cards, copy variants or attach_to.ad_set_id) }. linkedin_ads: { format (single_image, video, carousel, document, text, message; normally taken from what you send), locale (default en_US), cost_type (cpc, cpm, cpv; with bid_cap), audience_expansion, audience_network, subject / sender (a urn:li:person URN) / call_to_action_text (message ads) }. pinterest_ads: { placement_group (all, search, browse), auto_targeting (default true), thumbnail_url (video cover) }. tiktok_ads: { identity_id, identity_type (from ads_account_identities), auth_code (Spark Ads authorization code, boost only), authorization_days (7, 30, 60, 180, 365; boost only), thumbnail_url, music_id (image carousel: a song_clip_id from tiktok_trending_music) }. chatgpt_ads: { context_hints (ad set: topics the ad fits, up to 2,000; guide matching, not exact keywords), platforms (campaign: any of ios_app, android_app, web, desktop_web, ios_web, android_web; default all), price (ad: price shown on the card, up to 100 chars) }. twitter_ads: { keywords (targeting keywords), funding_instrument_id (campaign create, when the ad account has several funding sources) }."
);
const BID_STRATEGY_DESC =
  "Meta: defaults to bid_cap when bid_amount is sent, else lowest_cost. LinkedIn, Pinterest, TikTok: lowest_cost (default), bid_cap or cost_cap (TikTok: no cost_cap; Pinterest: none for video_views); the last two need bid_amount. ChatGPT: lowest_cost (traffic only; needs a daily budget and an ad account OpenAI enabled for it) or bid_cap (default with bid_amount; awareness always needs bid_amount); OpenAI may turn a click bid into cost_cap, with its own name in platform_bid_strategy. X: lowest_cost, bid_cap (not awareness), cost_cap (awareness and traffic only); with bid_amount and no strategy, bid_cap where allowed, else cost_cap. Not Google (use bidding).";
const NETWORK_SETTINGS = obj("Google: { search_partners, display_network }, both default false", {
  search_partners: { type: "boolean" },
  display_network: { type: "boolean" },
});
const SPECIAL_AD_CATEGORIES = {
  type: "array",
  items: {
    type: "string",
    enum: ["housing", "financial_products_services", "credit", "employment", "issues_elections_politics", "none"],
  },
  description: "Meta special ad categories",
};

const OPTIMIZATION_GOAL = str(
  "Meta, per goal: engagement post_engagement; traffic link_clicks or landing_page_views; awareness reach or impressions; video_views thruplay; app_promotion app_installs or link_clicks. LinkedIn (with lowest_cost only): max_click or max_impression for engagement and traffic, max_impression or max_reach for awareness, max_video_view for video_views. Defaults to the first."
);
const BID_STRATEGY = { type: "string", enum: ["lowest_cost", "bid_cap", "cost_cap"], description: BID_STRATEGY_DESC };
const BID_AMOUNT = num("Required with bid_cap / cost_cap, not allowed with lowest_cost. LinkedIn text and message ads always need it.");
const DSA: Props = {
  dsa_beneficiary: str("Meta EU DSA beneficiary; send together with dsa_payor. Suggestions: ads_dsa_recommendations."),
  dsa_payor: str("Meta EU DSA payor; send together with dsa_beneficiary"),
};

/** Parameters shared by ads_post_boost and ads_ad_create. */
const AD_SHARED: Props = {
  ad_name: str("Defaults to 'Postproxy Ad - <timestamp>'"),
  campaign_name: str("Defaults to ad_name"),
  ad_set_name: str("Defaults to ad_name. Performance Max: name of the asset group."),
  optimization_goal: OPTIMIZATION_GOAL,
  status: {
    type: "string",
    enum: ["active", "paused"],
    description:
      "Default active: the ad starts spending once approved. Use paused to create without delivering (on LinkedIn a paused new ad is a draft).",
  },
  campaign_status: { type: "string", enum: ["active", "paused"], description: "Defaults to status" },
  ad_set_status: { type: "string", enum: ["active", "paused"], description: "Defaults to status; to active on Google" },
  budget: BUDGET,
  bid_strategy: BID_STRATEGY,
  bid_amount: BID_AMOUNT,
  schedule: SCHEDULE,
  targeting: TARGETING,
  call_to_action: CALL_TO_ACTION,
  tracking: obj("Meta: { pixel_id }", { pixel_id: str("Meta pixel id") }),
  url_tags: strArray('Meta: appended to the ad\'s links, e.g. ["utm_source=postproxy"]'),
  special_ad_categories: SPECIAL_AD_CATEGORIES,
  special_ad_category_countries: strArray("Meta: defaults to the countries of the targeted locations"),
  ...DSA,
  attach_to: ATTACH_TO,
  ad_set_budget_sharing_enabled: bool("Meta ad set budget sharing. Not with a lifetime or campaign-level budget, or attach_to."),
  organization_id: ORGANIZATION_ID,
  eu_political_advertising: bool("Google, LinkedIn: declares the ad as political advertising. Default false."),
  platforms: PLATFORMS,
  validate_only: VALIDATE_ONLY,
  idempotency_key: IDEMPOTENCY_KEY,
};

const ACCOUNT_SCOPE: Props = { ad_account_id: AD_ACCOUNT_ID };

const AD_OBJECT =
  "Returns the ad object: { id, kind, platform, platform_id, ad_account_id, platform_ad_account_id, campaign_id, platform_campaign_id, ad_set_id, platform_ad_set_id, name, status, platform_status, budget, schedule, targeting, review, metrics, ... }. id, ad_account_id, campaign_id and ad_set_id are Postproxy ids, the ones every ads tool takes; platform_* are the network's own and are not accepted as input, except by the platform_id list filter and ads_ad_import. campaign_id / ad_set_id is null when that parent is not imported.";
const LIST_RETURNS = "Returns { total, page, per_page, data } from the last background sync (hourly for accounts with live ads).";
const GOOGLE_ONLY = "Google Ads only; other networks answer 501.";
const META_ONLY = "Meta only; other networks answer 501.";
const KEYWORD_NETWORKS = "Google Ads and Pinterest; other networks answer 501.";
const NETWORK_TERMS =
  "Naming per network: Google ad set = ad group; LinkedIn campaign = campaign group, ad set = campaign, ad = creative; Pinterest ad = promoted Pin; ChatGPT ad set = ad group; X ad set = line item, ad = promoted post; a Google Performance Max asset group is an ad set with ad_set_type asset_group.";
const PLAN_LIMIT = "The Free plan creates 2 ads in total (403 beyond that).";

// ─── Spec builders for the three object levels ────────────────────────

type Level = { noun: string; plural: string; title: string; path: string; idArg: string; idProp: Record<string, unknown> };

const CAMPAIGN: Level = { noun: "campaign", plural: "campaigns", title: "Campaign", path: "/campaigns", idArg: "campaign_id", idProp: CAMPAIGN_HASHID };
const AD_SET: Level = { noun: "ad_set", plural: "ad_sets", title: "Ad Set", path: "/ad_sets", idArg: "ad_set_id", idProp: AD_SET_HASHID };
const AD: Level = { noun: "ad", plural: "ads", title: "Ad", path: "", idArg: "ad_id", idProp: AD_HASHID };

const label = (level: Level) => level.noun.replace("_", " ");
const withArticle = (level: Level) => `${level.noun === "campaign" ? "a" : "an"} ${label(level)}`;

function getSpec(level: Level): AdsToolSpec {
  return {
    name: `ads_${level.noun}_get`,
    title: `Get ${level.title}`,
    method: "GET",
    path: `${level.path}/:${level.idArg}`,
    description: `Get one ${label(level)} with its latest synced metrics. ${AD_OBJECT} Pass live=true to refetch it and its metrics from the network first.`,
    annotations: READ,
    properties: { [level.idArg]: level.idProp, live: LIVE },
    required: [level.idArg],
  };
}

function deleteSpec(level: Level, extra: string): AdsToolSpec {
  return {
    name: `ads_${level.noun}_delete`,
    title: `Delete ${level.title}`,
    method: "DELETE",
    path: `${level.path}/:${level.idArg}`,
    description: `Delete ${withArticle(level)} on the ad network. This cannot be undone. ${extra} Pinterest and ChatGPT have no delete: the object is archived instead (on ChatGPT it cannot be restored). Returns { deleted, id, platform_id, status, removed_parents }. The row stays readable with status deleted.`,
    annotations: SPEND_IDEMPOTENT,
    properties: { [level.idArg]: level.idProp },
    required: [level.idArg],
  };
}

function statusSpecs(level: Level): AdsToolSpec[] {
  const base = { method: "POST" as const, properties: { [level.idArg]: level.idProp }, required: [level.idArg] };
  const returns = `Returns the ${label(level)} plus updated; when it was already in that state nothing is sent and the answer carries updated: false with a skipped_reason.`;
  return [
    {
      ...base,
      name: `ads_${level.noun}_pause`,
      title: `Pause ${level.title}`,
      path: `${level.path}/:${level.idArg}/pause`,
      description: `Pause ${withArticle(level)} so it stops delivering and spending. Only this object is switched; parents and siblings are left alone. An X ad cannot be paused on its own (501): pause its ad set. ${returns}`,
      annotations: PAUSE,
    },
    {
      ...base,
      name: `ads_${level.noun}_resume`,
      title: `Resume ${level.title}`,
      path: `${level.path}/:${level.idArg}/resume`,
      description: `Resume a paused ${label(level)}: it starts delivering and spending the ad account's money again. Only this object is switched, so a paused parent still blocks delivery. ${returns}`,
      annotations: SPEND_IDEMPOTENT,
    },
    {
      ...base,
      name: `ads_${level.noun}_archive`,
      title: `Archive ${level.title}`,
      path: `${level.path}/:${level.idArg}/archive`,
      description: `Archive ${withArticle(level)}: it stops delivering and is hidden from the network's default views. Not available on Google Ads, TikTok or X (501). ${returns}`,
      annotations: SPEND_IDEMPOTENT,
    },
  ];
}

function analyticsSpec(level: Level): AdsToolSpec {
  return {
    name: `ads_${level.noun}_analytics`,
    title: `${level.title} Analytics`,
    method: "GET",
    path: `${level.path}/:${level.idArg}/analytics`,
    description: `Live performance report for one ${label(level)} over a date range. Returns { id, kind, platform, currency, range, summary, daily: [...], breakdowns, unsupported_breakdowns, cached }; summary and each daily row carry the full metric set (spend, impressions, reach, clicks, ctr, cpc, cpm, conversions, roas, video metrics, ...). A repeat within 5 seconds returns the previous answer with cached: true. For many objects at once use ads_insights.`,
    annotations: READ,
    properties: { [level.idArg]: level.idProp, ...DATE_RANGE, breakdowns: BREAKDOWNS_PROP },
    required: [level.idArg],
  };
}

// ─── The table ────────────────────────────────────────────────────────

const SPECS: AdsToolSpec[] = [
  // Ad accounts
  {
    name: "ads_accounts_list",
    title: "List Ad Accounts",
    method: "GET",
    path: "/ad_accounts",
    description:
      "List the ad accounts reachable through the connected ads profiles (Meta, Google, LinkedIn, Pinterest, TikTok, ChatGPT and X Ads). Start here: other ads tools need an ad account id, which is the id field of a row (platform_id is the network's own id and is not accepted as input). Returns { total, page, per_page, data: [{ id, platform_id, name, currency, status, platform, profile_id, billing_status, usable, unusable_reason, ... }] }. status is active, restricted, disabled or closed. An ads connection is its own profile (platform meta_ads, google_ads, linkedin_ads, pinterest_ads, tiktok_ads, chatgpt_ads or twitter_ads), separate from the publishing profiles: connect it from the Postproxy app or with profile_groups_initialize_connection (linkedin_ads is in private testing and only connects from the app; chatgpt_ads connects with an Ads API key, not a login).",
    annotations: READ,
    properties: {
      profile_id: str("Limit to one ads profile (hashid). Required with live."),
      platform: { type: "string", enum: ADS_PLATFORMS, description: "Only ad accounts of this ad network" },
      live: bool("Refetch the ad account list from the network before answering. Needs profile_id."),
      page: num("Page number, 1-based"),
      per_page: num("Page size (default 25, max 100)"),
    },
    required: [],
  },
  {
    name: "ads_account_get",
    title: "Get Ad Account",
    method: "GET",
    path: "/ad_accounts/:ad_account_id",
    description:
      "Get one ad account: name, currency, status, billing_status, balance, amount_spent, spend_cap, minimum_daily_budget, funding_source, usable and unusable_reason (fields vary by network; LinkedIn adds organization_id, Pinterest country, owner and permissions, X funding_source and billing_status missing when nothing can pay).",
    annotations: READ,
    properties: { ...ACCOUNT_SCOPE, live: LIVE },
    required: ["ad_account_id"],
  },
  {
    name: "ads_account_health",
    title: "Check Ad Account Health",
    method: "GET",
    path: "/ad_accounts/:ad_account_id/health",
    description:
      "Live check of whether an ad account can run ads right now. Returns { id, platform_id, status, ready, blockers, checks: [{ id, ok, message }] }. status is ok, attention (fixable, such as a missing payment method) or blocked (disabled or closed). Run this before creating or boosting an ad.",
    annotations: READ,
    properties: ACCOUNT_SCOPE,
    required: ["ad_account_id"],
  },
  {
    name: "ads_account_identities",
    title: "List Ad Account Identities",
    method: "GET",
    path: "/ad_accounts/:ad_account_id/identities",
    description:
      "List the TikTok accounts and custom identities an ad can run as on a TikTok Ads account: { data: [{ id, type, name }] }. Use id and type as platforms.tiktok_ads.identity_id and identity_type in ads_ad_create (required there) and ads_post_boost. TikTok Ads only; other networks answer 501.",
    annotations: READ,
    properties: ACCOUNT_SCOPE,
    required: ["ad_account_id"],
  },

  {
    name: "ads_account_activity",
    title: "Get Ad Account Activity",
    method: "GET",
    path: "/ad_accounts/:ad_account_id/activity",
    description:
      "The change history of an ad account, read live from the network: who changed what, when and through which application, whether in Postproxy, in the network's own tools or anywhere else. Returns { data: [{ type, description, occurred_at, actor, application, object_type, platform_object_id, object_name, changes, object_id }], range: { from, to }, next_page_token }, newest first. object_id is the Postproxy id of the campaign, ad set or ad when it is imported, otherwise null; platform_object_id is always the network's id. object_type is campaign, ad_set, ad or ad_account, or the network's own name in lower case for anything else (a budget, a pixel, a keyword). type and changes are the network's own. Meta: type is its event name, description its readable form. Google: type is create, update or remove, changes lists the changed fields, description and object_name are null, one page only, and occurred_at has no offset (it is in the ad account's timezone). Meta and Google Ads only; other networks answer 501.",
    annotations: READ,
    properties: {
      ...ACCOUNT_SCOPE,
      from: str("Start date, YYYY-MM-DD. Defaults to 7 days ago. The range can cover up to 30 days."),
      to: str("End date, YYYY-MM-DD. Defaults to today."),
      limit: num("Rows to return, 1 to 1000. Default 100."),
      page_token: str("next_page_token of the previous page (Meta)"),
    },
    required: ["ad_account_id"],
  },
  {
    name: "ads_account_advertisable_applications",
    title: "List Advertisable Applications",
    method: "GET",
    path: "/ad_accounts/:ad_account_id/advertisable_applications",
    description: `List the apps a Meta ad account can promote: { data: [{ id, name, supported_platforms, store_urls }] }, with store_urls keyed by store (itunes, google_play, ...). Use id and a store URL as app.id and app.store_url with goal app_promotion in ads_ad_create, ads_campaign_create and ads_ad_set_create. ${META_ONLY}`,
    annotations: READ,
    properties: ACCOUNT_SCOPE,
    required: ["ad_account_id"],
  },
  {
    name: "ads_account_assign_to_group",
    title: "Assign Ad Account to Profile Group",
    method: "PATCH",
    path: "/ad_accounts/:ad_account_id/assign_ad_account_to_group",
    description:
      "Move an ad account to another profile group of the account. An ad account starts in the profile group of the ads profile that brought it in. Its campaigns, ad sets and ads move with it: reads and writes on them then work with the new group's profile_group_id (or an API key limited to that group) and no longer with the old one. The ads profile itself stays where it is. Returns the ad account. Needs an account-wide API key; 404 when the target group is not accessible, 422 when it is in a different environment.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    properties: {
      ...ACCOUNT_SCOPE,
      target_profile_group_id: str("Profile group hashid the ad account moves to (from profile_groups_list)"),
    },
    required: ["ad_account_id", "target_profile_group_id"],
  },

  // Campaigns
  {
    name: "ads_campaigns_list",
    title: "List Campaigns",
    method: "GET",
    path: "/campaigns",
    description: `List ad campaigns across ad accounts, including ones created outside Postproxy (source: platform). ${LIST_RETURNS} Each row is an ad object with kind campaign. For campaigns with their ad sets and ads nested, use ads_tree.`,
    annotations: READ,
    properties: { ...LIST_FILTERS, include_empty: INCLUDE_EMPTY },
    required: [],
  },
  getSpec(CAMPAIGN),
  {
    name: "ads_campaign_create",
    title: "Create Campaign",
    method: "POST",
    path: "/campaigns",
    description:
      "Create an empty campaign to put ad sets and ads into later (ads_ad_set_create, or attach_to.campaign_id in ads_ad_create / ads_post_boost, with the campaign's id). Paused unless status is active. Meta: name, optional goal (default engagement), optional budget (makes it a campaign-budget campaign), bid_strategy only with a budget. Google: a Search or Display campaign (campaign_type); requires budget; also takes bidding, schedule, targeting, network_settings; Performance Max cannot be created empty (use ads_ad_create). LinkedIn: a campaign group; optional budget (lifetime total, needs schedule.end) and schedule. Pinterest: budget required, goal defaults to traffic. TikTok: goal defaults to traffic, optional overall budget. ChatGPT: budget required; goal traffic (default) or awareness, fixed afterwards; also schedule, targeting (locations only) and platforms.chatgpt_ads.platforms; budget, schedule and targeting live on the campaign. X: name and status only (no budget or goal: they live on the ad set); platforms.twitter_ads.funding_instrument_id when the account has several funding sources. Returns the campaign.",
    annotations: SPEND,
    properties: {
      ...ACCOUNT_SCOPE,
      name: str("Campaign name"),
      status: { type: "string", enum: ["active", "paused"], description: "Default paused" },
      goal: { type: "string", enum: CREATE_GOALS, description: "Default engagement on Meta, traffic on Pinterest, TikTok and ChatGPT (traffic or awareness only). app_promotion (Meta only): an app install campaign, needs app. Not Google, LinkedIn or X (X sets it on the ad set)." },
      app: APP,
      budget: BUDGET,
      bid_strategy: { type: "string", enum: ["lowest_cost", "bid_cap", "cost_cap"], description: "Meta, only with a budget" },
      special_ad_categories: SPECIAL_AD_CATEGORIES,
      special_ad_category_countries: strArray("Meta"),
      campaign_type: { type: "string", enum: ["search", "display"], description: "Google. Default search." },
      bidding: BIDDING,
      schedule: SCHEDULE,
      targeting: TARGETING,
      network_settings: NETWORK_SETTINGS,
      eu_political_advertising: bool("Google. Default false."),
      platforms: PLATFORMS,
      validate_only: VALIDATE_ONLY,
      idempotency_key: IDEMPOTENCY_KEY,
    },
    required: ["ad_account_id", "name"],
  },
  {
    name: "ads_campaign_update",
    title: "Update Campaign",
    method: "PATCH",
    path: "/campaigns/:campaign_id",
    description:
      "Update a campaign on the ad network. Meta: name, status, budget, bid_strategy, spend_cap. Google: name, status, budget (a shared budget needs budget.shared: true), schedule, bidding. LinkedIn: name, status, budget (lifetime only), schedule. Pinterest: name, status, budget, schedule. TikTok, X: name, status. ChatGPT: name, status, budget, schedule, targeting. A field the network cannot change at this level answers 501. Changing the budget or setting status active changes what the ad account spends. Returns the campaign refetched from the network.",
    annotations: SPEND_IDEMPOTENT,
    properties: {
      campaign_id: CAMPAIGN_HASHID,
      name: str("New name"),
      status: { type: "string", enum: ["active", "paused", "archived"] },
      budget: UPDATE_BUDGET,
      bid_strategy: { type: "string", enum: ["lowest_cost", "bid_cap", "cost_cap"], description: "Meta" },
      spend_cap: num("Meta: campaign spend cap in the account currency"),
      schedule: SCHEDULE,
      targeting: { ...TARGETING, description: "ChatGPT: the campaign's locations and excluded_locations" },
      bidding: {
        ...BIDDING,
        description: "Google: change the bid strategy. Same object as at create; strategy is required and must be one the campaign's type allows.",
      },
    },
    required: ["campaign_id"],
  },
  deleteSpec(CAMPAIGN, "Stops all delivery under it."),
  ...statusSpecs(CAMPAIGN),
  {
    name: "ads_campaigns_update_statuses",
    title: "Update Campaign Statuses",
    method: "POST",
    path: "/campaigns/update_statuses",
    description:
      "Pause or activate up to 50 campaigns in one call. Activating campaigns starts spending. Returns { status, data: [{ id, ok, updated, status }] }; a failed item carries error instead.",
    annotations: SPEND_IDEMPOTENT,
    properties: {
      campaign_ids: strArray("Postproxy campaign ids (id field), up to 50"),
      status: { type: "string", enum: ["active", "paused"] },
    },
    required: ["campaign_ids", "status"],
  },
  analyticsSpec(CAMPAIGN),
  {
    name: "ads_campaign_targeting_get",
    title: "Get Campaign Targeting",
    method: "GET",
    path: "/campaigns/:campaign_id/targeting",
    description: `Get a Google Ads campaign's targeting: { locations, excluded_locations, languages, devices: [{ device, bid_modifier }], location_targeting_type }. ${GOOGLE_ONLY}`,
    annotations: READ,
    properties: { campaign_id: CAMPAIGN_HASHID },
    required: ["campaign_id"],
  },
  {
    name: "ads_campaign_targeting_update",
    title: "Update Campaign Targeting",
    method: "PATCH",
    path: "/campaigns/:campaign_id/targeting",
    description: `Change who a Google Ads campaign reaches. Each list you send replaces that list; lists you leave out stay as they are. Ids come from ads_targeting_search (type=location / language). ${GOOGLE_ONLY}`,
    annotations: SPEND_IDEMPOTENT,
    properties: {
      campaign_id: CAMPAIGN_HASHID,
      locations: strArray("Numeric location ids to target"),
      excluded_locations: strArray("Numeric location ids to exclude"),
      languages: strArray("Language ids"),
      devices: {
        type: "array",
        items: {
          type: "object",
          properties: {
            device: { type: "string", enum: ["mobile", "desktop", "tablet", "connected_tv"] },
            bid_modifier: num("0 to 10; 1 is no change"),
          },
          required: ["device", "bid_modifier"],
        },
        description: "Device bid adjustments",
      },
      location_targeting_type: { type: "string", enum: ["presence", "presence_or_interest"] },
    },
    required: ["campaign_id"],
  },
  {
    name: "ads_campaign_ad_schedule_get",
    title: "Get Campaign Ad Schedule",
    method: "GET",
    path: "/campaigns/:campaign_id/ad_schedule",
    description: `Get the hours a Google Ads campaign runs: { data: [{ day, start, end, bid_modifier }] }. An empty list means all hours. ${GOOGLE_ONLY}`,
    annotations: READ,
    properties: { campaign_id: CAMPAIGN_HASHID },
    required: ["campaign_id"],
  },
  {
    name: "ads_campaign_ad_schedule_update",
    title: "Update Campaign Ad Schedule",
    method: "PATCH",
    path: "/campaigns/:campaign_id/ad_schedule",
    description: `Replace the whole ad schedule of a Google Ads campaign. An empty schedule runs the campaign at all hours. ${GOOGLE_ONLY}`,
    annotations: SPEND_IDEMPOTENT,
    properties: {
      campaign_id: CAMPAIGN_HASHID,
      schedule: {
        type: "array",
        items: {
          type: "object",
          properties: {
            day: str("Day of week, e.g. monday"),
            start: str("HH:MM, minutes 00, 15, 30 or 45"),
            end: str("HH:MM, minutes 00, 15, 30 or 45"),
            bid_modifier: num("0.1 to 10; 1 is no change"),
          },
          required: ["day", "start", "end"],
        },
        description: "Time slots; replaces every existing slot",
      },
    },
    required: ["campaign_id", "schedule"],
  },

  // Ad sets
  {
    name: "ads_ad_sets_list",
    title: "List Ad Sets",
    method: "GET",
    path: "/ad_sets",
    description: `List ad sets across ad accounts. ${LIST_RETURNS} Each row is an ad object with kind ad_set. ${NETWORK_TERMS}`,
    annotations: READ,
    properties: { ...LIST_FILTERS, campaign_id: FILTER_CAMPAIGN_ID, include_empty: INCLUDE_EMPTY },
    required: [],
  },
  getSpec(AD_SET),
  {
    name: "ads_ad_set_create",
    title: "Create Ad Set",
    method: "POST",
    path: "/ad_sets",
    description:
      "Create an ad set in an existing campaign, with no ad in it; add ads with attach_to: { ad_set_id } in ads_ad_create / ads_post_boost. Active unless status is paused. Each network takes the ad set parameters its boost takes. Meta: budget required unless the campaign carries the budget (then it cannot be sent); targeting.locations required; goal defaults to the campaign's; in an app promotion campaign app is required too (the ad set returns it as app: { id, store_url }). Google: an ad group, with keywords, negative_keywords and bidding.max_cpc (Search) or targeting.placements / topics (Display). LinkedIn (a campaign in a campaign group): budget and targeting.locations required, goal defaults to traffic; platforms.linkedin_ads.format fixes the ad format (single_image default, video, carousel, document, text, message). Pinterest: targeting.locations required; no budget (it lives on the campaign) and no goal. TikTok: budget and targeting.locations required; the campaign's goal is used. ChatGPT (an ad group): bid_amount, bid_strategy, platforms.chatgpt_ads.context_hints; no budget or targeting (they live on the campaign); the campaign's goal is used. X (a line item): goal, daily budget, bid, schedule and targeting all live here; every ad set of a campaign shares the goal. Returns the ad set.",
    annotations: SPEND,
    properties: {
      ...ACCOUNT_SCOPE,
      campaign_id: str("Postproxy id of the campaign to put it in (id field), not its platform_id"),
      name: str("Ad set name"),
      status: { type: "string", enum: ["active", "paused"], description: "Default active" },
      goal: { type: "string", enum: CREATE_GOALS, description: "Meta, LinkedIn, X. Not Pinterest, TikTok, ChatGPT or Google. app_promotion: Meta only." },
      app: APP,
      budget: BUDGET,
      bid_strategy: BID_STRATEGY,
      bid_amount: BID_AMOUNT,
      optimization_goal: OPTIMIZATION_GOAL,
      schedule: SCHEDULE,
      targeting: TARGETING,
      placements: obj(
        "Meta manual placements: publisher_platforms, facebook_positions, instagram_positions, messenger_positions, audience_network_positions, threads_positions, device_platforms. Omit for automatic placements."
      ),
      ...DSA,
      organization_id: ORGANIZATION_ID,
      platforms: PLATFORMS,
      bidding: obj("Google: { max_cpc }, default max CPC for the ad group", { max_cpc: num("Max cost per click") }),
      keywords: KEYWORDS,
      negative_keywords: NEGATIVE_KEYWORDS,
      validate_only: VALIDATE_ONLY,
      idempotency_key: IDEMPOTENCY_KEY,
    },
    required: ["ad_account_id", "campaign_id", "name"],
  },
  {
    name: "ads_ad_set_update",
    title: "Update Ad Set",
    method: "PATCH",
    path: "/ad_sets/:ad_set_id",
    description:
      "Update an ad set on the ad network. Meta: name, status, budget, bid_amount, bid_strategy, targeting, schedule, attribution. Google ad group: name, status, bid_amount (max CPC) and, for Display, targeting { placements, topics } (replaces the kinds it names; an empty list removes that kind). Google Performance Max asset group: name, status, creative. LinkedIn: name, status, budget, bid_amount, targeting, schedule. Pinterest: name, status, bid_amount, targeting and, when the ad set holds its own budget, budget and schedule (422 for both when the campaign sets the budget). TikTok: name, status, budget, bid_amount, targeting, schedule. ChatGPT: name, status, bid_amount. X: name, status, budget, bid_amount, bid_strategy, targeting, schedule. A field the network cannot change at this level answers 501. Except on Google Display, targeting replaces the whole targeting and must include locations. Budget, bid and status changes alter what the ad account spends. Returns the ad set refetched from the network.",
    annotations: SPEND_IDEMPOTENT,
    properties: {
      ad_set_id: AD_SET_HASHID,
      name: str("New name"),
      status: { type: "string", enum: ["active", "paused", "archived"] },
      budget: UPDATE_BUDGET,
      bid_amount: num("Bid in the account currency (Google: max CPC)"),
      bid_strategy: { type: "string", enum: ["lowest_cost", "bid_cap", "cost_cap"], description: "Meta, X" },
      targeting: TARGETING,
      schedule: SCHEDULE,
      attribution: ATTRIBUTION,
      creative: obj(
        "Google Performance Max asset group: any of final_url, business_name, headlines, long_headlines, descriptions and assets. Each field sent replaces all assets of that kind and must meet the counts and lengths of ads_ad_create; fields left out stay as they are.",
        {
          final_url: str("Landing page"),
          business_name: str("Up to 25 characters"),
          headlines: strArray("3 to 15, each up to 30 characters"),
          long_headlines: strArray("1 to 5, each up to 90 characters"),
          descriptions: strArray("2 to 5, each up to 90 characters"),
          assets: ASSETS,
        }
      ),
    },
    required: ["ad_set_id"],
  },
  deleteSpec(AD_SET, "Stops all delivery under it."),
  ...statusSpecs(AD_SET),
  analyticsSpec(AD_SET),

  // Ads
  {
    name: "ads_ads_list",
    title: "List Ads",
    method: "GET",
    path: "",
    description: `List ads across ad accounts, including ones created outside Postproxy (source: platform). ${LIST_RETURNS} Each row is an ad object with kind ad, review status and lifetime metrics (Pinterest: 90-day totals). Filter by post_id or platform_post_id to find the ads promoting a post.`,
    annotations: READ,
    properties: { ...LIST_FILTERS, campaign_id: FILTER_CAMPAIGN_ID, ad_set_id: FILTER_AD_SET_ID },
    required: [],
  },
  getSpec(AD),
  {
    name: "ads_ad_create",
    title: "Create Ad",
    method: "POST",
    path: "",
    description:
      "Create an ad from your own creative, together with its campaign and ad set (or attached to existing ones via attach_to). SPENDS REAL MONEY from the ad account once approved unless status is paused: confirm budget, targeting and creative with the user first, and consider validate_only. The ad account decides the network. " +
      "Meta: needs page_id, link and either media (one image or video URL) or carousel_cards; goal defaults to traffic; headlines / bodies / descriptions add copy variants; platforms.meta_ads.placement_media shows a different image per placement; goal app_promotion with app runs an app install campaign (apps from ads_account_advertisable_applications). " +
      "Google Search (campaign_type search, default): campaign, ad group, keywords and a responsive search ad atomically; needs final_url, headlines (3-15, max 30 chars), descriptions (2-4, max 90 chars), keywords and budget. " +
      "Google Performance Max (campaign_type performance_max): needs final_url, business_name, headlines (3-15), long_headlines (1-5), descriptions (2-5), assets (marketing_images, square_marketing_images, logos) and budget; no keywords, network_settings or attach_to; returns the campaign plus asset_group_id. " +
      "Google Display (campaign_type display): needs final_url, business_name, headlines (1-5), long_headlines (exactly 1), descriptions (1-5), assets (marketing_images, square_marketing_images) and budget. " +
      "LinkedIn: publishes a post that only runs as an ad; needs budget and targeting.locations; goal defaults to traffic; the format follows what you send: media with one image or video plus link; carousel_cards (2-10 image cards); a document URL (.pdf, .ppt, .pptx, .doc, .docx) in media with headline and no link (goal engagement); or platforms.linkedin_ads.format text (headline up to 25 chars, description up to 75, link, bid_amount) or message (platforms.linkedin_ads.subject, body, link, bid_amount; the sender must be approved in Campaign Manager). " +
      "Pinterest: saves a public Pin to board_id and promotes it; needs board_id, link, budget, targeting.locations and one image URL, one video URL (waits up to a minute for processing; on 429 repeat the same request) or carousel_cards (2-5 image cards). " +
      "TikTok: needs platforms.tiktok_ads.identity_id (from ads_account_identities), budget, targeting.locations and media with one video URL, or image URLs for a carousel (then platforms.tiktok_ads.music_id is required); body is the ad text (up to 100 chars). " +
      "ChatGPT: one chat card; needs headline (3-50 chars), body (up to 100), link, media (one image URL at least 640x640, or 4-6 square images where OpenAI enabled it) and budget (on the campaign); goal traffic (default) or awareness (needs bid_amount); optional platforms.chatgpt_ads context_hints, platforms, price. " +
      "X: creates a promoted-only post and promotes it; body is the post text (up to 280); media at most one image URL; with link the image becomes a website card titled headline (else link is appended to the text); no video or carousel yet; goal traffic with a link (default), else engagement; budget is daily. " +
      `Returns the ad. Not idempotent: pass idempotency_key before retrying. ${PLAN_LIMIT} To promote an already published post use ads_post_boost.`,
    annotations: SPEND,
    properties: {
      ...ACCOUNT_SCOPE,
      ...AD_SHARED,
      goal: {
        type: "string",
        enum: CREATE_GOALS,
        description: "Default traffic (LinkedIn document ads: engagement; X without link: engagement). Pinterest has no engagement; ChatGPT only traffic or awareness. app_promotion (Meta only): an app install campaign; needs app, link defaults to app.store_url. Not Google.",
      },
      app: APP,
      page_id: str("Meta, required: Facebook Page the ad runs as"),
      instagram_account_id: str("Meta: Instagram account to show the ad from"),
      board_id: str("Pinterest, required: the board the Pin is saved to (a board placement from profiles_placements)"),
      link: str("Destination URL. Required on Meta, Pinterest, ChatGPT and for LinkedIn image / video ads; X: makes a website card (traffic). Not for LinkedIn document ads or Google (use final_url)."),
      media: strArray(
        "Media URLs. Meta, LinkedIn, Pinterest: one image or video URL (LinkedIn also one document URL). TikTok: one video URL, or several image URLs for a carousel. ChatGPT: one image (at least 640x640) or 4-6 square images. X: at most one image. Send this or carousel_cards."
      ),
      carousel_cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            media: str("Image URL (Meta: image or video)"),
            link: str("Card destination URL. Defaults to the top-level link on LinkedIn and Pinterest."),
            headline: str("Card headline"),
            description: str("Card description. Meta, Pinterest."),
          },
          required: ["media"],
        },
        description: "Carousel cards. Meta and LinkedIn: 2 to 10. Pinterest: 2 to 5. TikTok: up to 35, media only.",
      },
      headline: str("Ad headline. LinkedIn: title under the media (required for document and text ads). ChatGPT: card title, 3-50 characters, required. X: website card title."),
      body: str("Primary text. LinkedIn: post text or the message of a message ad. TikTok: ad text, up to 100 characters. ChatGPT: card body, up to 100, required. X: post text, up to 280."),
      description: str("Meta: link description. LinkedIn text ads: required, up to 75 characters."),
      bodies: strArray("Meta: primary text variants, up to 5. Not with carousel_cards or attach_to.ad_set_id."),
      attribution: ATTRIBUTION,
      placements: obj(
        "Meta manual placements: publisher_platforms, facebook_positions, instagram_positions, messenger_positions, audience_network_positions, threads_positions, device_platforms. Omit for automatic placements."
      ),
      campaign_type: {
        type: "string",
        enum: ["search", "performance_max", "display"],
        description: "Google. Default search. With attach_to the type is taken from the campaign.",
      },
      final_url: str("Google, required: landing page URL"),
      business_name: str("Google Performance Max and Display, required: up to 25 characters"),
      headlines: strArray(
        "Google, required: unique headlines, each up to 30 characters (Search and Performance Max 3 to 15, Display 1 to 5). Meta: headline variants, up to 5; Meta mixes variants and shows what performs best (not with carousel_cards or attach_to.ad_set_id)."
      ),
      long_headlines: strArray("Google Performance Max (1 to 5) and Display (exactly 1), required: each up to 90 characters"),
      descriptions: strArray(
        "Google, required: unique descriptions, each up to 90 characters (Search 2 to 4, Performance Max 2 to 5, Display 1 to 5). Meta: link description variants, up to 5."
      ),
      assets: ASSETS,
      path1: str("Google Search: display path, up to 15 characters"),
      path2: str("Google Search: second display path, up to 15 characters; needs path1"),
      keywords: KEYWORDS,
      negative_keywords: NEGATIVE_KEYWORDS,
      bidding: BIDDING,
      network_settings: NETWORK_SETTINGS,
    },
    required: ["ad_account_id"],
  },
  {
    name: "ads_ad_update",
    title: "Update Ad",
    method: "PATCH",
    path: "/:ad_id",
    description:
      "Update an ad on the ad network. Meta: name, status, creative; budget, bid_amount, targeting and schedule are applied to the ad's ad set (an ad whose budget lives on its campaign answers 422 for budget: update the campaign). Google: status and creative (responsive search ad: headlines, descriptions, final_url, path1, path2; responsive display ad: headlines, long_headlines, descriptions, business_name, final_url). ChatGPT: name, status, creative (headline, body, link, media; goes back into review). X: nothing (501; pause the ad set or delete the ad). Pinterest: name, status, creative (link only). TikTok: name, status, creative (body only). LinkedIn: name and status; change budget, bid or targeting on the ad set or campaign instead. A field the network cannot change at this level answers 501. targeting replaces the whole targeting and must include locations. Budget, bid and status changes alter what the ad account spends. Returns the ad refetched from the network.",
    annotations: SPEND_IDEMPOTENT,
    properties: {
      ad_id: AD_HASHID,
      name: str("New name"),
      status: { type: "string", enum: ["active", "paused", "archived"] },
      budget: UPDATE_BUDGET,
      bid_amount: num("Bid in the account currency"),
      targeting: TARGETING,
      schedule: SCHEDULE,
      creative: obj(
        "Pinterest: link (the destination URL). TikTok: body (the ad text, max 100 characters). Google responsive display ad: any of headlines (1 to 5), long_headlines (one), descriptions (1 to 5), business_name, final_url; images cannot be changed. Google responsive search ad: any of headlines (3 to 15, max 30 characters each), descriptions (2 to 4, max 90 characters each), final_url, path1, path2; a list that is sent replaces the whole list, so send the existing entries plus the new ones; the ad keeps its id and metrics and goes back into review. ChatGPT: any of headline, body, link, media; the ad goes back into review. Meta, for ads created with ads_ad_create: any of headline, body, description, link, media (one image URL), thumbnail_url, carousel_cards, call_to_action { type, link } and, on an ad created with copy variants, headlines, bodies, descriptions. Fields left out keep their value. Meta creates a new creative and points the ad at it, so creative.id changes and the ad goes back into review. Not possible: a boosted post (501; edit the post), replacing a video (501), adding variants to an ad created without them (422)."
      ),
    },
    required: ["ad_id"],
  },
  deleteSpec(AD, "Its ad set and campaign are deleted too when Postproxy created them and nothing else is left in them."),
  ...statusSpecs(AD),
  analyticsSpec(AD),
  {
    name: "ads_ad_review",
    title: "Get Ad Review Status",
    method: "GET",
    path: "/:ad_id/review",
    description:
      "Refetch an ad and return its review state: { id, platform_id, status, platform_status, review: { status, reasons }, issues }. review.status is pending, approved or rejected (Google also approved_limited, with policy_topics). Use it to see why an ad is not delivering.",
    annotations: READ,
    properties: { ad_id: AD_HASHID },
    required: ["ad_id"],
  },
  {
    name: "ads_ad_preview",
    title: "Preview Ad",
    method: "GET",
    path: "/:ad_id/preview",
    description: `Render an ad as it appears in a placement. Returns { id, platform_id, previews: [{ format, body }] } where body is the network's iframe HTML. Meta, Pinterest (one preview with format PIN and a url kept for 7 days), ChatGPT (format CHAT_CARD, the card's HTML) and X (format TWEET); other networks answer 501.`,
    annotations: READ,
    properties: {
      ad_id: AD_HASHID,
      formats: {
        type: "array",
        items: {
          type: "string",
          enum: [
            "DESKTOP_FEED_STANDARD",
            "MOBILE_FEED_STANDARD",
            "INSTAGRAM_STANDARD",
            "INSTAGRAM_STORY",
            "INSTAGRAM_REELS",
            "FACEBOOK_STORY_MOBILE",
            "FACEBOOK_REELS_MOBILE",
            "RIGHT_COLUMN_STANDARD",
            "CHAT_CARD",
            "TWEET",
          ],
        },
        description: "Meta: placements to render. Default DESKTOP_FEED_STANDARD. ChatGPT: CHAT_CARD. X: TWEET.",
      },
    },
    required: ["ad_id"],
  },

  // Boost
  {
    name: "ads_post_boost",
    title: "Boost Post",
    method: "POST",
    path: "/boost_post",
    description:
      "Turn a published post into a paid ad. Creates the campaign, ad set and ad in one call (or attaches to existing ones via attach_to) and returns the ad. SPENDS REAL MONEY from the ad account once approved unless status is paused: confirm the budget and targeting with the user first, and consider validate_only. Needs ad_account_id, a budget (unless attach_to says otherwise) and either post_id (a Postproxy post) or platform_post_id. The ad account decides the network. " +
      "Meta: Facebook or Instagram posts; platform_post_id needs platform. An Instagram post can be boosted whichever way its profile was connected, provided the ads connection manages the Facebook Page linked to that Instagram account (422 otherwise); goal traffic is not available for Instagram. " +
      "LinkedIn: only posts published as a Page, with one image, a link, text, a video or a document (multi-image posts and polls answer 422); platform_post_id is a urn:li:share or urn:li:ugcPost URN; needs targeting.locations; no age range, call_to_action, tracking, special_ad_categories or DSA fields. " +
      "Pinterest: promotes a Pin (platform_post_id is the Pin id); goal traffic (default), awareness or video_views; needs targeting.locations; the budget is set on the campaign. " +
      "TikTok: a Spark Ad; goal video_views (default), traffic (needs call_to_action.link), awareness or engagement; needs targeting.locations. The TikTok account that owns the post is taken from platforms.tiktok_ads.auth_code, then identity_id, then the accounts linked to the ad account; failing those, a post published through a TikTok Business profile on Postproxy is authorized automatically (for platforms.tiktok_ads.authorization_days). Otherwise 422 lists the linked accounts. " +
      "X: promotes a post (post_id of a post published to X through Postproxy, or platform_post_id the numeric post id); goal engagement (default), traffic, awareness or video_views (the post must fit the goal); daily budget only. " +
      `Google Ads and ChatGPT Ads cannot boost posts (501). Not idempotent: pass idempotency_key before retrying. ${PLAN_LIMIT}`,
    annotations: SPEND,
    properties: {
      ...ACCOUNT_SCOPE,
      post_id: str("Postproxy post hashid of a post published to the ad account's network. Send this or platform_post_id."),
      platform_post_id: str(
        "The network's post id, for a post not published through Postproxy. Meta: needs platform. LinkedIn: a urn:li:share or urn:li:ugcPost URN. Pinterest: a Pin id. TikTok: a post id. X: the numeric post id."
      ),
      platform: {
        type: "string",
        enum: ["facebook", "instagram"],
        description: "Meta: required with platform_post_id. With post_id, picks the placement when the post went to both.",
      },
      post_profile_id: str("Profile hashid that picks one placement of the post when several can be boosted"),
      page_id: str("Meta: Facebook Page id. Needed with platform_post_id when the id does not contain it."),
      instagram_account_id: str("Meta: Instagram account id. Required with an Instagram platform_post_id."),
      goal: {
        type: "string",
        enum: GOALS,
        description:
          "Default engagement on Meta and LinkedIn, traffic on Pinterest (which has no engagement), video_views on TikTok, engagement on X. On Meta, traffic is not available for Instagram and is required for a link button. app_promotion is not available for boosts (use ads_ad_create).",
      },
      ...AD_SHARED,
    },
    required: ["ad_account_id"],
  },

  {
    name: "ads_ad_import",
    title: "Import Ad by Network Id",
    method: "POST",
    path: "/import_ad_from_platform",
    description: `Fetch an ad that was left out of the sync (objects that are not live and have not changed in 90 days are skipped) and store it, together with its campaign and ad set when they are not imported yet. Takes the network's own ad id, as returned in ads_insights rows with id null. ${AD_OBJECT} An ad that is already imported is returned as stored, without a call to the network. 404 when the network has no such ad in that ad account. The imported ad is kept in sync from then on, and the next sync brings in the rest of its campaign.`,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    properties: {
      ...ACCOUNT_SCOPE,
      platform_id: str("The network's id of the ad (platform_id), as returned in insights rows"),
    },
    required: ["ad_account_id", "platform_id"],
  },

  // Reporting
  {
    name: "ads_alerts",
    title: "List Ads Alerts",
    method: "GET",
    path: "/alerts",
    description:
      "What needs attention across the ads, computed from synced data (no network call, as fresh as the last sync). Returns { total, page, per_page, data: [{ id, type, severity, message, platform, profile_id, ad_account_id, platform_ad_account_id, object_kind, object_id, platform_object_id, object_name }] }. Types: connection_lost (error; the ads profile needs reconnecting; object_kind profile, ad_account_id null), ad_account_status (error; restricted or disabled), ad_account_<check> (warning; another health check fails, such as ad_account_payment or ad_account_spend_cap), sync_failing (warning; the last background sync failed), ad_rejected (error; message carries the network's review reasons), delivery_issue (error; a campaign, ad set or ad has status error). id is stable for the same problem on the same object and the alert disappears when its cause does. Closed ad accounts raise no alerts; at most 500 ad-level alerts, most recently changed first.",
    annotations: READ,
    properties: {
      ad_account_id: str("Only alerts of this ad account (Postproxy id from ads_accounts_list)"),
      profile_id: str("Only alerts of this ads profile (hashid)"),
      platform: PLATFORM_FILTER,
      page: num("Page number, 1-based (default 1)"),
      per_page: num("Page size (default 25, max 100)"),
    },
    required: [],
  },
  {
    name: "ads_tree",
    title: "Get Ads Tree",
    method: "GET",
    path: "/tree",
    description:
      "Campaigns with their ad sets and ads nested (data[].ad_sets[].ads[]), from the last background sync. The quickest way to see an account's whole structure. Takes the list filters (applied to campaigns) plus depth. Paginated by campaign: { total, page, per_page, data }.",
    annotations: READ,
    properties: {
      ...LIST_FILTERS,
      depth: { type: "string", enum: ["campaign", "ad_set", "ad"], description: "How deep to nest. Default ad." },
    },
    required: [],
  },
  {
    name: "ads_insights",
    title: "Get Ads Insights",
    method: "GET",
    path: "/insights",
    description:
      "One live performance report across many objects of an ad account: one row per object per day. Send either ids (Postproxy ids of that level, same ad account) or ad_account_id (every object of that level). Returns { level, platform, ad_account_id, platform_ad_account_id, currency, range, totals: { spend, impressions, clicks }, data: [{ id, date, platform_id, ...metrics }], unsupported_breakdowns, next_page_token, cached }; a row's id is null for an object that is not imported; totals cover the returned page. LinkedIn takes at most 2 breakdowns, is not paginated and, below account level, needs ids (at most 10) with breakdowns. Pinterest, TikTok and ChatGPT take one breakdown per request; X offers none. For a single object use the *_analytics tools.",
    annotations: READ,
    properties: {
      level: { type: "string", enum: ["account", "campaign", "ad_set", "ad"], description: "What each row is" },
      ids: strArray("Up to 50 Postproxy ids (id field) of that level, all in one ad account. Not with level=account."),
      ad_account_id: str("Postproxy id of the ad account, to report on every object of that level. Send this or ids."),
      ...DATE_RANGE,
      metrics: strArray("Subset of metric names to return (spend, impressions, reach, clicks, ctr, cpc, cpm, conversions, roas, ...). Default: all."),
      breakdowns: BREAKDOWNS_PROP,
      page_token: str("From a previous response's next_page_token"),
    },
    required: ["level"],
  },

  // Targeting lookups
  {
    name: "ads_targeting_search",
    title: "Search Ad Targeting",
    method: "GET",
    path: "/search_targeting",
    description:
      "Look up targeting options on the ad network of an ads profile and get the ids to use in targeting: interests, behaviors, languages, and location keys (the key of a region or city on Meta, a numeric location id on Google, a URN on LinkedIn). Ids are network-specific, so search on the profile the ad will run on. Returns { data: [{ id, name, type, path, audience_size_lower, audience_size_upper, country_code, region, region_id, supports_region, supports_city }], next_page_token, cached }. Types per network: Meta interest, interest_suggestion, behavior, income, industry, location, language, work_position, work_employer. Google location, language, topic (Display). LinkedIn location, skill, work_position, work_employer, interest (need q), industry (q optional), language, job_function, seniority, company_size, behavior (full list; q filters). Pinterest and TikTok location, interest, language (full list; q filters). ChatGPT location only (regions and markets; countries need no search, send ISO codes). X location, interest, language.",
    annotations: READ,
    properties: {
      profile_id: PROFILE_ID,
      type: {
        type: "string",
        enum: [
          "interest",
          "interest_suggestion",
          "behavior",
          "income",
          "industry",
          "location",
          "language",
          "work_position",
          "work_employer",
          "topic",
          "skill",
          "job_function",
          "seniority",
          "company_size",
        ],
        description: "What to search. For interest_suggestion, q is an interest name to get related ones.",
      },
      q: str("Search text. Optional for behavior, income, industry (lists all) and for location with location_type=region."),
      location_type: {
        type: "string",
        enum: ["country", "country_group", "region", "city", "subcity", "neighborhood", "zip", "metro", "postal_code"],
        description:
          "Narrow a location search. Google: country, region, city, zip, metro. Pinterest: country (default), region, metro. TikTok: country (default), region, city. ChatGPT: narrows regions / markets. X: country, region, metro, city, postal_code. Not used by LinkedIn.",
      },
      country_code: str("ISO country code, to narrow a location search"),
      region_id: str("Region id, to narrow a location search"),
      limit: num("Default 25, max 100"),
    },
    required: ["type"],
  },
  {
    name: "ads_targeting_browse",
    title: "Browse Ad Targeting",
    method: "GET",
    path: "/browse_targeting",
    description: `The network's full detailed-targeting catalog for an ad account, in the same row shape as ads_targeting_search. Large; prefer ads_targeting_search when you know what you are looking for. ${META_ONLY}`,
    annotations: READ,
    properties: ACCOUNT_SCOPE,
    required: ["ad_account_id"],
  },
  {
    name: "ads_dsa_recommendations",
    title: "Get DSA Recommendations",
    method: "GET",
    path: "/dsa_recommendations",
    description: `Suggested values for dsa_beneficiary / dsa_payor (required for ads shown in the EU): { data: ["Acme Inc"], count, cached }. ${META_ONLY}`,
    annotations: READ,
    properties: ACCOUNT_SCOPE,
    required: ["ad_account_id"],
  },

  // Google keywords
  {
    name: "ads_keywords_list",
    title: "List Keywords",
    method: "GET",
    path: "/keywords",
    description: `List the keywords of an ad account. Google: with metrics over a date range, { data: [{ id, text, match_type, status, bid, quality_score, campaign_id, platform_campaign_id, ad_set_id, platform_ad_set_id, review, metrics }], range }; a keyword id is the network's <ad group id>~<criterion id>. Pinterest: needs ad_set_id or campaign_id; rows are { id, text, match_type, status, level, ad_set_id, platform_ad_set_id } without metrics (use the keyword breakdown in analytics for performance). ${KEYWORD_NETWORKS}`,
    annotations: READ,
    properties: {
      ...ACCOUNT_SCOPE,
      campaign_id: str("Only keywords of this campaign (Postproxy id)"),
      ad_set_id: str("Only keywords of this ad set (Postproxy id)"),
      status: { type: "string", enum: ["active", "paused"] },
      ...DATE_RANGE,
    },
    required: ["ad_account_id"],
  },
  {
    name: "ads_keywords_create",
    title: "Add Keywords",
    method: "POST",
    path: "/keywords",
    description: `Add keywords to an ad set (a Google ad group or Pinterest ad group). New keywords start matching searches and spending right away when the ad set is active. Pinterest keywords take no bid. Returns { data: [{ id }] }. ${KEYWORD_NETWORKS}`,
    annotations: SPEND,
    properties: {
      ...ACCOUNT_SCOPE,
      ad_set_id: str("Postproxy id of the ad set (ad group)"),
      keywords: KEYWORDS,
    },
    required: ["ad_account_id", "ad_set_id", "keywords"],
  },
  {
    name: "ads_keyword_update",
    title: "Update Keyword",
    method: "PATCH",
    path: "/keywords/:keyword_id",
    description: `Pause or activate a Google Ads keyword and / or change its max CPC bid. Returns { id, updated, status, bid }. ${GOOGLE_ONLY} (There is nothing to change on a Pinterest keyword.)`,
    annotations: SPEND_IDEMPOTENT,
    properties: {
      keyword_id: str("Keyword id from ads_keywords_list (Google: <ad group id>~<criterion id>)"),
      ...ACCOUNT_SCOPE,
      status: { type: "string", enum: ["active", "paused"] },
      bid: num("Max CPC in the account currency"),
    },
    required: ["keyword_id", "ad_account_id"],
  },
  {
    name: "ads_keyword_delete",
    title: "Remove Keyword",
    method: "DELETE",
    path: "/keywords/:keyword_id",
    description: `Remove a keyword from an ad set (Pinterest archives it). Returns { deleted, id }. ${KEYWORD_NETWORKS}`,
    annotations: SPEND_IDEMPOTENT,
    properties: {
      keyword_id: str("Keyword id from ads_keywords_list (Google: <ad group id>~<criterion id>)"),
      ...ACCOUNT_SCOPE,
    },
    required: ["keyword_id", "ad_account_id"],
  },
  {
    name: "ads_negative_keywords_list",
    title: "List Negative Keywords",
    method: "GET",
    path: "/negative_keywords",
    description: `List negative keywords of a campaign (campaign_id) or ad set (ad_set_id). Returns { data: [{ id, level, text, match_type, campaign_id, ad_set_id }] }. ${KEYWORD_NETWORKS}`,
    annotations: READ,
    properties: {
      ...ACCOUNT_SCOPE,
      campaign_id: str("Postproxy id of the campaign, for campaign-level negatives. Send this or ad_set_id."),
      ad_set_id: str("Postproxy id of the ad set, for ad-set-level negatives"),
    },
    required: ["ad_account_id"],
  },
  {
    name: "ads_negative_keywords_create",
    title: "Add Negative Keywords",
    method: "POST",
    path: "/negative_keywords",
    description: `Add negative keywords to a campaign (campaign_id) or ad set (ad_set_id), so ads stop showing for those searches. Returns { data: [{ id }] }. ${KEYWORD_NETWORKS}`,
    annotations: SPEND,
    properties: {
      ...ACCOUNT_SCOPE,
      campaign_id: str("Postproxy id of the campaign. Send this or ad_set_id."),
      ad_set_id: str("Postproxy id of the ad set"),
      keywords: NEGATIVE_KEYWORDS,
    },
    required: ["ad_account_id", "keywords"],
  },
  {
    name: "ads_negative_keyword_delete",
    title: "Remove Negative Keyword",
    method: "DELETE",
    path: "/negative_keywords/:negative_keyword_id",
    description: `Remove a negative keyword, so ads can show for that search again (Pinterest archives it). ${KEYWORD_NETWORKS}`,
    annotations: SPEND_IDEMPOTENT,
    properties: {
      negative_keyword_id: str(
        "Id from ads_negative_keywords_list (Google: campaign~<campaign id>~<criterion id> or ad_set~<ad group id>~<criterion id>)"
      ),
      ...ACCOUNT_SCOPE,
    },
    required: ["negative_keyword_id", "ad_account_id"],
  },

  // Google search terms and Keyword Planner
  {
    name: "ads_search_terms_list",
    title: "List Search Terms",
    method: "GET",
    path: "/search_terms",
    description: `What people actually searched for before seeing a Google ad, with metrics: top 1000 by impressions. Returns { data: [{ term, status, campaign_id, platform_campaign_id, ad_set_id, platform_ad_set_id, metrics }] }. Use it to find new keywords and negative keywords. ${GOOGLE_ONLY}`,
    annotations: READ,
    properties: {
      ...ACCOUNT_SCOPE,
      campaign_id: str("Only this campaign (Postproxy id)"),
      ad_set_id: str("Only this ad group (Postproxy id)"),
      ...DATE_RANGE,
    },
    required: ["ad_account_id"],
  },
  {
    name: "ads_keyword_ideas_generate",
    title: "Generate Keyword Ideas",
    method: "POST",
    path: "/generate_keyword_ideas",
    description: `Google Keyword Planner: keyword ideas from seed keywords and / or a URL. Returns up to 100 rows { text, avg_monthly_searches, competition, competition_index, low_bid, high_bid }. Creates nothing. ${GOOGLE_ONLY}`,
    annotations: READ_OPEN,
    properties: {
      ...ACCOUNT_SCOPE,
      keywords: strArray("Seed keywords, up to 20. Send this and / or url."),
      url: str("Page to derive ideas from"),
      locations: strArray("Numeric location ids from ads_targeting_search"),
      language: str("Language id from ads_targeting_search (type=language)"),
    },
    required: ["ad_account_id"],
  },
  {
    name: "ads_keyword_historical_metrics",
    title: "Get Keyword Historical Metrics",
    method: "POST",
    path: "/keyword_historical_metrics",
    description: `Google Keyword Planner: search volume and bid ranges for specific keywords. Returns { text, avg_monthly_searches, competition, competition_index, low_bid, high_bid, monthly_searches: [{ year, month, searches }] } per keyword. Creates nothing. ${GOOGLE_ONLY}`,
    annotations: READ_OPEN,
    properties: {
      ...ACCOUNT_SCOPE,
      keywords: strArray("Keywords to look up, up to 20"),
      locations: strArray("Numeric location ids from ads_targeting_search"),
      language: str("Language id from ads_targeting_search (type=language)"),
    },
    required: ["ad_account_id", "keywords"],
  },
];

// ─── Exports ──────────────────────────────────────────────────────────

export const ADS_TOOL_DEFINITIONS = SPECS.map((spec) => ({
  name: spec.name,
  description: spec.description,
  annotations: { title: spec.title, ...spec.annotations },
  inputSchema: {
    type: "object" as const,
    properties: { ...spec.properties, profile_group_id: PROFILE_GROUP_ID },
    required: spec.required,
  },
}));

const ROUTES = new Map(SPECS.map((spec) => [spec.name, spec]));

export function isAdsTool(name: string): boolean {
  return ROUTES.has(name);
}

export interface AdsRequest {
  method: Method;
  /** Path relative to the API base, query string included. */
  path: string;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
}

const isBlank = (value: unknown) => value === undefined || value === null || value === "";

/**
 * Turn a tool call into the HTTP request it stands for.
 *
 * Path arguments fill the template, profile_group_id always travels in the
 * query, idempotency_key becomes a header, and the rest is the query string
 * (GET, DELETE) or the JSON body (POST, PATCH). Throws a plain Error naming
 * the first missing required argument.
 */
export function buildAdsRequest(name: string, rawArgs: Record<string, unknown> | undefined): AdsRequest {
  const spec = ROUTES.get(name);
  if (!spec) throw new Error(`Unknown ads tool: ${name}`);

  const args: Record<string, unknown> = { ...(rawArgs ?? {}) };
  for (const key of spec.required) {
    if (isBlank(args[key])) throw new Error(`${key} is required`);
  }

  const path = spec.path.replace(/:([a-z_]+)/g, (_match, key: string) => {
    const value = args[key];
    delete args[key];
    return encodeURIComponent(String(value));
  });

  const query = new URLSearchParams();
  const addQuery = (key: string, value: unknown) => {
    if (isBlank(value)) return;
    if (Array.isArray(value)) {
      if (value.length > 0) query.append(key, value.join(","));
    } else {
      query.append(key, String(value));
    }
  };

  addQuery("profile_group_id", args.profile_group_id);
  delete args.profile_group_id;

  const request: AdsRequest = { method: spec.method, path: "" };

  if (!isBlank(args.idempotency_key)) {
    request.headers = { "Idempotency-Key": String(args.idempotency_key) };
  }
  delete args.idempotency_key;

  if (spec.method === "GET" || spec.method === "DELETE") {
    for (const [key, value] of Object.entries(args)) addQuery(key, value);
  } else {
    request.body = args;
  }

  const qs = query.toString();
  request.path = `/ads${path}${qs ? `?${qs}` : ""}`;
  return request;
}
