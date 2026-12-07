// Sibling version fences (PR #124, ChatGPT-2's #115 finding). A competing
// writer can commit the same millisecond version that a losing batch is about
// to use. The losing batch must then change nothing: no sibling write may
// depend only on the generated version. Real D1 in workerd; synthetic data.
import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import {
  createPost, ensureSchema, getPost, reopenCancelledDraft, reopenFailedDraft, replacePreparedVideoReference,
  saveEditorDraft, updateCalendarCaptions, updateCalendarTime, type BlueskyDraft, type EditorDraft,
} from "../src/db.ts";

let mf: Miniflare;
let db: D1Database;
// The winner's version is in the future, so the loser's computed next version
// (max(now, expected + 1 ms)) is exactly the winner's: a same-millisecond collision.
const WINNER = "2030-01-01T00:00:00.000Z";
const STALE = "2029-12-31T23:59:59.999Z";
const SOURCE = "https://raw.githubusercontent.com/GoofySpook/GSImageLibrary/main/test/clip.mp4";
const UPLOAD = "upload://" + "a".repeat(32) + ".mp4";

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true, cf: false,
    script: "export default { fetch() { return new Response('fence tests'); } };",
    compatibilityDate: "2026-09-01", d1Databases: ["DB"] }));
  db = await mf.getD1Database("DB") as unknown as D1Database;
  await ensureSchema(db);
});
after(async () => { await mf?.dispose(); });
beforeEach(async () => {
  for (const t of ["instagram_jobs", "instagram_targets", "bluesky_targets", "posts"]) await db.prepare(`DELETE FROM ${t}`).run();
});

async function seed(status: string, opts: { scheduled_at?: string | null } = {}) {
  const p = await createPost(db, { message: "Cave. Free in the Archive.", images: [], scheduled_at: opts.scheduled_at ?? null,
    created_by: "test", bluesky: { caption: "Original Bluesky", images: [], video: null, patreon: null } });
  await db.prepare("UPDATE posts SET status = ?, updated_at = ? WHERE id = ?").bind(status, WINNER, p.id).run();
  return p.id;
}
const bluesky = (id: string) => db.prepare("SELECT caption, status, video FROM bluesky_targets WHERE post_id = ?").bind(id)
  .first<{ caption: string; status: string; video: string | null }>();
const instagram = (id: string) => db.prepare("SELECT caption, video FROM instagram_targets WHERE post_id = ?").bind(id)
  .first<{ caption: string; video: string | null }>();
async function addInstagram(id: string, video: string | null = null) {
  await db.prepare("INSERT INTO instagram_targets (post_id, caption, frame, items, video, status) VALUES (?, 'Original IG', '1:1', '[]', ?, 'draft')")
    .bind(id, video).run();
}
async function addInstagramJob(id: string, due: string) {
  await db.prepare(`INSERT INTO instagram_jobs (post_id, status, kind, due_at, caption, frame, created_by, updated_at)
    VALUES (?, 'scheduled', 'IMAGE', ?, 'Original IG', '1:1', 'test', ?)`).bind(id, due, WINNER).run();
}
function editor(over: Partial<EditorDraft> = {}): EditorDraft {
  return { message: "Edited", tiktok_caption: null, tiktok_title: null, bluesky_enabled: true, instagram_enabled: false,
    images: [], tiktok_images: null, video: null, tiktok_video: null, facebook_enabled: true, tiktok_enabled: false,
    scheduled_at: null, label: null, release: null, ...over };
}
const sky = (caption: string): BlueskyDraft => ({ caption, images: [], video: null, patreon: null });

test("calendar move: a losing move cannot shift the waiting Instagram job", async () => {
  const id = await seed("draft");
  await addInstagramJob(id, "2030-02-01T10:00:00.000Z");
  assert.equal(await updateCalendarTime(db, id, "2030-03-01T10:00:00.000Z", STALE, false), false);
  const due = await db.prepare("SELECT due_at FROM instagram_jobs WHERE post_id = ?").bind(id).first<{ due_at: string }>();
  assert.equal(due!.due_at, "2030-02-01T10:00:00.000Z");
  // Control: the current version moves both.
  assert.equal(await updateCalendarTime(db, id, "2030-03-01T10:00:00.000Z", WINNER, false), true);
  const moved = await db.prepare("SELECT due_at FROM instagram_jobs WHERE post_id = ?").bind(id).first<{ due_at: string }>();
  assert.equal(moved!.due_at, "2030-03-01T10:00:00.000Z");
});

test("caption edit: a losing edit cannot change the Bluesky caption", async () => {
  const id = await seed("draft");
  const post = (await getPost(db, id))!;
  assert.equal(await updateCalendarCaptions(db, { ...post, updated_at: STALE }, "Stale", "Stale Bluesky", false), false);
  assert.equal((await bluesky(id))!.caption, "Original Bluesky");
  assert.equal(await updateCalendarCaptions(db, post, "Fresh", "Fresh Bluesky", false), true);
  assert.equal((await bluesky(id))!.caption, "Fresh Bluesky");
});

test("reopen cancelled: a losing reopen cannot reset the Bluesky target", async () => {
  const id = await seed("draft");
  await db.prepare("UPDATE bluesky_targets SET status = 'cancelled' WHERE post_id = ?").bind(id).run();
  assert.equal(await reopenCancelledDraft(db, id, STALE), false);
  assert.equal((await bluesky(id))!.status, "cancelled");
  await db.prepare("UPDATE posts SET status = 'cancelled' WHERE id = ?").bind(id).run();
  assert.equal(await reopenCancelledDraft(db, id, WINNER), true);
  assert.equal((await bluesky(id))!.status, "draft");
});

test("reopen failed: a losing reopen cannot reset the Bluesky target", async () => {
  const id = await seed("draft");
  await db.prepare("UPDATE bluesky_targets SET status = 'failed' WHERE post_id = ?").bind(id).run();
  assert.equal(await reopenFailedDraft(db, id, { reconciled: false, expectedVersion: STALE }), null);
  assert.equal((await bluesky(id))!.status, "failed");
  await db.prepare("UPDATE posts SET status = 'failed' WHERE id = ?").bind(id).run();
  assert.ok(await reopenFailedDraft(db, id, { reconciled: false, expectedVersion: WINNER }));
  assert.equal((await bluesky(id))!.status, "draft");
});

test("prepared video, Bluesky: a losing replacement cannot swap the video", async () => {
  const id = await seed("draft");
  await db.prepare("UPDATE bluesky_targets SET video = json_object('url', ?, 'alt', 'A cave') WHERE post_id = ?").bind(SOURCE, id).run();
  assert.equal(await replacePreparedVideoReference(db, id, "bluesky", SOURCE, UPLOAD, STALE), null);
  assert.equal(JSON.parse((await bluesky(id))!.video!).url, SOURCE);
  assert.ok(await replacePreparedVideoReference(db, id, "bluesky", SOURCE, UPLOAD, WINNER));
  assert.equal(JSON.parse((await bluesky(id))!.video!).url, UPLOAD);
});

test("prepared video, Instagram: a losing replacement cannot swap the video", async () => {
  const id = await seed("draft");
  await addInstagram(id, SOURCE);
  assert.equal(await replacePreparedVideoReference(db, id, "instagram", SOURCE, UPLOAD, STALE), null);
  assert.equal((await instagram(id))!.video, SOURCE);
  assert.ok(await replacePreparedVideoReference(db, id, "instagram", SOURCE, UPLOAD, WINNER));
  assert.equal((await instagram(id))!.video, UPLOAD);
});

test("editor save: a losing save cannot upsert Bluesky or delete Instagram", async () => {
  const id = await seed("draft");
  await addInstagram(id);
  assert.equal(await saveEditorDraft(db, id, STALE, editor(), sky("Stale Bluesky"), null), null);
  assert.equal((await bluesky(id))!.caption, "Original Bluesky");
  assert.ok(await instagram(id), "the Instagram target was not deleted");
  assert.equal((await getPost(db, id))!.message, "Cave. Free in the Archive.");
});

test("editor save: siblings stay frozen while an approved Instagram job is pending", async () => {
  const id = await seed("draft", { scheduled_at: "2030-02-01T10:00:00.000Z" });
  await addInstagram(id);
  await addInstagramJob(id, "2030-02-01T10:00:00.000Z");
  // A new time (or Instagram switched off) is refused, and the refusal must
  // also stop the sibling writes that now run before the post update.
  const moved = editor({ scheduled_at: "2030-03-01T10:00:00.000Z", instagram_enabled: true });
  assert.equal(await saveEditorDraft(db, id, WINNER, moved, sky("Changed Bluesky"), null), null);
  assert.equal((await bluesky(id))!.caption, "Original Bluesky");
  assert.ok(await instagram(id));
  // Control: same time and Instagram kept on saves.
  const kept = editor({ scheduled_at: "2030-02-01T10:00:00.000Z", instagram_enabled: true });
  assert.ok(await saveEditorDraft(db, id, WINNER, kept, sky("Changed Bluesky"),
    { caption: "Changed IG", frame: "1:1", items: [] }));
  assert.equal((await bluesky(id))!.caption, "Changed Bluesky");
  assert.equal((await instagram(id))!.caption, "Changed IG");
});

test("editor save: a rejected post saves back to draft, with an absent Instagram target and a Bluesky update", async () => {
  const id = await seed("rejected");
  const version = await saveEditorDraft(db, id, WINNER, editor(), sky("Fresh Bluesky"), null);
  assert.ok(version);
  const post = (await getPost(db, id))!;
  assert.equal(post.status, "draft");
  assert.equal(post.updated_at, version);
  assert.equal((await bluesky(id))!.caption, "Fresh Bluesky");
  assert.equal(await instagram(id), null);
});
