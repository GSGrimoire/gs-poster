// Issue #48: real signed-in, PIN-gated handler; all outbound traffic blocked.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createPost, ensureSchema, getPost, type Post, type BlueskyDraft } from "../src/db.ts";
import { ensureFacebookQueue } from "../src/facebook-queue.ts";
import { ensureTikTokSchema } from "../src/tiktok.ts";
import { ensureTikTokInboxSchema } from "../src/tiktok-inbox.ts";
import { csrfToken, makeSession, SESSION_COOKIE, type Session } from "../src/session.ts";
import type { Env } from "../src/env.ts";

const ORIGIN = "https://gs-poster.test";
const SECRET = "pending-media-test-cookie-secret";
const PIN = "975310"; // synthetic test-only value
const LOGIN = "GSGrimoire";
const signer = { COOKIE_SECRET: SECRET, ALLOWED_GITHUB_LOGINS: "gsgrimoire" } as Env;
let mf: Miniflare, db: D1Database, r2: R2Bucket;
let outbound = 0;

before(async () => {
  const out = await build({ entryPoints: ["test/fixtures/web-entry.ts"], bundle: true, format: "esm",
    platform: "neutral", target: "es2022", write: false, external: ["cloudflare:*", "node:*"],
    conditions: ["workerd", "worker", "browser"], mainFields: ["module", "main"], logLevel: "silent" });
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true, cf: false, script: out.outputFiles[0].text,
    compatibilityDate: "2026-09-01", compatibilityFlags: ["nodejs_compat"], d1Databases: ["DB"], r2Buckets: ["UPLOADS"],
    outboundService: async () => { outbound++; return new Response("blocked in test", { status: 599 }); },
    bindings: { COOKIE_SECRET: SECRET, ALLOWED_GITHUB_LOGINS: "gsgrimoire", APPROVE_PIN: PIN, TIMEZONE: "Europe/Copenhagen" } }));
  db = await mf.getD1Database("DB") as unknown as D1Database;
  r2 = await mf.getR2Bucket("UPLOADS") as unknown as R2Bucket;
  await ensureSchema(db); await ensureFacebookQueue(db); await ensureTikTokSchema(db); await ensureTikTokInboxSchema(db);
});
after(async () => { await mf?.dispose(); });

async function draft(opts: { label?: string; release?: string; facebook?: boolean; facebookImages?: string[]; bluesky?: Partial<BlueskyDraft> } = {}) {
  return createPost(db, { message: "Test caption", label: opts.label ?? "Slides pending", release: opts.release ?? "Test release",
    images: opts.facebookImages ?? [], facebook_enabled: opts.facebook ?? false,
    created_by: LOGIN, scheduled_at: new Date(Date.now() + 3 * 3600e3).toISOString(),
    bluesky: { caption: "Test Bluesky caption", images: [], patreon: null, ...opts.bluesky } });
}
async function request(p: Post, fields?: Record<string, string>, signedIn = true) {
  const headers: Record<string, string> = { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" };
  let csrf = "";
  if (signedIn) {
    const raw = await makeSession(signer, LOGIN);
    headers.Cookie = SESSION_COOKIE + "=" + raw;
    csrf = await csrfToken(signer, { login: LOGIN, raw } as Session);
  }
  if (fields === undefined) return mf.dispatchFetch(ORIGIN + "/post/" + p.id, { headers, redirect: "manual" });
  headers["Content-Type"] = "application/x-www-form-urlencoded";
  return mf.dispatchFetch(ORIGIN + "/post/" + p.id + "/approve", { method: "POST", headers, redirect: "manual",
    body: new URLSearchParams({ csrf, expected_updated_at: p.updated_at, target_bluesky: "1", pin: PIN, ...fields }).toString() });
}
async function unchanged(p: Post) {
  assert.deepEqual(await getPost(db, p.id), p);
  assert.equal(outbound, 0, "refusal must not contact a provider");
}
async function scheduled(p: Post) {
  const saved = await getPost(db, p.id);
  assert.equal(saved?.status, "scheduled");
  assert.equal(saved?.bluesky?.status, "scheduled");
  assert.ok(saved?.approved_at);
  assert.equal(saved?.scheduled_at, p.scheduled_at);
  assert.equal(outbound, 0, "future Bluesky approval must not publish immediately");
}

test("pending Bluesky text requires its own explicit override; Facebook override is not enough", async () => {
  const p = await draft();
  const page = await request(p);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /name="publish_bluesky_without_media" value="1"/);
  assert.doesNotMatch(html, /name="publish_without_media"/);
  const refused: Record<string, string>[] = [{}, { publish_without_media: "1" }, { publish_bluesky_without_media: "true" }];
  for (const fields of refused) {
    const response = await request(p, fields);
    assert.equal(response.status, 400);
    assert.match(await response.text(), /Bluesky has no images or video/);
    await unchanged(p);
  }
  const accepted = await request(p, { publish_bluesky_without_media: "1" });
  assert.equal(accepted.status, 200);
  await scheduled(p);
  assert.equal((await request(p, { publish_bluesky_without_media: "1" })).status, 409);
});

test("only selected targets count; mixed media-empty targets need independent confirmations", async () => {
  const p = await draft({ facebook: true });
  const fbOnlyAck = await request(p, { target_facebook: "1", publish_without_media: "1" });
  assert.equal(fbOnlyAck.status, 400);
  assert.match(await fbOnlyAck.text(), /Bluesky has no images or video/);
  await unchanged(p);
  const bsOnlyAck = await request(p, { target_facebook: "1", publish_bluesky_without_media: "1" });
  assert.equal(bsOnlyAck.status, 400);
  assert.match(await bsOnlyAck.text(), /Facebook has no images or video/);
  await unchanged(p);
  assert.equal((await request(p, { publish_bluesky_without_media: "1" })).status, 200);
  await scheduled(p);
});

test("pending release name and Facebook-only media cannot bypass the Bluesky guard", async () => {
  const p = await draft({ label: "Test release", release: "Slides pending", facebook: true,
    facebookImages: ["upload://" + "a".repeat(32) + ".png"] });
  const response = await request(p, {});
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Bluesky has no images or video/);
  await unchanged(p);
});

test("ordinary text, a Bluesky photo, and a Bluesky video do not need a pending-media override", async () => {
  const image = "upload://" + "b".repeat(32) + ".png";
  const video = "upload://" + "c".repeat(32) + ".mp4";
  await r2.put("uploads/" + image.slice(9), new Uint8Array([137,80,78,71,13,10,26,10]));
  await r2.put("uploads/" + video.slice(9), new Uint8Array([0,0,0,32,102,116,121,112,0,0,0,0]));
  const ordinary = await draft({ label: "Ordinary announcement" });
  const photo = await draft({ bluesky: { images: [{ url: image, alt: "Synthetic photo" }] } });
  const reel = await draft({ bluesky: { video: { url: video, alt: "Synthetic video" } } });
  for (const p of [ordinary, photo, reel]) {
    assert.doesNotMatch(await (await request(p)).text(), /name="publish_bluesky_without_media"/);
    assert.equal((await request(p, {})).status, 200);
    await scheduled(p);
  }
});

test("explicit override cannot bypass the stale version, CSRF, PIN or session gate", async () => {
  const p = await draft();
  const override = { publish_bluesky_without_media: "1" };
  assert.equal((await request(p, { ...override, expected_updated_at: "2000-01-01T00:00:00.000Z" })).status, 409);
  await unchanged(p);
  const badCsrf = await request(p, { ...override, csrf: "wrong" });
  assert.ok(badCsrf.status >= 400 && badCsrf.status < 500);
  await unchanged(p);
  assert.equal((await request(p, { ...override, pin: "wrong" })).status, 403);
  await unchanged(p);
  const unsigned = await request(p, override, false);
  assert.ok([302, 303, 401, 403].includes(unsigned.status));
  await unchanged(p);
});
