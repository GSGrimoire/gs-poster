/**
 * One place for what each platform accepts, so the editor's live checks and
 * the server's save and approval checks agree. Hard limits block; display
 * guidance only warns. Display guidance describes how a feed tends to show a
 * picture; it is not a provider acceptance range and never blocks a save.
 *
 * Adding a platform means a new entry here plus its adapter. Instagram is
 * here for preparation only (feed carousel, crop or pad); it has no
 * publishing adapter and no media hosting yet, see the 1 November review.
 */
import { BSKY_IMAGE_COUNT, BSKY_TEXT_LIMIT } from "./bluesky.ts";
import { MAX_IMAGES } from "./validate.ts";
import { INSTAGRAM_CAPTION_MAX, INSTAGRAM_HASHTAG_MAX, INSTAGRAM_MAX_ITEMS } from "./instagram.ts";
import { THREADS_TEXT_MAX } from "./db.ts";

export type PlatformId = "facebook" | "bluesky" | "tiktok" | "instagram" | "threads";

export interface AspectGuide {
  /** Width / height bounds a single photo shows uncropped in the feed. */
  min: number;
  max: number;
  /** Shown to the editor, e.g. "1:1 to 4:5". */
  label: string;
  /** What happens outside the bounds, in plain words. */
  outside: string;
}

export interface PlatformRules {
  id: PlatformId;
  label: string;
  /** Caption limits by format. */
  caption: { photo: number; video: number; text: number };
  /** Bluesky counts grapheme clusters; others count UTF-16 code units. */
  graphemes: boolean;
  maxPhotos: number;
  /** A text-only post is allowed. */
  textOnly: boolean;
  /** Photos and a video in one post. False everywhere today. */
  mixPhotoVideo: boolean;
  /** Every photo and video needs a description. */
  altRequired: boolean;
  aspect: AspectGuide;
  /** One line describing how the platform delivers the post. */
  delivery: string;
  /** Hashtag cap, when the platform has one. */
  maxHashtags?: number;
  /** Every photo is fitted to one frame by crop or pad, so shape is never a note. */
  framed?: boolean;
}

export const TIKTOK_PHOTO_MAX = 35;
export const TIKTOK_CAPTION_VIDEO = 2200;
export const TIKTOK_CAPTION_PHOTO = 4000;
export const FACEBOOK_CAPTION_MAX = 63_206;

export const PLATFORMS: Record<PlatformId, PlatformRules> = {
  facebook: {
    id: "facebook", label: "Facebook",
    caption: { photo: FACEBOOK_CAPTION_MAX, video: FACEBOOK_CAPTION_MAX, text: FACEBOOK_CAPTION_MAX },
    graphemes: false, maxPhotos: MAX_IMAGES, textOnly: true, mixPhotoVideo: false, altRequired: false,
    aspect: { min: 0.8, max: 1.91, label: "4:5 to 1.91:1",
      outside: "Facebook crops taller or wider photos in the feed. Several photos show as a cropped collage." },
    delivery: "Posts or schedules on the Page when you approve.",
  },
  bluesky: {
    id: "bluesky", label: "Bluesky",
    caption: { photo: BSKY_TEXT_LIMIT, video: BSKY_TEXT_LIMIT, text: BSKY_TEXT_LIMIT },
    graphemes: true, maxPhotos: BSKY_IMAGE_COUNT, textOnly: true, mixPhotoVideo: false, altRequired: true,
    aspect: { min: 0.5, max: 2, label: "1:2 to 2:1",
      outside: "Bluesky letterboxes extreme shapes. Two to four photos show as a cropped grid." },
    delivery: "Posts when you approve, or at the scheduled time.",
  },
  tiktok: {
    id: "tiktok", label: "TikTok",
    caption: { photo: TIKTOK_CAPTION_PHOTO, video: TIKTOK_CAPTION_VIDEO, text: 0 },
    graphemes: false, maxPhotos: TIKTOK_PHOTO_MAX, textOnly: false, mixPhotoVideo: false, altRequired: false,
    aspect: { min: 0.5, max: 0.6, label: "9:16",
      outside: "TikTok shows other shapes full width with bars above and below." },
    delivery: "Inbox: sent on approval, you add sound and post in the app. Direct Post: private at the set time, flip to Everyone in TikTok.",
  },
  instagram: {
    id: "instagram", label: "Instagram",
    caption: { photo: INSTAGRAM_CAPTION_MAX, video: INSTAGRAM_CAPTION_MAX, text: 0 },
    graphemes: false, maxPhotos: INSTAGRAM_MAX_ITEMS, textOnly: false, mixPhotoVideo: false, altRequired: false,
    aspect: { min: 0.8, max: 1.91, label: "4:5 to 1.91:1",
      outside: "Each photo is cropped or padded to the frame you choose." },
    delivery: "Once Instagram is connected, approve it with your PIN and GS Poster posts it at the set time. Until then, download the prepared photos or the original Reel MP4 and post in Instagram yourself.",
    maxHashtags: INSTAGRAM_HASHTAG_MAX, framed: true,
  },
  threads: {
    id: "threads", label: "Threads",
    caption: { photo: THREADS_TEXT_MAX, video: THREADS_TEXT_MAX, text: THREADS_TEXT_MAX },
    graphemes: false, maxPhotos: 20, textOnly: true, mixPhotoVideo: false, altRequired: false,
    aspect: { min: 0.1, max: 10, label: "up to 10:1",
      outside: "Threads shows most shapes; very tall or wide photos are cropped in the feed." },
    delivery: "Once Threads is connected, approve it with your PIN and GS Poster posts it at the set time, using the Instagram or Facebook photos you pick.",
  },
};

export const PLATFORM_ORDER: PlatformId[] = ["facebook", "instagram", "threads", "bluesky", "tiktok"];

/** Which caption limit applies for the media a target carries. */
export function captionLimit(id: PlatformId, media: { photos: number; video: boolean }): number {
  const r = PLATFORMS[id].caption;
  return media.video ? r.video : media.photos ? r.photo : r.text;
}

export interface TargetState {
  id: PlatformId;
  captionLength: number;
  photos: number;
  video: boolean;
  /** Descriptions missing, counted only when the platform requires them. */
  missingAlt: number;
  /** GS Poster requires a public title for a TikTok photo carousel. */
  missingTitle?: boolean;
  /** Width / height of each photo, when known. */
  ratios?: number[];
  hashtags?: number;
}

export type TargetField = "caption" | "description" | "title" | "gallery" | "upload";
export interface TargetFinding { message: string; level: "e" | "w"; field: TargetField }
export interface TargetCheck { errors: string[]; warnings: string[]; findings: TargetFinding[] }
export const STUDIO_CAPTION_IDS: Record<PlatformId, string> = {
  facebook: "ed-message", bluesky: "ed-bs", tiktok: "ed-tiktok", instagram: "ed-ig", threads: "ed-th",
};

/**
 * Check one target against its rules. Pure, so the server and the browser
 * script (which receives PLATFORMS as JSON and mirrors this function) agree.
 */
export function checkTarget(t: TargetState): TargetCheck {
  const r = PLATFORMS[t.id];
  const findings: TargetFinding[] = [];
  const error = (field: TargetField, message: string) => findings.push({ message, level: "e", field });
  const warn = (field: TargetField, message: string) => findings.push({ message, level: "w", field });
  const limit = captionLimit(t.id, t);
  if (t.photos && t.video && !r.mixPhotoVideo) error("gallery", "Photos and a video cannot go in the same post.");
  if (t.photos > r.maxPhotos) error("gallery", `${t.photos} photos; ${r.label} allows ${r.maxPhotos}.`);
  if (!t.photos && !t.video && !r.textOnly) error("upload", `${r.label} needs photos or a video.`);
  if (limit && t.captionLength > limit) error("caption", `Caption is ${t.captionLength} characters; ${r.label} allows ${limit}.`);
  if (r.altRequired && t.missingAlt) error("description", `${t.missingAlt} ${t.missingAlt === 1 ? "description is" : "descriptions are"} missing.`);
  if (t.id === "tiktok" && t.photos > 0 && t.missingTitle) error("title", "Enter a public TikTok carousel title.");
  if (r.maxHashtags && (t.hashtags ?? 0) > r.maxHashtags) error("caption", `${t.hashtags} hashtags; ${r.label} allows ${r.maxHashtags}.`);
  if (!t.captionLength && t.id !== "tiktok") warn("caption", "Caption is empty.");
  const off = r.framed ? 0 : (t.ratios ?? []).filter((x) => x < r.aspect.min - 0.01 || x > r.aspect.max + 0.01).length;
  if (off) warn("gallery", `${off} ${off === 1 ? "photo is" : "photos are"} outside ${r.aspect.label}. ${r.aspect.outside}`);
  return {
    errors: findings.filter(f => f.level === "e").map(f => f.message),
    warnings: findings.filter(f => f.level === "w").map(f => f.message),
    findings,
  };
}

/** Rules as JSON for the browser, safe inside an HTML attribute after esc(). */
export function platformRulesJson(): string {
  return JSON.stringify(PLATFORMS);
}
