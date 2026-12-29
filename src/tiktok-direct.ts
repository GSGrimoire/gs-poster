/**
 * Scheduled TikTok Direct Post for the owner's own account (issue #149).
 *
 * The TikTok app is not audited and, for GS Poster, will not be: audit is a
 * GrowFox requirement. Unaudited Direct Post is therefore private only:
 * SELF_ONLY, the account must be set to private at posting time, at most
 * five users per 24 hours. The owner flips the landed post to Everyone in
 * TikTok afterwards. Nothing here claims public posting.
 *
 * Safety model, mirroring Instagram and Threads:
 * - Only the signed-in, PIN-gated approval creates a job. It freezes the
 *   caption, title, media, privacy, interaction and commercial toggles,
 *   auto-music preference and the TikTok account it was approved for.
 * - TikTok has no native scheduling, so cron fires at the approved time.
 *   Cron claims one due job with a lease, re-checks the account and fresh
 *   creator info, then crosses a one-way `sending` barrier before any
 *   TikTok call. The existing transfer claim row is created before media
 *   grants, so a second send is impossible.
 * - A definite TikTok refusal is recorded as rejected and may be retried
 *   by the owner with the PIN. An unclear outcome is never resent
 *   automatically; it is closed only by the PIN-gated checked action.
 * - No Model Context Protocol tool calls anything in this file.
 */
import type { Env } from "./env.ts";
import { audit, ensureSchema, getPost, tiktokMedia, TIKTOK_JOBS_DDL, type Post } from "./db.ts";
import { getTikTokCreatorOptions, tiktokConnection } from "./tiktok.ts";
import { canRetryTikTokTransfer, claimTikTokTransferForJob, ensureTikTokInboxSchema, getTikTokInboxTransfer } from "./tiktok-inbox.ts";
import { executeClaimedTikTokTransfer, validateTikTokPostOptions, type TikTokPostOptions } from "./tiktok-posting.ts";
import { esc } from "./html.ts";

export type TikTokJobStatus = "scheduled" | "preparing" | "sending" | "done" | "failed" | "cancelled";
export interface TikTokJob {
  post_id: string;
  status: TikTokJobStatus;
  media_type: "PHOTO" | "VIDEO";
  due_at: string;
  caption: string;
  title: string;
  media: string[];
  privacy: string;
  disable_comment: boolean;
  disable_duet: boolean;
  disable_stitch: boolean;
  auto_music: boolean;
  brand_organic: boolean;
  brand_content: boolean;
  ai_generated: boolean;
  error: string | null;
  ambiguous: boolean;
  lease_until: string | null;
  created_by: string;
  updated_at: string;
  open_id: string;
}
interface Row extends Omit<TikTokJob, "media" | "disable_comment" | "disable_duet" | "disable_stitch" |
  "auto_music" | "brand_organic" | "brand_content" | "ai_generated" | "ambiguous"> {
  media: string;
  disable_comment: number; disable_duet: number; disable_stitch: number;
  auto_music: number; brand_organic: number; brand_content: number;
  ai_generated: number; ambiguous: number;
}
const fromRow = (r: Row): TikTokJob => ({
  ...r, media: JSON.parse(r.media || "[]"),
  disable_comment: r.disable_comment === 1, disable_duet: r.disable_duet === 1,
  disable_stitch: r.disable_stitch === 1, auto_music: r.auto_music === 1,
  brand_organic: r.brand_organic === 1, brand_content: r.brand_content === 1,
  ai_generated: r.ai_generated === 1, ambiguous: r.ambiguous === 1,
});

let schemaReady = false;
export async function ensureTikTokJobs(db: D1Database): Promise<void> {
  if (schemaReady) return;
  await ensureSchema(db);
  await ensureTikTokInboxSchema(db);
  await db.batch([
    db.prepare(TIKTOK_JOBS_DDL),
    db.prepare("CREATE INDEX IF NOT EXISTS tiktok_jobs_due ON tiktok_jobs(status, due_at)"),
  ]);
  schemaReady = true;
}

export async function getTikTokJob(db: D1Database, postId: string): Promise<TikTokJob | null> {
  await ensureTikTokJobs(db);
  const row = await db.prepare("SELECT * FROM tiktok_jobs WHERE post_id = ?").bind(postId).first<Row>();
  return row ? fromRow(row) : null;
}

/** An approved job that may still publish or whose result is unclear. */
export function tiktokJobPending(job: TikTokJob | null): boolean {
  return !!job && job.status !== "cancelled" && job.status !== "done";
}

/** Why a PIN-free draft change would be refused, or null when it is allowed. */
export function tiktokFreezeProblem(job: TikTokJob | null, cur: Post,
  next: { scheduled_at: string | null; tiktok_enabled: boolean; tiktok_mode?: string }): string | null {
  if (!tiktokJobPending(job)) return null;
  if (next.scheduled_at !== cur.scheduled_at)
    return "This post is approved for TikTok Direct Post, so its time is locked. Move it in the calendar with your PIN, or cancel TikTok with your PIN first.";
  if (!next.tiktok_enabled)
    return "This post is approved for TikTok Direct Post, so TikTok cannot be switched off here. Cancel it with your PIN in the TikTok card first.";
  if (next.tiktok_mode !== undefined && next.tiktok_mode !== (cur.tiktok_mode ?? "inbox"))
    return "This post is approved for TikTok Direct Post, so its TikTok mode is locked. Cancel it with your PIN in the TikTok card first.";
  return null;
}

export interface TikTokDirectChoices {
  privacy: string;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  commercialDisclosure: boolean;
  brandOrganic: boolean;
  brandContent: boolean;
  autoMusic: boolean;
  aiGenerated: boolean;
}

/**
 * Validate the owner's Direct Post choices against fresh creator info.
 * Throws with a plain reason; sends nothing. Privacy must be manually
 * selected, and while the app is unaudited only SELF_ONLY is accepted.
 */
export async function checkTikTokDirectChoices(
  env: Env, mediaType: "PHOTO" | "VIDEO", choices: TikTokDirectChoices,
): Promise<{ openId: string; options: TikTokPostOptions }> {
  if (!choices.privacy)
    throw new Error("Choose a TikTok privacy level. There is no default: while this app is unaudited, only Only me can be sent, and you change it to Everyone in TikTok after it lands.");
  if (choices.commercialDisclosure && !choices.brandOrganic && !choices.brandContent)
    throw new Error("You turned on commercial content disclosure, so tick Your brand, Paid partnership, or both. Or turn disclosure off.");
  if (!choices.commercialDisclosure && (choices.brandOrganic || choices.brandContent))
    throw new Error("Turn on commercial content disclosure before choosing Your brand or Paid partnership.");
  const conn = await tiktokConnection(env.DB);
  if (!conn) throw new Error("Connect TikTok first (TikTok settings).");
  if (!conn.scopes.split(",").includes("video.publish"))
    throw new Error("The TikTok connection lacks Direct Post permission (video.publish). Reconnect in TikTok settings and consent to it, or use Send to TikTok inbox.");
  const creator = await getTikTokCreatorOptions(env);
  if (!creator.privacy_level_options.includes(choices.privacy))
    throw new Error("That privacy option is not currently available for this TikTok account. Reload and choose from the options TikTok reports.");
  const options: TikTokPostOptions = {
    mode: "DIRECT_POST", mediaType, caption: "", title: "", privacy: choices.privacy,
    // Interaction toggles start off in the form; the owner's tick allows.
    // TikTok account settings that disable an interaction always win.
    disableComment: creator.comment_disabled || !choices.allowComment,
    disableDuet: creator.duet_disabled || !choices.allowDuet,
    disableStitch: creator.stitch_disabled || !choices.allowStitch,
    autoMusic: mediaType === "PHOTO" && choices.autoMusic,
    brandOrganic: choices.brandOrganic, brandContent: choices.brandContent,
    aiGenerated: choices.aiGenerated,
  };
  validateTikTokPostOptions({ ...options, title: mediaType === "PHOTO" ? "x" : "" });
  return { openId: conn.open_id, options };
}

/**
 * Validate Direct Post choices for this draft without queueing anything.
 * Mixed approvals call this before any sibling is sent or queued, so a
 * TikTok validation failure cannot leave a partial approval behind.
 */
export async function validateTikTokDirectApproval(
  env: Env, post: Post, choices: TikTokDirectChoices,
): Promise<{ openId: string; options: TikTokPostOptions; mediaType: "PHOTO" | "VIDEO"; refs: string[]; caption: string; title: string }> {
  if (!post.tiktok_enabled || (post.tiktok_mode ?? "inbox") !== "direct")
    throw new Error("This draft is not set to TikTok Direct Post. Save the mode in the TikTok card first.");
  const media = tiktokMedia(post);
  const mediaType = media.video ? "VIDEO" : "PHOTO";
  const refs = media.video ? [media.video] : media.images;
  if (!refs.length) throw new Error("Add photos or a video for TikTok first.");
  const caption = post.tiktok_caption ?? post.message;
  const title = (post.tiktok_title ?? "").trim();
  const { openId, options } = await checkTikTokDirectChoices(env, mediaType, choices);
  validateTikTokPostOptions({ ...options, caption, title });
  return { openId, options, mediaType, refs, caption, title };
}

/**
 * Called only from the PIN-gated approval, fenced on the reviewed version.
 * Freezes the Direct Post. A cancelled job may be replaced; any other
 * existing job blocks a second approval.
 */
export async function queueTikTokDirectOnApproval(
  env: Env, postId: string, expectedVersion: string, dueAt: Date, actor: string,
  choices: TikTokDirectChoices,
): Promise<TikTokJob> {
  const post = await getPost(env.DB, postId);
  if (!post || post.updated_at !== expectedVersion || post.status !== "draft")
    throw new Error("The draft changed. Reload before approving.");
  const { openId, options, mediaType, refs, caption, title } =
    await validateTikTokDirectApproval(env, post, choices);
  await ensureTikTokJobs(env.DB);
  const now = new Date().toISOString();
  const res = await env.DB.prepare(`INSERT INTO tiktok_jobs
      (post_id, status, media_type, due_at, caption, title, media, privacy,
       disable_comment, disable_duet, disable_stitch, auto_music, brand_organic,
       brand_content, ai_generated, created_by, updated_at, open_id)
    SELECT ?, 'scheduled', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM posts
      WHERE id = ? AND updated_at = ? AND status = 'draft' AND tiktok_enabled = 1 AND tiktok_mode = 'direct'
    ON CONFLICT(post_id) DO UPDATE SET status = 'scheduled', media_type = excluded.media_type,
      due_at = excluded.due_at, caption = excluded.caption, title = excluded.title,
      media = excluded.media, privacy = excluded.privacy,
      disable_comment = excluded.disable_comment, disable_duet = excluded.disable_duet,
      disable_stitch = excluded.disable_stitch, auto_music = excluded.auto_music,
      brand_organic = excluded.brand_organic, brand_content = excluded.brand_content,
      ai_generated = excluded.ai_generated, error = NULL, ambiguous = 0, lease_until = NULL,
      created_by = excluded.created_by, updated_at = excluded.updated_at, open_id = excluded.open_id
    WHERE tiktok_jobs.status = 'cancelled'`)
    .bind(postId, mediaType, dueAt.toISOString(), caption, title, JSON.stringify(refs), options.privacy,
      options.disableComment ? 1 : 0, options.disableDuet ? 1 : 0, options.disableStitch ? 1 : 0,
      options.autoMusic ? 1 : 0, options.brandOrganic ? 1 : 0, options.brandContent ? 1 : 0,
      options.aiGenerated ? 1 : 0, actor, now, openId, postId, expectedVersion).run();
  if ((res.meta.changes ?? 0) !== 1)
    throw new Error("TikTok Direct Post could not be queued: the draft changed or a job already exists. Reload and check the TikTok card.");
  await audit(env.DB, actor, "tiktok-direct-queued", postId,
    mediaType + " " + options.privacy + " at " + dueAt.toISOString());
  return (await getTikTokJob(env.DB, postId))!;
}

/** PIN-gated: stop a job that has not crossed the sending barrier. Sends nothing. */
export async function cancelTikTokJob(env: Env, postId: string, actor: string): Promise<boolean> {
  await ensureTikTokJobs(env.DB);
  const now = new Date().toISOString();
  const res = await env.DB.prepare(`UPDATE tiktok_jobs SET status = 'cancelled', lease_until = NULL, updated_at = ?
    WHERE post_id = ? AND (status = 'scheduled' OR (status = 'failed' AND ambiguous = 0)
      OR (status = 'preparing' AND (lease_until IS NULL OR lease_until < ?)))`)
    .bind(now, postId, now).run();
  if ((res.meta.changes ?? 0) !== 1) return false;
  await audit(env.DB, actor, "tiktok-direct-cancelled", postId);
  return true;
}

/** Stop a waiting job as part of a combined schedule cancellation. */
export async function cancelScheduledTikTok(db: D1Database, postId: string): Promise<boolean> {
  await ensureTikTokJobs(db);
  const now = new Date().toISOString();
  const res = await db.prepare(`UPDATE tiktok_jobs SET status = 'cancelled', lease_until = NULL, updated_at = ?
    WHERE post_id = ? AND status = 'scheduled'`).bind(now, postId).run();
  return (res.meta.changes ?? 0) === 1;
}

/**
 * PIN-gated retry, only when nothing may have reached TikTok: a failure
 * before the barrier, or a definite TikTok refusal recorded on the
 * transfer row. An unclear outcome is never retried here.
 */
export async function retryTikTokJob(env: Env, postId: string, actor: string): Promise<boolean> {
  await ensureTikTokJobs(env.DB);
  const transfer = await getTikTokInboxTransfer(env.DB, postId);
  // Same retryable definition approval and the transfer claim use: a
  // provider-confirmed FAILED transfer with a retryable code may be resent.
  const nothingSent = !transfer || canRetryTikTokTransfer(transfer);
  if (!nothingSent) return false;
  const now = new Date().toISOString();
  const res = await env.DB.prepare(`UPDATE tiktok_jobs SET status = 'scheduled', due_at = ?,
      error = NULL, ambiguous = 0, lease_until = NULL, updated_at = ?
    WHERE post_id = ? AND status = 'failed' AND ambiguous = 0`)
    .bind(now, now, postId).run();
  if ((res.meta.changes ?? 0) !== 1) return false;
  await audit(env.DB, actor, "tiktok-direct-retry", postId);
  return true;
}

/** PIN-gated: owner checked TikTok and the unclear post is not there. Sends nothing. */
export async function closeAmbiguousTikTokJob(env: Env, postId: string, actor: string): Promise<boolean> {
  await ensureTikTokJobs(env.DB);
  const now = new Date().toISOString();
  const res = await env.DB.prepare(`UPDATE tiktok_jobs SET status = 'cancelled', lease_until = NULL, updated_at = ?
    WHERE post_id = ? AND status = 'failed' AND ambiguous = 1`)
    .bind(now, postId).run();
  if ((res.meta.changes ?? 0) !== 1) return false;
  await audit(env.DB, actor, "tiktok-direct-closed", postId, "owner checked TikTok, post absent");
  return true;
}

const CLAIM_MS = 3 * 60_000;
const SEND_LEASE_MS = 10 * 60_000;

/** Cron entry: sweep interrupted sends, then send at most one due job. */
export async function processTikTokBatch(env: Env, now = new Date()): Promise<void> {
  await ensureTikTokJobs(env.DB);
  const iso = now.toISOString();
  // A sending job whose send lease expired was interrupted after the
  // one-way barrier: it may exist on TikTok. Mark it unclear for the owner,
  // never resend it. A live sending job is left alone.
  await env.DB.prepare(`UPDATE tiktok_jobs SET status = 'failed', ambiguous = 1,
      error = 'Sending was interrupted after the point of no return, so this post may or may not be on TikTok. Check TikTok, then close this attempt with your PIN. GS Poster will not send it again.',
      lease_until = NULL, updated_at = ?
    WHERE status = 'sending' AND (lease_until IS NULL OR lease_until < ?)`).bind(iso, iso).run();
  // A preparing job whose lease expired crashed before the barrier: nothing
  // was sent, so it may be claimed again.
  const candidate = await env.DB.prepare(`SELECT post_id FROM tiktok_jobs
    WHERE due_at <= ? AND (status = 'scheduled'
      OR (status = 'preparing' AND (lease_until IS NULL OR lease_until < ?)))
    ORDER BY due_at LIMIT 1`).bind(iso, iso).first<{ post_id: string }>();
  if (!candidate) return;
  const lease = new Date(now.getTime() + CLAIM_MS).toISOString();
  const claimed = await env.DB.prepare(`UPDATE tiktok_jobs SET status = 'preparing', lease_until = ?, updated_at = ?
    WHERE post_id = ? AND due_at <= ? AND (status = 'scheduled'
      OR (status = 'preparing' AND (lease_until IS NULL OR lease_until < ?)))`)
    .bind(lease, iso, candidate.post_id, iso, iso).run();
  if ((claimed.meta.changes ?? 0) !== 1) return;
  const job = (await getTikTokJob(env.DB, candidate.post_id))!;
  let currentLease = lease;
  let barrierCrossed = false;
  const fail = async (message: string, ambiguous = false) => {
    const res = await env.DB.prepare(`UPDATE tiktok_jobs SET status = 'failed', error = ?, ambiguous = ?,
        lease_until = NULL, updated_at = ? WHERE post_id = ? AND status IN ('preparing','sending')
        AND lease_until = ?`)
      .bind(message, ambiguous ? 1 : 0, new Date().toISOString(), job.post_id, currentLease).run();
    if ((res.meta.changes ?? 0) === 1)
      await audit(env.DB, "cron", "tiktok-direct-failed", job.post_id, message).catch(() => undefined);
  };
  try {
    const conn = await tiktokConnection(env.DB);
    if (!conn) return fail("TikTok is no longer connected, so nothing was sent. Reconnect in TikTok settings, then retry with your PIN.");
    if (conn.open_id !== job.open_id)
      return fail("This post was approved for a different TikTok account than the one connected now, so nothing was sent. Reconnect the approved account, or cancel with your PIN and approve again.");
    if (!conn.scopes.split(",").includes("video.publish"))
      return fail("The TikTok connection no longer grants Direct Post permission (video.publish), so nothing was sent. Reconnect and consent to it, then retry with your PIN.");
    const existing = await getTikTokInboxTransfer(env.DB, job.post_id);
    if (existing && !canRetryTikTokTransfer(existing))
      return fail("A TikTok transfer already exists for this post (" + existing.status.replaceAll("_", " ") +
        "), so nothing was sent again. Check the TikTok card before doing anything else.", true);
    // Fresh creator info before every direct post, as TikTok requires.
    const creator = await getTikTokCreatorOptions(env);
    if (!creator.privacy_level_options.includes(job.privacy))
      return fail("TikTok no longer offers the approved privacy option for this account, so nothing was sent. Cancel with your PIN and approve again.");
    const options: TikTokPostOptions = {
      mode: "DIRECT_POST", mediaType: job.media_type, caption: job.caption, title: job.title,
      privacy: job.privacy,
      disableComment: creator.comment_disabled || job.disable_comment,
      disableDuet: creator.duet_disabled || job.disable_duet,
      disableStitch: creator.stitch_disabled || job.disable_stitch,
      autoMusic: job.media_type === "PHOTO" && job.auto_music,
      brandOrganic: job.brand_organic, brandContent: job.brand_content,
      aiGenerated: job.ai_generated,
    };
    validateTikTokPostOptions(options);
    // One-way barrier with its own send lease: after this, no automatic
    // retry, whatever happens. An expired send lease is swept to unclear.
    const sendLease = new Date(Date.now() + SEND_LEASE_MS).toISOString();
    const barrier = await env.DB.prepare(`UPDATE tiktok_jobs SET status = 'sending',
        lease_until = ?, updated_at = ?
      WHERE post_id = ? AND status = 'preparing' AND lease_until = ?`)
      .bind(sendLease, new Date().toISOString(), job.post_id, lease).run();
    if ((barrier.meta.changes ?? 0) !== 1) return;
    barrierCrossed = true;
    currentLease = sendLease;
    const when = await claimTikTokTransferForJob(env.DB, job.post_id,
      JSON.stringify(job.media), job.created_by, job.media_type);
    await executeClaimedTikTokTransfer(env, job.post_id, job.created_by, options, job.media, when);
    const done = await env.DB.prepare(`UPDATE tiktok_jobs SET status = 'done', error = NULL, lease_until = NULL, updated_at = ?
      WHERE post_id = ? AND status = 'sending' AND lease_until = ?`)
      .bind(new Date().toISOString(), job.post_id, sendLease).run();
    if ((done.meta.changes ?? 0) === 1)
      await audit(env.DB, "cron", "tiktok-direct-sent", job.post_id,
        job.media_type + " " + job.privacy + "; private until flipped in TikTok").catch(() => undefined);
  } catch (error) {
    const transfer = await getTikTokInboxTransfer(env.DB, job.post_id).catch(() => null);
    // Before the barrier nothing was sent. After it, only a definite refusal
    // or a provider-confirmed retryable failure is safe to retry.
    const definite = !barrierCrossed || (!!transfer && canRetryTikTokTransfer(transfer));
    await fail((error instanceof Error ? error.message : String(error)) +
      (definite ? " Nothing reached TikTok; fix the cause and retry with your PIN."
        : " The outcome is unclear, so GS Poster will not send it again. Check TikTok, then close or clear the attempt with your PIN."),
      !definite);
  }
}

export function tiktokJobCard(job: TikTokJob | null, postId: string, csrf: string,
  when: (iso: string) => string): string {
  if (!job || job.status === "cancelled") return "";
  const hidden = `<input type="hidden" name="csrf" value="${esc(csrf)}">`;
  const pin = (id: string) => `<label for="${id}">Approval PIN</label><input id="${id}" name="pin" type="password" required>`;
  const parts: string[] = [
    `<div class="card"><h2>TikTok Direct Post</h2>`,
    `<p>Status: <strong>${esc(job.status)}</strong>. Approved for ${esc(when(job.due_at))}, ` +
      `${job.media_type === "VIDEO" ? "video" : job.media.length + "-photo carousel"}, privacy ${esc(job.privacy)}.</p>`,
    `<p class="hint">Approved caption, media and choices are frozen: editing the draft now does not change what this job will post. Cancel with your PIN and approve again to change them.</p>`,
    `<p class="hint">This app is not audited, so Direct Post lands as a private Only me post and the TikTok account must be set to private when it posts. After it lands, change the post to Everyone in TikTok. Refresh the transfer status below to see TikTok processing.</p>`,
  ];
  if (job.error) parts.push(`<p class="notice err">${esc(job.error)}</p>`);
  if (job.status === "scheduled" || (job.status === "failed" && !job.ambiguous))
    parts.push(`<form method="post" action="/post/${esc(postId)}/tiktok-direct-cancel">${hidden}${pin("tt-cancel-pin")}` +
      `<button type="submit">Cancel TikTok Direct Post (sends nothing)</button></form>`);
  if (job.status === "failed" && !job.ambiguous)
    parts.push(`<form method="post" action="/post/${esc(postId)}/tiktok-direct-retry">${hidden}${pin("tt-retry-pin")}` +
      `<button type="submit">Retry TikTok Direct Post now</button></form>`);
  if (job.status === "sending" || job.status === "preparing")
    parts.push(`<p class="hint">Posting now. If this does not finish, GS Poster will mark the result unclear rather than send it again.</p>`);
  if (job.status === "failed" && job.ambiguous)
    parts.push(`<form method="post" action="/post/${esc(postId)}/tiktok-direct-close">${hidden}` +
      `<label><input type="checkbox" name="confirmed_not_on_tiktok" value="1" required> I checked TikTok and this post is not there.</label>` +
      `${pin("tt-close-pin")}<button type="submit">Close this attempt (sends nothing)</button></form>`);
  parts.push("</div>");
  return parts.join("");
}
