/**
 * Posts, audit log and PIN attempts, in D1. D1 is strongly consistent, so the
 * draft → publishing claim below is atomic and a double-tap on Approve cannot
 * post twice.
 */

export interface BlueskyDraft {
  caption: string;
  images: Array<{ url: string; alt: string }>;
  video?: { url: string; alt: string } | null;
  patreon: { url: string; title: string; description: string } | null;
}

export type BlueskyStatus = "draft" | "scheduled" | "publishing" | "published" | "failed" | "cancelled";
export interface BlueskyTarget extends BlueskyDraft {
  status: BlueskyStatus;
  uri: string | null;
  cid: string | null;
  card_uri: string | null;
  permalink: string | null;
  error: string | null;
}

export type PostStatus =
  | "draft" // waiting for Gus
  | "rejected" // Gus said no; Claude can revise it back to draft
  | "publishing" // claimed by an approval, talking to Facebook
  | "scheduled" // on Facebook's schedule
  | "published"
  | "failed"
  | "cancelled";

import { defaultItem, INSTAGRAM_MAX_ITEMS, type InstagramDraft } from "./instagram.ts";
import { readGroupSuggestions, writeGroupSuggestions, type GroupSuggestions } from "./group-suggestions.ts";

export interface Post {
  id: string;
  created_at: string;
  updated_at: string;
  status: PostStatus;
  label: string | null;
  release: string | null;
  message: string;
  /** Optional TikTok-specific description; falls back to the general caption. */
  tiktok_caption: string | null;
  /** Public TikTok carousel title, distinct from the internal post name. */
  tiktok_title: string | null;
  /** Draft preference: ask TikTok to add recommended music to a photo carousel on Direct Post. */
  tiktok_auto_music?: boolean;
  /** How TikTok gets this draft: inbox (default) or scheduled Direct Post. */
  tiktok_mode?: TikTokMode;
  link: string | null;
  images: string[];
  /** Null means a legacy shared gallery; [] means explicitly independent TikTok media. */
  tiktok_images: string[] | null;
  tiktok_video: string | null;
  /** Facebook video URL or private upload reference, mutually exclusive with photos. */
  video: string | null;
  scheduled_at: string | null;
  fb_post_id: string | null;
  permalink: string | null;
  note: string | null;
  error: string | null;
  created_by: string | null;
  approved_at: string | null;
  facebook_enabled: boolean;
  /** TikTok target selected; mode decides inbox transfer or scheduled Direct Post. */
  tiktok_enabled?: boolean;
  bluesky: BlueskyTarget | null;
  /** Retained editing data for a disabled target. Never published. */
  bluesky_paused?: BlueskyDraft | null;
  /** Instagram feed target. Only a PIN approval can queue it (instagram-publish.ts). */
  instagram: InstagramDraft | null;
  instagram_paused?: InstagramDraft | null;
  /** When the owner first pressed Open in X. Nothing is sent to X by GS Poster. */
  x_opened_at?: string | null;
  /** Threads target. Only a PIN approval can queue it (threads-publish.ts). */
  threads?: ThreadsDraft | null;
  threads_paused?: ThreadsDraft | null;
  /** Notes for Gus: groups and subreddits to share in by hand. Never published. */
  group_suggestions: GroupSuggestions | null;
}

/** Which of the post's photos a Threads post carries. Threads has no media of its own. */
export const THREADS_MEDIA = ["none", "instagram", "facebook"] as const;
export type ThreadsMedia = typeof THREADS_MEDIA[number];
export const THREADS_TEXT_MAX = 500;
export interface ThreadsDraft {
  caption: string;
  media: ThreadsMedia;
}

export const TIKTOK_MODES = ["inbox", "direct"] as const;
export type TikTokMode = typeof TIKTOK_MODES[number];

export interface Row extends Omit<Post, "images" | "tiktok_images" | "facebook_enabled" | "tiktok_enabled" | "tiktok_auto_music" | "tiktok_mode" | "bluesky" | "instagram" | "threads" | "group_suggestions"> {
  tiktok_auto_music?: number | null;
  tiktok_mode?: string | null;
  th_caption?: string | null;
  th_media?: string | null;
  th_status?: string | null;
  group_suggestions?: string | null;
  ig_caption?: string | null;
  ig_frame?: string | null;
  ig_items?: string | null;
  ig_video?: string | null;
  ig_status?: string | null;
  facebook_enabled: number;
  tiktok_enabled: number;
  images: string;
  tiktok_images: string | null;
  bs_caption: string | null;
  bs_images: string | null;
  bs_video: string | null;
  bs_patreon: string | null;
  bs_facebook_enabled: number | null;
  bs_status: BlueskyStatus | "disabled" | null;
  bs_uri: string | null;
  bs_cid: string | null;
  bs_card_uri: string | null;
  bs_permalink: string | null;
  bs_error: string | null;
}

export const POST_SELECT = `SELECT p.*, b.caption AS bs_caption, b.images AS bs_images,
 b.video AS bs_video, b.patreon AS bs_patreon, b.facebook_enabled AS bs_facebook_enabled,
 b.status AS bs_status, b.uri AS bs_uri, b.cid AS bs_cid,
 b.card_uri AS bs_card_uri, b.permalink AS bs_permalink, b.error AS bs_error,
 i.caption AS ig_caption, i.frame AS ig_frame, i.items AS ig_items, i.video AS ig_video, i.status AS ig_status,
 t.caption AS th_caption, t.media AS th_media, t.status AS th_status
 FROM posts p LEFT JOIN bluesky_targets b ON p.id = b.post_id
 LEFT JOIN instagram_targets i ON p.id = i.post_id
 LEFT JOIN threads_targets t ON p.id = t.post_id`;

/**
 * Approved Instagram jobs (see instagram-publish.ts). Defined here so post
 * deletion and calendar moves can guard against them in the same transaction.
 */
export const INSTAGRAM_JOBS_DDL = `CREATE TABLE IF NOT EXISTS instagram_jobs (
  post_id TEXT PRIMARY KEY, status TEXT NOT NULL, kind TEXT NOT NULL, due_at TEXT NOT NULL, caption TEXT NOT NULL,
  frame TEXT NOT NULL, items TEXT NOT NULL DEFAULT '[]', video TEXT, children TEXT NOT NULL DEFAULT '[]',
  container_id TEXT, processing_since TEXT, media_id TEXT, permalink TEXT, error TEXT,
  ambiguous INTEGER NOT NULL DEFAULT 0, lease_until TEXT, created_by TEXT NOT NULL, updated_at TEXT NOT NULL,
  ig_user_id TEXT)`;
/** Approved Threads jobs (threads-publish.ts), defined here for the same guards. */
export const THREADS_JOBS_DDL = `CREATE TABLE IF NOT EXISTS threads_jobs (
  post_id TEXT PRIMARY KEY, status TEXT NOT NULL, kind TEXT NOT NULL, due_at TEXT NOT NULL, text TEXT NOT NULL,
  frame TEXT, items TEXT NOT NULL DEFAULT '[]', children TEXT NOT NULL DEFAULT '[]', container_id TEXT,
  processing_since TEXT, media_id TEXT, permalink TEXT, error TEXT, ambiguous INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT, created_by TEXT NOT NULL, updated_at TEXT NOT NULL,
  account_id TEXT NOT NULL, account_username TEXT NOT NULL DEFAULT '', generation TEXT NOT NULL DEFAULT '')`;
/** TikTok inbox transfers (tiktok-inbox.ts), defined here so post deletion
 * can guard against orphaning a transfer record in the same statement.
 * ensureTikTokInboxSchema adds the later columns on top of this base. */
export const TIKTOK_INBOX_TRANSFERS_DDL = `CREATE TABLE IF NOT EXISTS tiktok_inbox_transfers (
  post_id TEXT PRIMARY KEY, status TEXT NOT NULL, publish_id TEXT, media_ref TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, sent_by TEXT NOT NULL, error TEXT,
  remote_status TEXT)`;
/** Approved TikTok Direct Post jobs (tiktok-direct.ts), defined here for the same guards.
 * Frozen at PIN approval; cron fires at due_at because TikTok has no native scheduling. */
export const TIKTOK_JOBS_DDL = `CREATE TABLE IF NOT EXISTS tiktok_jobs (
  post_id TEXT PRIMARY KEY, status TEXT NOT NULL, media_type TEXT NOT NULL, due_at TEXT NOT NULL,
  caption TEXT NOT NULL, title TEXT NOT NULL, media TEXT NOT NULL, privacy TEXT NOT NULL,
  disable_comment INTEGER NOT NULL DEFAULT 1, disable_duet INTEGER NOT NULL DEFAULT 1,
  disable_stitch INTEGER NOT NULL DEFAULT 1, auto_music INTEGER NOT NULL DEFAULT 0,
  brand_organic INTEGER NOT NULL DEFAULT 0, brand_content INTEGER NOT NULL DEFAULT 0,
  ai_generated INTEGER NOT NULL DEFAULT 0, error TEXT, ambiguous INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT, created_by TEXT NOT NULL, updated_at TEXT NOT NULL, open_id TEXT NOT NULL)`;
/** Job states that are under way: their time and their post are fixed. */
const IG_STARTED = "('preparing','processing','sending')";
/** An approved Instagram job that may still publish (or whose result is unclear):
 * PIN-free edits may not change its time, switch Instagram off or reject the post. */
const IG_PENDING = "('scheduled','preparing','processing','sending','failed')";
const igPending = (alias: string) =>
  `EXISTS (SELECT 1 FROM instagram_jobs j WHERE j.post_id = ${alias}.id AND j.status IN ${IG_PENDING})`;
const thPending = (alias: string) =>
  `EXISTS (SELECT 1 FROM threads_jobs t WHERE t.post_id = ${alias}.id AND t.status IN ${IG_PENDING})`;
const TT_PENDING = "('scheduled','preparing','sending','failed')";
const ttPending = (alias: string) =>
  `EXISTS (SELECT 1 FROM tiktok_jobs k WHERE k.post_id = ${alias}.id AND k.status IN ${TT_PENDING})`;

let schemaReady = false;

export async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      status TEXT NOT NULL,
      label TEXT,
      release TEXT,
      message TEXT NOT NULL,
      tiktok_caption TEXT,
      tiktok_title TEXT,
      tiktok_auto_music INTEGER NOT NULL DEFAULT 0,
      tiktok_mode TEXT NOT NULL DEFAULT 'inbox',
      link TEXT,
      images TEXT NOT NULL DEFAULT '[]',
      tiktok_images TEXT,
      tiktok_video TEXT,
      video TEXT,
      facebook_enabled INTEGER NOT NULL DEFAULT 1,
      tiktok_enabled INTEGER NOT NULL DEFAULT 0,
      scheduled_at TEXT,
      fb_post_id TEXT,
      permalink TEXT,
      note TEXT,
      error TEXT,
      created_by TEXT,
      approved_at TEXT,
      x_opened_at TEXT,
      group_suggestions TEXT
    )`),
    db.prepare(`CREATE INDEX IF NOT EXISTS posts_status ON posts(status, created_at)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS audit (
      ts TEXT NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      post_id TEXT,
      detail TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS pin_failures (ts INTEGER NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS bluesky_targets (
      post_id TEXT PRIMARY KEY,
      caption TEXT NOT NULL,
      images TEXT NOT NULL DEFAULT '[]',
      video TEXT,
      patreon TEXT,
      facebook_enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'draft',
      uri TEXT,
      cid TEXT,
      card_uri TEXT,
      permalink TEXT,
      error TEXT,
      started_at TEXT
    )`),
    db.prepare(`CREATE INDEX IF NOT EXISTS bluesky_due ON bluesky_targets(status)`),
    // Instagram is prepared only. A status column exists for the future
    // publishing adapter; nothing reads or advances it yet.
    db.prepare(`CREATE TABLE IF NOT EXISTS instagram_targets (
      post_id TEXT PRIMARY KEY,
      caption TEXT NOT NULL,
      frame TEXT NOT NULL,
      items TEXT NOT NULL DEFAULT '[]',
      video TEXT,
      status TEXT NOT NULL DEFAULT 'draft'
    )`),
    db.prepare(INSTAGRAM_JOBS_DDL),
    db.prepare(THREADS_JOBS_DDL),
    db.prepare(TIKTOK_INBOX_TRANSFERS_DDL),
    db.prepare(TIKTOK_JOBS_DDL),
    // Threads editing data; 'draft' means selected, 'disabled' keeps it paused.
    db.prepare(`CREATE TABLE IF NOT EXISTS threads_targets (
      post_id TEXT PRIMARY KEY,
      caption TEXT NOT NULL,
      media TEXT NOT NULL DEFAULT 'none',
      status TEXT NOT NULL DEFAULT 'draft'
    )`),
  ]);
  // Existing deployed D1 databases predate the optional video column.
  const columns = await db.prepare("PRAGMA table_info(bluesky_targets)").all<{name:string}>();
  if (!columns.results.some(column => column.name === "video")) {
    try {
      await db.prepare("ALTER TABLE bluesky_targets ADD COLUMN video TEXT").run();
    } catch (error) {
      // A concurrent Worker may have completed the same idempotent migration.
      if (!/duplicate column name/i.test(String(error))) throw error;
    }
  }
  const postColumns = await db.prepare("PRAGMA table_info(posts)").all<{name:string}>();
  if (!postColumns.results.some(column => column.name === "video")) {
    try { await db.prepare("ALTER TABLE posts ADD COLUMN video TEXT").run(); }
    catch(error) { if (!/duplicate column name/i.test(String(error))) throw error; }
  }
  const platformColumns=await db.prepare("PRAGMA table_info(posts)").all<{name:string}>();
  for(const [name,definition] of [["facebook_enabled","INTEGER NOT NULL DEFAULT 1"],["tiktok_enabled","INTEGER NOT NULL DEFAULT 0"],["tiktok_caption","TEXT"],["tiktok_title","TEXT"],["tiktok_auto_music","INTEGER NOT NULL DEFAULT 0"],["tiktok_mode","TEXT NOT NULL DEFAULT 'inbox'"],["tiktok_images","TEXT"],["tiktok_video","TEXT"],["x_opened_at","TEXT"],["group_suggestions","TEXT"]]) {
    if(!platformColumns.results.some(column=>column.name===name)) {
      try {await db.prepare("ALTER TABLE posts ADD COLUMN "+name+" "+definition).run();}
      catch(error){if(!/duplicate column name/i.test(String(error)))throw error;}
    }
  }
  const igColumns = await db.prepare("PRAGMA table_info(instagram_targets)").all<{name:string}>();
  if (!igColumns.results.some(column => column.name === "video")) {
    try { await db.prepare("ALTER TABLE instagram_targets ADD COLUMN video TEXT").run(); }
    catch (error) { if (!/duplicate column name/i.test(String(error))) throw error; }
  }
  // Approved Instagram jobs record the account they were approved for (issue #86).
  // Rows from before this column stay NULL, and cron refuses to send them.
  const igJobColumns = await db.prepare("PRAGMA table_info(instagram_jobs)").all<{name:string}>();
  if (!igJobColumns.results.some(column => column.name === "ig_user_id")) {
    try { await db.prepare("ALTER TABLE instagram_jobs ADD COLUMN ig_user_id TEXT").run(); }
    catch (error) { if (!/duplicate column name/i.test(String(error))) throw error; }
  }
  schemaReady = true;
}

export function fromRow(r: Row): Post {
  const bluesky: BlueskyTarget | null = r.bs_caption === null ? null : {
    caption: r.bs_caption, images: JSON.parse(r.bs_images || "[]"),
    video: r.bs_video ? JSON.parse(r.bs_video) : null,
    patreon: r.bs_patreon ? JSON.parse(r.bs_patreon) : null,
    status: r.bs_status === "disabled" ? "draft" : r.bs_status!,
    uri: r.bs_uri, cid: r.bs_cid, card_uri: r.bs_card_uri,
    permalink: r.bs_permalink, error: r.bs_error,
  };
  const instagram: InstagramDraft | null = r.ig_caption == null ? null : {
    caption: r.ig_caption, frame: (r.ig_frame ?? "4:5") as InstagramDraft["frame"],
    items: JSON.parse(r.ig_items || "[]"),
    ...(r.ig_video ? { video: r.ig_video } : {}),
  };
  const threads: ThreadsDraft | null = r.th_caption == null ? null : {
    caption: r.th_caption, media: (THREADS_MEDIA as readonly string[]).includes(r.th_media ?? "") ? r.th_media as ThreadsMedia : "none",
  };
  const { th_caption: _c, th_media: _m, th_status: _s, ...rest } = r;
  return {
    ...rest,
    images: JSON.parse(r.images || "[]"),
    tiktok_images: r.tiktok_images==null ? null : JSON.parse(r.tiktok_images),
    tiktok_video: r.tiktok_video ?? null,
    facebook_enabled: r.bs_caption === null || r.bs_status === "disabled" ? r.facebook_enabled !== 0 : r.bs_facebook_enabled !== 0,
    tiktok_enabled: r.tiktok_enabled !== 0,
    tiktok_auto_music: r.tiktok_auto_music === 1,
    tiktok_mode: r.tiktok_mode === "direct" ? "direct" : "inbox",
    bluesky: r.bs_status === "disabled" ? null : bluesky,
    bluesky_paused: r.bs_status === "disabled" ? bluesky : null,
    instagram: r.ig_status === "disabled" ? null : instagram,
    instagram_paused: r.ig_status === "disabled" ? instagram : null,
    threads: r.th_status === "disabled" ? null : threads,
    threads_paused: r.th_status === "disabled" ? threads : null,
    group_suggestions: readGroupSuggestions(r.group_suggestions),
  };
}

export function newId(): string {
  const t = Date.now().toString(36);
  const r = crypto.getRandomValues(new Uint8Array(5));
  return `p_${t}${Array.from(r, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export interface NewPost {
  message: string;
  tiktok_caption?: string | null;
  tiktok_title?: string | null;
  tiktok_auto_music?: boolean;
  tiktok_mode?: TikTokMode;
  link?: string | null;
  images: string[];
  tiktok_images?: string[] | null;
  tiktok_video?: string | null;
  video?: string | null;
  scheduled_at: string | null;
  label?: string | null;
  release?: string | null;
  created_by: string;
  bluesky?: BlueskyDraft | null;
  instagram?: InstagramDraft | null;
  facebook_enabled?: boolean;
  tiktok_enabled?: boolean;
  group_suggestions?: GroupSuggestions | null;
}

export async function createPost(db: D1Database, p: NewPost): Promise<Post> {
  await ensureSchema(db);
  const now = new Date().toISOString();
  const id = newId();
  const inserts = [
    db.prepare(`INSERT INTO posts (id, created_at, updated_at, status, label, release, message, tiktok_caption, tiktok_title, tiktok_auto_music, tiktok_mode, link, images, tiktok_images, tiktok_video, video, facebook_enabled, tiktok_enabled, scheduled_at, created_by, group_suggestions)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, now, now, p.label ?? null, p.release ?? null, p.message, p.tiktok_caption ?? null, p.tiktok_title ?? null, p.tiktok_auto_music ? 1 : 0, p.tiktok_mode === "direct" ? "direct" : "inbox", p.link ?? null, JSON.stringify(p.images),p.tiktok_images===undefined || p.tiktok_images===null ? null : JSON.stringify(p.tiktok_images),p.tiktok_video??null, p.video ?? null, p.facebook_enabled===false?0:1, p.tiktok_enabled?1:0, p.scheduled_at, p.created_by, writeGroupSuggestions(p.group_suggestions ?? null)),
  ];
  if (p.bluesky) inserts.push(db.prepare(`INSERT INTO bluesky_targets
      (post_id, caption, images, video, patreon, facebook_enabled) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(id, p.bluesky.caption, JSON.stringify(p.bluesky.images),
      p.bluesky.video ? JSON.stringify(p.bluesky.video) : null,
      p.bluesky.patreon ? JSON.stringify(p.bluesky.patreon) : null, p.facebook_enabled === false ? 0 : 1));
  if (p.instagram) inserts.push(db.prepare(`INSERT INTO instagram_targets
      (post_id, caption, frame, items, video) VALUES (?, ?, ?, ?, ?)`)
    .bind(id, p.instagram.caption, p.instagram.frame, JSON.stringify(p.instagram.items), p.instagram.video ?? null));
  await db.batch(inserts);
  return (await getPost(db, id))!;
}

export async function getPost(db: D1Database, id: string): Promise<Post | null> {
  await ensureSchema(db);
  const r = await db.prepare(POST_SELECT + " WHERE p.id = ?").bind(id).first<Row>();
  return r ? fromRow(r) : null;
}

export async function listPosts(db: D1Database, opts: { status?: PostStatus; limit?: number } = {}): Promise<Post[]> {
  await ensureSchema(db);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const stmt = opts.status
    ? db.prepare(POST_SELECT + " WHERE p.status = ? ORDER BY p.created_at DESC LIMIT ?").bind(opts.status, limit)
    : db.prepare(POST_SELECT + " ORDER BY p.created_at DESC LIMIT ?").bind(limit);
  const { results } = await stmt.all<Row>();
  return results.map(fromRow);
}

/** Month pages cap response size without silently discarding high-volume days.
 * One extra row detects whether another page is available. */
export const MONTH_CALENDAR_PAGE_SIZE = 750;
export async function listCalendarPosts(
  db: D1Database, from: string, to: string, all = false, offset = 0,
): Promise<Post[]> {
  await ensureSchema(db);
  const sql = POST_SELECT + " WHERE COALESCE(p.scheduled_at, CASE WHEN p.status = 'published' THEN p.approved_at END, p.created_at) >= ?"
    + " AND COALESCE(p.scheduled_at, CASE WHEN p.status = 'published' THEN p.approved_at END, p.created_at) < ?"
    + " ORDER BY COALESCE(p.scheduled_at, p.approved_at, p.created_at), p.id"
    + " LIMIT ? OFFSET ?";
  const limit = all ? MONTH_CALENDAR_PAGE_SIZE + 1 : 500;
  const pageOffset = all && Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  const { results } = await db.prepare(sql).bind(from,to,limit,pageOffset).all<Row>();
  return results.map(fromRow);
}

/** Optimistic, status-guarded schedule change. Never grants approval. */
export async function updateCalendarTime(
  db: D1Database, id: string, when: string, version: string, approved: boolean, hasBluesky = false,
): Promise<boolean> {
  await ensureSchema(db);
  const now = new Date(Math.max(Date.now(), Date.parse(version) + 1)).toISOString();
  const guard = approved && hasBluesky
    ? " AND EXISTS (SELECT 1 FROM bluesky_targets WHERE post_id = ? AND status = 'scheduled')"
    : "";
  // The post's ORIGINAL state: the version the caller read, its status and
  // approval, and no Instagram or Threads job already under way.
  const where = (approved
    ? "id = ? AND updated_at = ? AND status = 'scheduled' AND approved_at IS NOT NULL" + guard
    : "id = ? AND updated_at = ? AND status IN ('draft','rejected') AND approved_at IS NULL")
    + ` AND NOT EXISTS (SELECT 1 FROM instagram_jobs j WHERE j.post_id = posts.id AND j.status IN ${IG_STARTED})`
    + ` AND NOT EXISTS (SELECT 1 FROM threads_jobs t WHERE t.post_id = posts.id AND t.status IN ${IG_STARTED})`
    + ` AND NOT EXISTS (SELECT 1 FROM tiktok_jobs k WHERE k.post_id = posts.id AND k.status IN ('preparing','sending'))`;
  const whereArgs = approved && hasBluesky ? [id, version, id] : [id, version];
  const fenced = `EXISTS (SELECT 1 FROM posts WHERE ${where})`;
  // One transaction: the post's time and its waiting Instagram and Threads jobs
  // move together, and none moves once either job has started. A cron claim
  // either happens before (the guard refuses) or after (the job already has
  // the new time). Each job update checks the post's original state, the same
  // predicate as the post update, and the post update runs last. A competing
  // writer that lands on the same millisecond version therefore cannot let a
  // losing batch move a job. Each job is fenced on its own, so a Threads-only
  // move still updates its job when there is no Instagram job.
  const results = await db.batch([
    db.prepare(`UPDATE instagram_jobs SET due_at = ?, updated_at = ? WHERE post_id = ? AND status = 'scheduled' AND ${fenced}`)
      .bind(when, now, id, ...whereArgs),
    db.prepare(`UPDATE threads_jobs SET due_at = ?, updated_at = ? WHERE post_id = ? AND status = 'scheduled' AND ${fenced}`)
      .bind(when, now, id, ...whereArgs),
    db.prepare(`UPDATE tiktok_jobs SET due_at = ?, updated_at = ? WHERE post_id = ? AND status = 'scheduled' AND ${fenced}`)
      .bind(when, now, id, ...whereArgs),
    db.prepare(`UPDATE posts SET scheduled_at = ?, updated_at = ? WHERE ${where}`).bind(when, now, ...whereArgs),
  ]);
  return (results[results.length - 1].meta.changes ?? 0) === 1;
}

/** Version-guarded caption edit; Facebook and Bluesky captions update in one D1 batch. */
export async function updateCalendarCaptions(
  db: D1Database, post: Post, message: string, blueskyCaption: string | null, approved: boolean,
  tiktokCaption: string | null = post.tiktok_caption,
): Promise<boolean> {
  await ensureSchema(db);
  const nextVersion = new Date(Math.max(Date.now(), Date.parse(post.updated_at) + 1)).toISOString();
  const targetStatus = approved ? "scheduled" : "draft";
  const conditions = approved
    ? " AND status = 'scheduled' AND approved_at IS NOT NULL"
    : " AND status IN ('draft','rejected') AND approved_at IS NULL";
  const conditionForBluesky = post.bluesky
    ? " AND EXISTS (SELECT 1 FROM bluesky_targets WHERE post_id = ? AND status = ?)"
    : "";
  const args: unknown[] = [message,tiktokCaption,nextVersion, post.id, post.updated_at];
  if (post.bluesky) args.push(post.id, targetStatus);
  const statements = [
    db.prepare("UPDATE posts SET message = ?, tiktok_caption = ?, updated_at = ? WHERE id = ? AND updated_at = ?" +
      conditions + conditionForBluesky).bind(...args),
  ];
  if (post.bluesky) {
    statements.push(db.prepare("UPDATE bluesky_targets SET caption = ? WHERE changes()=1 AND post_id = ? AND status = ?" +
      " AND EXISTS (SELECT 1 FROM posts WHERE id = ? AND updated_at = ?)")
      .bind(blueskyCaption ?? post.bluesky.caption, post.id, targetStatus, post.id, nextVersion));
  }
  const results = await db.batch(statements);
  return (results[0].meta.changes ?? 0) === 1 &&
    (!post.bluesky || (results[1].meta.changes ?? 0) === 1);
}

/**
 * Explicitly revoke a cancelled post's prior approval and turn it back into a
 * draft. Never call this without checking that its recorded Facebook object
 * is no longer available: the old Page schedule must not be reactivated.
 *
 * A single D1 batch resets both targets. Stale forms and active/published
 * Bluesky targets cannot be reopened. An unresolved Instagram or Threads job
 * prevents revoking the shared approval, in the same database operation.
 */
export async function reopenCancelledDraft(
  db: D1Database, id: string, expectedVersion: string,
): Promise<boolean> {
  await ensureSchema(db);
  if (!Number.isFinite(Date.parse(expectedVersion))) return false;
  const now = new Date(Math.max(Date.now(), Date.parse(expectedVersion) + 1)).toISOString();
  const safeBluesky = "NOT EXISTS (SELECT 1 FROM bluesky_targets b WHERE b.post_id=posts.id AND " +
    "(b.status NOT IN ('cancelled','draft') OR b.uri IS NOT NULL OR b.cid IS NOT NULL " +
    "OR b.card_uri IS NOT NULL OR b.permalink IS NOT NULL))";
  const results = await db.batch([
    db.prepare("UPDATE posts SET status='draft', approved_at=NULL, scheduled_at=NULL, " +
      "fb_post_id=NULL, permalink=NULL, error=NULL, note=NULL, updated_at=? " +
      "WHERE id=? AND status='cancelled' AND updated_at=? AND " + safeBluesky + " AND NOT " + igPending("posts") + " AND NOT " + thPending("posts") + " AND NOT " + ttPending("posts"))
      .bind(now,id,expectedVersion),
    db.prepare("UPDATE bluesky_targets SET status='draft', error=NULL, uri=NULL, cid=NULL, " +
      "card_uri=NULL, permalink=NULL, started_at=NULL WHERE changes()=1 AND post_id=? " +
      "AND status IN ('cancelled','draft') AND uri IS NULL AND cid IS NULL " +
      "AND card_uri IS NULL AND permalink IS NULL " +
      "AND EXISTS (SELECT 1 FROM posts WHERE id=? AND status='draft' AND updated_at=? AND approved_at IS NULL)")
      .bind(id,id,now),
  ]);
  return (results[0].meta.changes ?? 0)===1;
}

/** Store one video for either or both targets in a draft-only D1 transaction. */
/** Distinguish new independent TikTok galleries from legacy shared media records. */
export function tiktokMedia(post:Post):{images:string[];video:string|null} {
  return post.tiktok_images==null
    ? {images:post.images,video:post.video}
    : {images:post.tiktok_images,video:post.tiktok_video};
}

/** Attach video only to explicitly selected targets, without modifying other platforms. */
export async function attachDraftVideo(
  db:D1Database,id:string,reference:string,alt:string,
  facebook:boolean,bluesky:boolean,expectedVersion:string,tiktok=false,instagram=false,
):Promise<string|null> {
  await ensureSchema(db);
  if(!facebook&&!bluesky&&!tiktok&&!instagram)throw Error("Select at least one platform.");
  if(bluesky&&!alt.trim())throw Error("Bluesky video requires alternative text.");
  const version=new Date(Math.max(Date.now(),Date.parse(expectedVersion)+1)).toISOString();
  const blueGuard=bluesky?" AND EXISTS(SELECT 1 FROM bluesky_targets b WHERE b.post_id=posts.id AND b.status='draft' AND json_array_length(b.images)=0)":"";
  const instagramGuard=instagram?" AND EXISTS(SELECT 1 FROM instagram_targets i WHERE i.post_id=posts.id AND i.status='draft' AND json_array_length(i.items)=0)":"";
  const update=db.prepare(
    "UPDATE posts SET video=CASE WHEN ? OR (? AND tiktok_images IS NULL) THEN ? ELSE video END, "+
    "tiktok_video=CASE WHEN ? AND tiktok_images IS NOT NULL THEN ? ELSE tiktok_video END, updated_at=? "+
    "WHERE id=? AND updated_at=? AND approved_at IS NULL AND status IN ('draft','rejected') "+
    (facebook?" AND facebook_enabled=1 AND json_array_length(images)=0":"")+
    (tiktok?" AND tiktok_enabled=1 AND ((tiktok_images IS NULL AND json_array_length(images)=0) OR "+
      "(tiktok_images IS NOT NULL AND json_array_length(tiktok_images)=0))":"")+
    blueGuard+instagramGuard
  ).bind(facebook?1:0,tiktok?1:0,reference,tiktok?1:0,reference,version,id,expectedVersion);
  const mutations=[update];
  if(bluesky)mutations.push(db.prepare(
    "UPDATE bluesky_targets SET video=json_object('url',?,'alt',?) WHERE post_id=? "+
    "AND changes()=1 AND status='draft' AND json_array_length(images)=0 "+
    "AND EXISTS(SELECT 1 FROM posts WHERE id=? AND updated_at=? AND approved_at IS NULL)"
  ).bind(reference,alt.trim(),id,id,version));
  if(instagram)mutations.push(db.prepare(
    "UPDATE instagram_targets SET video=? WHERE post_id=? "+
    "AND changes()=1 AND status='draft' AND json_array_length(items)=0 "+
    "AND EXISTS(SELECT 1 FROM posts WHERE id=? AND updated_at=? AND approved_at IS NULL)"
  ).bind(reference,id,id,version));
  const result=await db.batch(mutations);
  return result.every((r)=>r.meta.changes===1)?version:null;
}

/**
 * Replace a saved GitHub-linked MP4 with a verified private upload, only
 * for the indicated target. Keep all captions, original media and approvals.
 * The original URL and post version fence each replacement.
 */
export async function replacePreparedVideoReference(
  db:D1Database,id:string,target:"tiktok"|"bluesky"|"instagram",
  source:string,reference:string,expectedVersion:string,
):Promise<string|null> {
  if(!/^upload:\/\/[a-f0-9]{32}\.mp4$/.test(reference) || !Number.isFinite(Date.parse(expectedVersion)))
    return null;
  await ensureSchema(db);
  const next=new Date(Math.max(Date.now(),Date.parse(expectedVersion)+1)).toISOString();
  const common="id=? AND updated_at=? AND approved_at IS NULL AND status IN ('draft','rejected')";
  if(target==="tiktok"){
    const result=await db.prepare("UPDATE posts SET tiktok_video=?,updated_at=? WHERE "+common+
      " AND tiktok_enabled=1 AND tiktok_images IS NOT NULL AND json_array_length(tiktok_images)=0 AND tiktok_video=?")
      .bind(reference,next,id,expectedVersion,source).run();
    return result.meta.changes===1?next:null;
  }
  const table=target==="bluesky"?"bluesky_targets":"instagram_targets";
  const sourceGuard=target==="bluesky"?"json_extract(t.video,'$.url')=?":"t.video=?";
  const targetGuard=target==="bluesky"?" AND json_array_length(t.images)=0":" AND json_array_length(t.items)=0";
  const post= db.prepare("UPDATE posts SET updated_at=? WHERE "+common+
    " AND EXISTS(SELECT 1 FROM "+table+" t WHERE t.post_id=posts.id AND t.status='draft'"+
    targetGuard+" AND "+sourceGuard+")")
    .bind(next,id,expectedVersion,source);
  const update=target==="bluesky"
    ? db.prepare("UPDATE bluesky_targets SET video=json_set(video,'$.url',?) "+
      "WHERE changes()=1 AND post_id=? AND status='draft' AND json_array_length(images)=0 "+
      "AND json_extract(video,'$.url')=? AND EXISTS(SELECT 1 FROM posts WHERE id=? AND updated_at=? AND approved_at IS NULL)")
      .bind(reference,id,source,id,next)
    : db.prepare("UPDATE instagram_targets SET video=? "+
      "WHERE changes()=1 AND post_id=? AND status='draft' AND json_array_length(items)=0 "+
      "AND video=? AND EXISTS(SELECT 1 FROM posts WHERE id=? AND updated_at=? AND approved_at IS NULL)")
      .bind(reference,id,source,id,next);
  const result=await db.batch([post,update]);
  return result[0].meta.changes===1 && result[1].meta.changes===1?next:null;
}

/** Append a photo only to each selected platform's gallery, preserving order. */
export async function attachDraftImage(
  db:D1Database,id:string,reference:string,alt:string,
  facebook:boolean,bluesky:boolean,expectedVersion:string,tiktok=false,instagram=false,
):Promise<string|null> {
  await ensureSchema(db);
  if(!facebook&&!bluesky&&!tiktok&&!instagram)throw Error("Select at least one platform.");
  if(bluesky&&!alt.trim())throw Error("Alternative text is required for Bluesky.");
  const next=new Date(Math.max(Date.now(),Date.parse(expectedVersion)+1)).toISOString();
  const blueGuard=bluesky?" AND EXISTS(SELECT 1 FROM bluesky_targets b WHERE b.post_id=posts.id AND b.status='draft' AND b.video IS NULL AND json_array_length(b.images)<4)":"";
  const mainGuard=facebook?" AND facebook_enabled=1 AND video IS NULL AND json_array_length(images)<80":"";
  const ttGuard=tiktok?" AND tiktok_enabled=1 AND ((tiktok_images IS NULL AND video IS NULL AND json_array_length(images)<35) "+
    "OR (tiktok_images IS NOT NULL AND tiktok_video IS NULL AND json_array_length(tiktok_images)<35))":"";
  const igReady = `status='draft' AND video IS NULL AND json_array_length(items)<${INSTAGRAM_MAX_ITEMS}
    AND NOT EXISTS (SELECT 1 FROM json_each(items) WHERE json_extract(value,'$.url')=?)`;
  const igGuard = instagram
    ? ` AND EXISTS (SELECT 1 FROM instagram_targets WHERE post_id=posts.id AND ${igReady})`
    : "";
  const postUpdate=db.prepare(
    "UPDATE posts SET images=CASE WHEN ? OR (? AND tiktok_images IS NULL) THEN json_insert(images,'$[#]',?) ELSE images END, "+
    "tiktok_images=CASE WHEN ? AND tiktok_images IS NOT NULL THEN json_insert(tiktok_images,'$[#]',?) ELSE tiktok_images END, updated_at=? "+
    "WHERE id=? AND updated_at=? AND status IN ('draft','rejected') AND approved_at IS NULL "+
    mainGuard+ttGuard+blueGuard+igGuard
  ).bind(facebook?1:0,tiktok?1:0,reference,tiktok?1:0,reference,next,id,expectedVersion,
    ...(instagram ? [reference] : []));
  const mutations=[postUpdate];
  // A concurrent winner can generate the same millisecond version. The first
  // target write must follow a successful version update, as must later writes.
  if(bluesky)mutations.push(db.prepare(
    "UPDATE bluesky_targets SET images=json_insert(images,'$[#]',json_object('url',?, 'alt',?)) "+
    "WHERE post_id=? AND changes()=1 AND status='draft' AND video IS NULL AND json_array_length(images)<4 "+
    "AND EXISTS(SELECT 1 FROM posts WHERE id=? AND updated_at=? AND approved_at IS NULL)"
  ).bind(reference,alt.trim(),id,id,next));
  if(instagram)mutations.push(db.prepare(`UPDATE instagram_targets SET items=json_insert(items,'$[#]',json(?))
    WHERE post_id=? AND changes()=1 AND ${igReady}
    AND EXISTS(SELECT 1 FROM posts WHERE id=? AND updated_at=? AND approved_at IS NULL)`)
    .bind(JSON.stringify(defaultItem(reference, "pad")),id,reference,id,next));
  const result=await db.batch(mutations);
  return result.every(r=>r.meta.changes===1)?next:null;
}

type Patch = Partial<Omit<Post, "id" | "created_at">>;

export async function updatePost(db: D1Database, id: string, patch: Patch, onlyIfStatus?: PostStatus[]): Promise<boolean> {
  await ensureSchema(db);
  const fields = Object.entries({ ...patch, updated_at: new Date().toISOString() });
  const sets = fields.map(([k]) => `${k} = ?`).join(", ");
  const values = fields.map(([k, v]) => (k === "images" || k === "tiktok_images") && v !== null ? JSON.stringify(v) : (v ?? null));
  let sql = `UPDATE posts SET ${sets} WHERE id = ?`;
  const binds: unknown[] = [...values, id];
  if (onlyIfStatus?.length) {
    sql += ` AND status IN (${onlyIfStatus.map(() => "?").join(", ")})`;
    binds.push(...onlyIfStatus);
  }
  const res = await db.prepare(sql).bind(...binds).run();
  return (res.meta.changes ?? 0) > 0;
}


/**
 * Failed or rejected post -> unapproved draft, in ONE D1 transaction.
 * The old approval is revoked (approved_at = NULL), so only a fresh PIN
 * approval can release it again. A schedule that has already passed is
 * cleared; a future one is kept for the editor to confirm or change.
 * Refuses posts with a recorded Facebook id, an approved post unless the
 * caller confirmed human reconciliation, and any Bluesky target that is
 * scheduled, publishing, published or carries a remote record.
 * Refuses when an Instagram or Threads job is scheduled, in progress, or has an
 * unresolved failure, without cancelling its job or changing the post.
 * With expectedVersion, the post must still be the version the editor saw.
 */
export async function reopenFailedDraft(
  db: D1Database, id: string, opts: { reconciled: boolean; expectedVersion?: string; now?: number },
): Promise<string | null> {
  await ensureSchema(db);
  const nowMs = opts.now ?? Date.now();
  const cur = await db.prepare("SELECT updated_at FROM posts WHERE id = ?").bind(id).first<{ updated_at: string }>();
  if (!cur) return null;
  const base = opts.expectedVersion ?? cur.updated_at;
  if (!Number.isFinite(Date.parse(base))) return null;
  const version = new Date(Math.max(nowMs, Date.parse(base) + 1)).toISOString();
  const results = await db.batch([
    db.prepare(`UPDATE posts SET status = 'draft', approved_at = NULL, error = NULL,
        scheduled_at = CASE WHEN scheduled_at > ? THEN scheduled_at ELSE NULL END, updated_at = ?
      WHERE id = ? AND updated_at = ? AND status IN ('failed','rejected') AND fb_post_id IS NULL
        AND (approved_at IS NULL OR ? = 1)
        AND NOT ${igPending("posts")} AND NOT ${thPending("posts")} AND NOT ${ttPending("posts")}
        AND NOT EXISTS (SELECT 1 FROM bluesky_targets b WHERE b.post_id = posts.id AND
          (b.status IN ('scheduled','publishing','published') OR b.uri IS NOT NULL OR b.cid IS NOT NULL
           OR b.card_uri IS NOT NULL OR b.permalink IS NOT NULL))`)
      .bind(new Date(nowMs).toISOString(), version, id, base, opts.reconciled ? 1 : 0),
    db.prepare(`UPDATE bluesky_targets SET status = 'draft', error = NULL, started_at = NULL
      WHERE changes()=1 AND post_id = ? AND status IN ('failed','cancelled','draft') AND uri IS NULL AND cid IS NULL
        AND EXISTS (SELECT 1 FROM posts WHERE id = ? AND updated_at = ? AND status = 'draft' AND approved_at IS NULL)`)
      .bind(id, id, version),
  ]);
  return (results[0].meta.changes ?? 0) === 1 ? version : null;
}

/** What the web editor may change on an unapproved draft. Media can only be
 * removed or re-described here; new media still arrives through the private
 * upload and attach routes. */
export interface EditorDraft {
  message: string;
  tiktok_caption: string | null;
  tiktok_title: string | null;
  /** Undefined keeps the stored preference (older editor callers). */
  tiktok_auto_music?: boolean;
  /** Undefined keeps the stored mode (older editor callers). */
  tiktok_mode?: TikTokMode;
  bluesky_enabled: boolean;
  instagram_enabled: boolean;
  /** Undefined leaves Threads alone (older callers). */
  threads_enabled?: boolean;
  images: string[];
  tiktok_images: string[] | null;
  video: string | null;
  tiktok_video: string | null;
  facebook_enabled: boolean;
  tiktok_enabled: boolean;
  scheduled_at: string | null;
  label: string | null;
  release: string | null;
  /** Undefined keeps the stored link (the web editor does not edit links). */
  link?: string | null;
  /** Undefined keeps the stored suggestions (the web editor does not edit them). */
  group_suggestions?: GroupSuggestions | null;
}

/**
 * Save the web editor in ONE D1 transaction, fenced by the version the editor
 * loaded. Only unapproved drafts and rejected posts change; a rejected post
 * returns to draft. Never approves, schedules or publishes anything.
 * Returns the new version, or null if the post changed or is not editable.
 */
export async function saveEditorDraft(
  db: D1Database, id: string, expectedVersion: string, next: EditorDraft, bluesky: BlueskyDraft | null,
  /** Null only when the platform has never had saved editing data. */
  instagram?: InstagramDraft | null,
  /** Same convention as Instagram: undefined leaves it alone, null removes it. */
  threads?: ThreadsDraft | null,
): Promise<string | null> {
  await ensureSchema(db);
  if (!Number.isFinite(Date.parse(expectedVersion))) return null;
  const version = new Date(Math.max(Date.now(), Date.parse(expectedVersion) + 1)).toISOString();
  // Every sibling write checks the post's ORIGINAL state (the version the
  // editor loaded and the same editability rules as the post update), and the
  // post update runs last. A competing writer that lands on the same
  // millisecond version can no longer let a losing save change a sibling.
  const editable = `id = ? AND updated_at = ? AND status IN ('draft','rejected') AND approved_at IS NULL
        AND ((scheduled_at IS ? AND ? = 1) OR NOT ${igPending("posts")})
        AND ((scheduled_at IS ? AND ? = 1) OR NOT ${thPending("posts")})
        AND ((scheduled_at IS ? AND tiktok_enabled = 1 AND ? = 1 AND (? = 1 OR tiktok_mode = ?)) OR NOT ${ttPending("posts")})`;
  // With an approved Instagram or Threads job pending, the time and that
  // platform's switch are frozen here; only the PIN-gated cancel or move
  // changes them. Undefined threads_enabled (older callers) leaves Threads on.
  const fenceArgs = [id, expectedVersion, next.scheduled_at, next.instagram_enabled ? 1 : 0,
    next.scheduled_at, next.threads_enabled === false ? 0 : 1,
    next.scheduled_at, next.tiktok_enabled ? 1 : 0,
    next.tiktok_mode === undefined ? 1 : 0, next.tiktok_mode ?? "inbox"];
  const fenced = `EXISTS (SELECT 1 FROM posts WHERE ${editable})`;
  const parent = db.prepare(`UPDATE posts SET status = 'draft', message = ?, tiktok_caption = ?, tiktok_title = ?, tiktok_auto_music = CASE WHEN ? = 1 THEN ? ELSE tiktok_auto_music END, tiktok_mode = CASE WHEN ? = 1 THEN ? ELSE tiktok_mode END, images = ?, tiktok_images = ?,
        video = ?, tiktok_video = ?, facebook_enabled = ?, tiktok_enabled = ?, scheduled_at = ?, label = ?, release = ?,
        link = CASE WHEN ? = 1 THEN ? ELSE link END,
        group_suggestions = CASE WHEN ? = 1 THEN ? ELSE group_suggestions END, updated_at = ?
      WHERE ${editable}`)
      .bind(next.message, next.tiktok_caption, next.tiktok_title ?? null, next.tiktok_auto_music === undefined ? 0 : 1, next.tiktok_auto_music ? 1 : 0, next.tiktok_mode === undefined ? 0 : 1, next.tiktok_mode ?? "inbox", JSON.stringify(next.images),
        next.tiktok_images === null ? null : JSON.stringify(next.tiktok_images),
        next.video, next.tiktok_video, next.facebook_enabled ? 1 : 0, next.tiktok_enabled ? 1 : 0,
        next.scheduled_at, next.label, next.release,
        next.link === undefined ? 0 : 1, next.link ?? null,
        next.group_suggestions === undefined ? 0 : 1, writeGroupSuggestions(next.group_suggestions ?? null),
        version, ...fenceArgs);
  const statements = [
    bluesky
      ? db.prepare(`INSERT INTO bluesky_targets (post_id, caption, images, video, patreon, facebook_enabled, status)
          SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${fenced}
          ON CONFLICT(post_id) DO UPDATE SET caption = excluded.caption, images = excluded.images,
            video = excluded.video, patreon = excluded.patreon, facebook_enabled = excluded.facebook_enabled,
            status = excluded.status, uri = NULL, cid = NULL, card_uri = NULL, permalink = NULL, error = NULL, started_at = NULL`)
        .bind(id, bluesky.caption, JSON.stringify(bluesky.images),
          bluesky.video ? JSON.stringify(bluesky.video) : null,
          bluesky.patreon ? JSON.stringify(bluesky.patreon) : null, next.facebook_enabled ? 1 : 0, (next.bluesky_enabled ?? !!bluesky) ? "draft" : "disabled", ...fenceArgs)
      : db.prepare(`DELETE FROM bluesky_targets WHERE post_id = ? AND ${fenced}`).bind(id, ...fenceArgs),
  ];
  if (instagram) statements.push(db.prepare(`INSERT INTO instagram_targets (post_id, caption, frame, items, video, status)
      SELECT ?, ?, ?, ?, ?, ? WHERE ${fenced}
      ON CONFLICT(post_id) DO UPDATE SET caption = excluded.caption, frame = excluded.frame, items = excluded.items,
        video = excluded.video, status = excluded.status`)
    .bind(id, instagram.caption, instagram.frame, JSON.stringify(instagram.items), instagram.video ?? null,
      (next.instagram_enabled ?? !!instagram) ? "draft" : "disabled", ...fenceArgs));
  else if (instagram === null) statements.push(
    db.prepare(`DELETE FROM instagram_targets WHERE post_id = ? AND ${fenced}`).bind(id, ...fenceArgs));
  if (threads) statements.push(db.prepare(`INSERT INTO threads_targets (post_id, caption, media, status)
      SELECT ?, ?, ?, ? WHERE ${fenced}
      ON CONFLICT(post_id) DO UPDATE SET caption = excluded.caption, media = excluded.media, status = excluded.status`)
    .bind(id, threads.caption, threads.media, (next.threads_enabled ?? !!threads) ? "draft" : "disabled", ...fenceArgs));
  else if (threads === null) statements.push(
    db.prepare(`DELETE FROM threads_targets WHERE post_id = ? AND ${fenced}`).bind(id, ...fenceArgs));
  statements.push(parent);
  const results = await db.batch(statements);
  return (results[results.length - 1].meta.changes ?? 0) === 1 ? version : null;
}

/**
 * Replace exactly one TikTok photo after verified private import.
 * Does not modify Facebook, Bluesky, Instagram, approval, or the post status.
 * Both the draft version and the original image at this index must match.
 */
export async function replaceTikTokDraftImage(
  db: D1Database, id: string, index: number, source: string, reference: string,
  expectedVersion: string,
): Promise<string | null> {
  if (!Number.isSafeInteger(index) || index < 0 || index >= 35 ||
      !/^upload:\/\/[a-f0-9]{32}\.(jpg|jpeg|png|gif)$/.test(reference) ||
      !Number.isFinite(Date.parse(expectedVersion))) return null;
  await ensureSchema(db);
  const now = new Date(Math.max(Date.now(), Date.parse(expectedVersion) + 1)).toISOString();
  const path = "$[" + index + "]";
  const result = await db.prepare(`UPDATE posts
    SET tiktok_images = json_set(tiktok_images, ?, ?), updated_at = ?
    WHERE id = ? AND updated_at = ? AND approved_at IS NULL
      AND status IN ('draft','rejected') AND tiktok_enabled = 1
      AND tiktok_images IS NOT NULL AND tiktok_video IS NULL
      AND json_type(tiktok_images, ?) = 'text'
      AND json_extract(tiktok_images, ?) = ?`)
    .bind(path, reference, now, id, expectedVersion, path, path, source).run();
  return (result.meta.changes ?? 0) === 1 ? now : null;
}

/** Draft-only Bluesky edits. Non-Bluesky drafts always publish to Facebook. */
export async function saveBlueskyDraft(
  db: D1Database, id: string, draft: BlueskyDraft | null, facebookEnabled: boolean,
): Promise<boolean> {
  await ensureSchema(db);
  const allowed = await db.prepare("SELECT status FROM posts WHERE id = ?").bind(id).first<{ status: PostStatus }>();
  if (!allowed || !["draft", "rejected"].includes(allowed.status)) return false;
  if (!draft) {
    await db.prepare("DELETE FROM bluesky_targets WHERE post_id = ? AND EXISTS (SELECT 1 FROM posts WHERE id = ? AND status IN ('draft','rejected'))")
      .bind(id, id).run();
    return true;
  }
  const result = await db.prepare(`INSERT INTO bluesky_targets (post_id, caption, images, video, patreon, facebook_enabled)
    SELECT ?, ?, ?, ?, ?, ? FROM posts WHERE id = ? AND status IN ('draft','rejected')
    ON CONFLICT(post_id) DO UPDATE SET
      caption = excluded.caption, images = excluded.images, video = excluded.video,
      patreon = excluded.patreon, facebook_enabled = excluded.facebook_enabled,
      status = 'draft', uri = NULL, cid = NULL, card_uri = NULL, permalink = NULL, error = NULL
    WHERE EXISTS (SELECT 1 FROM posts WHERE id = ? AND status IN ('draft','rejected'))`)
    .bind(id, draft.caption, JSON.stringify(draft.images),
      draft.video ? JSON.stringify(draft.video) : null,
      draft.patreon ? JSON.stringify(draft.patreon) : null, facebookEnabled ? 1 : 0, id, id).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function setBlueskyStatus(
  db: D1Database, id: string,
  patch: Partial<Pick<BlueskyTarget, "status" | "uri" | "cid" | "card_uri" | "permalink" | "error">>,
  onlyStatuses?: BlueskyStatus[],
): Promise<boolean> {
  await ensureSchema(db);
  const fields = Object.entries(patch);
  if (!fields.length) return false;
  const sets = fields.map(([k]) => k + " = ?").join(", ");
  const binds: unknown[] = [...fields.map(([, v]) => v ?? null), id];
  let sql = "UPDATE bluesky_targets SET " + sets + " WHERE post_id = ?";
  if (onlyStatuses?.length) {
    sql += " AND status IN (" + onlyStatuses.map(() => "?").join(",") + ")";
    binds.push(...onlyStatuses);
  }
  const result = await db.prepare(sql).bind(...binds).run();
  return (result.meta.changes ?? 0) > 0;
}

const BLUESKY_CLAIMABLE_TARGET = "(b.status = 'scheduled' OR (b.status = 'publishing' AND b.started_at <= ?))";
const BLUESKY_APPROVED_DUE_POST = `p.approved_at IS NOT NULL AND p.scheduled_at IS NOT NULL AND p.scheduled_at <= ?
  AND p.status IN ('publishing','scheduled','published','failed')`;
export const BLUESKY_DUE_FROM = `FROM posts p JOIN bluesky_targets b ON b.post_id = p.id
  WHERE ${BLUESKY_CLAIMABLE_TARGET} AND ${BLUESKY_APPROVED_DUE_POST}`;
export const blueskyClaimCutoff = (now: string): string => new Date(Date.parse(now) - 15 * 60_000).toISOString();

export async function claimDueBluesky(db: D1Database, id: string, now: string): Promise<boolean> {
  await ensureSchema(db);
  const result = await db.prepare(`UPDATE bluesky_targets AS b SET status = 'publishing', started_at = ?
    WHERE b.post_id = ? AND ${BLUESKY_CLAIMABLE_TARGET}
    AND EXISTS (SELECT 1 FROM posts p WHERE p.id = b.post_id AND ${BLUESKY_APPROVED_DUE_POST})`)
    .bind(now, id, blueskyClaimCutoff(now), now).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function dueBlueskyIds(db: D1Database, now: string): Promise<string[]> {
  await ensureSchema(db);
  const result = await db.prepare(`SELECT p.id AS id ${BLUESKY_DUE_FROM}
    ORDER BY p.scheduled_at LIMIT 20`).bind(blueskyClaimCutoff(now), now).all<{ id: string }>();
  return result.results.map((r) => r.id);
}

export async function claimFailedBluesky(db: D1Database, id: string): Promise<boolean> {
  await ensureSchema(db);
  const result = await db.prepare(`UPDATE bluesky_targets SET status = 'publishing', started_at = ?
    WHERE post_id = ? AND status = 'failed'
    AND EXISTS (SELECT 1 FROM posts WHERE id = ? AND approved_at IS NOT NULL)`)
    .bind(new Date().toISOString(), id, id).run();
  return (result.meta.changes ?? 0) > 0;
}

export interface ApprovalSnapshot {
  message: string;
  scheduledAt: Date | null;
  facebookEnabled: boolean;
  bluesky: BlueskyDraft | null;
  expectedUpdatedAt: string;
}

/** Save the exact human-selected targets and claim the draft in one transaction. */
export async function claimForPublish(db: D1Database, id: string, input: ApprovalSnapshot): Promise<boolean> {
  await ensureSchema(db);
  if (!input.facebookEnabled && !input.bluesky) throw new Error("Choose at least one target.");
  const { bluesky } = input;
  const target = bluesky
    ? db.prepare(`INSERT INTO bluesky_targets (post_id, caption, images, video, patreon, facebook_enabled)
        SELECT ?, ?, ?, ?, ?, ? FROM posts WHERE id = ? AND status = 'draft' AND updated_at = ?
        ON CONFLICT(post_id) DO UPDATE SET
          caption = excluded.caption, images = excluded.images, video = excluded.video, patreon = excluded.patreon,
          facebook_enabled = excluded.facebook_enabled, status = 'draft',
          uri = NULL, cid = NULL, card_uri = NULL, permalink = NULL, error = NULL, started_at = NULL`)
      .bind(id, bluesky.caption, JSON.stringify(bluesky.images),
        bluesky.video ? JSON.stringify(bluesky.video) : null,
        bluesky.patreon ? JSON.stringify(bluesky.patreon) : null, input.facebookEnabled ? 1 : 0,
        id, input.expectedUpdatedAt)
    : db.prepare(`DELETE FROM bluesky_targets WHERE post_id = ?
        AND EXISTS (SELECT 1 FROM posts WHERE id = ? AND status = 'draft' AND updated_at = ?)`)
      .bind(id, id, input.expectedUpdatedAt);
  const now = new Date().toISOString();
  // D1 batch is transactional. Concurrent requests cannot write different targets
  // between this target change and the draft-to-publishing claim. The losing
  // transaction sees a non-draft and both of its statements make no changes.
  const results = await db.batch([
    target,
    db.prepare(`UPDATE posts SET message = ?, scheduled_at = ?, status = 'publishing',
        approved_at = ?, error = NULL, updated_at = ?
        WHERE id = ? AND status = 'draft' AND updated_at = ?`)
      .bind(input.message, input.scheduledAt?.toISOString() ?? null, now, now, id, input.expectedUpdatedAt),
  ]);
  return (results[1].meta.changes ?? 0) === 1;
}

/**
 * Delete an unapproved draft/rejected post in one atomic statement.
 * Every guard lives in the DELETE itself, so no concurrent change can slip
 * between a caller's check and the removal:
 * - status must still be one of onlyIfStatus and approved_at must be NULL
 *   (an approved post is never deleted here, whatever its status says);
 * - when expectedUpdatedAt is given, the row must still be that exact
 *   version (the web editor's fence; MCP delete_draft passes none);
 * - a PIN-approved Instagram or Threads job (waiting, under way, unclear or
 *   published) keeps its post; only the owner's PIN-gated cancel releases it;
 * - a TikTok inbox transfer keeps its post unless TikTok definitively sent
 *   nothing: status 'rejected' (TikTok refused, no publish ID) or 'cleared'
 *   (owner checked TikTok and cleared it with the PIN), both with no
 *   publish_id. Every other state — transferring, processing, inbox_ready,
 *   transfer_complete, published_by_creator, failed, needs_review — is a
 *   record that media may already be on TikTok, and deleting the post would
 *   erase the only local evidence and invite a duplicate re-send.
 */
export async function deletePost(
  db: D1Database, id: string, onlyIfStatus: PostStatus[], expectedUpdatedAt?: string,
): Promise<boolean> {
  await ensureSchema(db);
  const res = await db
    .prepare(`DELETE FROM posts WHERE id = ? AND status IN (${onlyIfStatus.map(() => "?").join(", ")})
      AND approved_at IS NULL
      ${expectedUpdatedAt !== undefined ? "AND updated_at = ?" : ""}
      AND NOT EXISTS (SELECT 1 FROM instagram_jobs j WHERE j.post_id = posts.id AND j.status <> 'cancelled')
      AND NOT EXISTS (SELECT 1 FROM threads_jobs t WHERE t.post_id = posts.id AND t.status <> 'cancelled')
      AND NOT EXISTS (SELECT 1 FROM tiktok_jobs k WHERE k.post_id = posts.id AND k.status <> 'cancelled')
      AND NOT EXISTS (SELECT 1 FROM tiktok_inbox_transfers tt WHERE tt.post_id = posts.id
        AND NOT (tt.status IN ('rejected', 'cleared') AND tt.publish_id IS NULL))`)
    .bind(id, ...onlyIfStatus, ...(expectedUpdatedAt !== undefined ? [expectedUpdatedAt] : []))
    .run();
  if ((res.meta.changes ?? 0) > 0) {
    await db.prepare("DELETE FROM bluesky_targets WHERE post_id = ?").bind(id).run();
    await db.prepare("DELETE FROM instagram_targets WHERE post_id = ?").bind(id).run();
    await db.prepare("DELETE FROM threads_targets WHERE post_id = ?").bind(id).run();
    await db.prepare("DELETE FROM tiktok_jobs WHERE post_id = ?").bind(id).run();
    // Only a definitively nothing-sent transfer row can remain at this point.
    await db.prepare("DELETE FROM tiktok_inbox_transfers WHERE post_id = ?").bind(id).run();
    return true;
  }
  return false;
}

export async function audit(db: D1Database, actor: string, action: string, postId: string | null, detail?: string): Promise<void> {
  await ensureSchema(db);
  await db
    .prepare(`INSERT INTO audit (ts, actor, action, post_id, detail) VALUES (?, ?, ?, ?, ?)`)
    .bind(new Date().toISOString(), actor, action, postId, detail ?? null)
    .run();
}

/** Reject a draft, unless an approved Instagram or Threads job for it may still publish. */
export async function rejectDraft(db: D1Database, id: string, note: string | null): Promise<boolean> {
  await ensureSchema(db);
  const res = await db.prepare(`UPDATE posts SET status = 'rejected', note = ?, updated_at = ?
    WHERE id = ? AND status = 'draft' AND NOT ${igPending("posts")} AND NOT ${thPending("posts")} AND NOT ${ttPending("posts")}`).bind(note, new Date().toISOString(), id).run();
  return (res.meta.changes ?? 0) === 1;
}

/**
 * Record the first Open in X press with its audit line, in one transaction.
 * updated_at is left alone on purpose: the press changes no content, and
 * bumping it would make an open editor's next save fail the version fence.
 */
export async function markXOpened(db: D1Database, id: string, actor: string): Promise<boolean> {
  await ensureSchema(db);
  const now = new Date().toISOString();
  const [marked] = await db.batch([
    db.prepare(`UPDATE posts SET x_opened_at = ? WHERE id = ? AND x_opened_at IS NULL`).bind(now, id),
    db.prepare(`INSERT INTO audit (ts, actor, action, post_id, detail)
      SELECT ?, ?, 'x-opened', id, 'composer opened, posting is manual' FROM posts WHERE id = ? AND x_opened_at = ?
      AND NOT EXISTS (SELECT 1 FROM audit WHERE action = 'x-opened' AND post_id = ?)`).bind(now, actor, id, now, id),
  ]);
  return (marked.meta.changes ?? 0) > 0;
}

export interface AuditRow {
  ts: string;
  actor: string;
  action: string;
  post_id: string | null;
  detail: string | null;
}

export async function recentAudit(db: D1Database, limit = 30): Promise<AuditRow[]> {
  await ensureSchema(db);
  const { results } = await db.prepare(`SELECT * FROM audit ORDER BY ts DESC LIMIT ?`).bind(limit).all<AuditRow>();
  return results;
}

// --- PIN lockout: 5 wrong PINs in an hour locks approvals for that hour.

const PIN_WINDOW_MS = 60 * 60 * 1000;
export const PIN_MAX_FAILURES = 5;

export async function pinLocked(db: D1Database): Promise<boolean> {
  await ensureSchema(db);
  const since = Date.now() - PIN_WINDOW_MS;
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM pin_failures WHERE ts > ?`).bind(since).first<{ n: number }>();
  return (r?.n ?? 0) >= PIN_MAX_FAILURES;
}

export async function recordPinFailure(db: D1Database): Promise<void> {
  await ensureSchema(db);
  await db.batch([
    db.prepare(`INSERT INTO pin_failures (ts) VALUES (?)`).bind(Date.now()),
    db.prepare(`DELETE FROM pin_failures WHERE ts < ?`).bind(Date.now() - PIN_WINDOW_MS),
  ]);
}
