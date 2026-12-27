import { BLUESKY_DUE_FROM, blueskyClaimCutoff } from "./db.ts";
import type { Env } from "./env.ts";
import { FACEBOOK_DUE_FROM, facebookClaimCutoff, processFacebookUploadBatch } from "./facebook-queue.ts";
import { INSTAGRAM_WORK_EXISTS, instagramConfigured, processInstagramBatch } from "./instagram-publish.ts";
import { publishDueBluesky } from "./publish.ts";
import { runThreadsCron } from "./threads-publish.ts";
import { processTikTokBatch } from "./tiktok-direct.ts";

const HAS_SCHEDULED_WORK = `SELECT (
  EXISTS (SELECT 1 ${FACEBOOK_DUE_FROM})
  OR EXISTS (SELECT 1 ${BLUESKY_DUE_FROM})
  OR (? = 1 AND (${INSTAGRAM_WORK_EXISTS}))
  OR EXISTS (SELECT 1 FROM tiktok_jobs WHERE due_at <= ?
    AND (status = 'scheduled' OR (status = 'preparing' AND (lease_until IS NULL OR lease_until < ?))))
  OR EXISTS (SELECT 1 FROM tiktok_jobs WHERE status = 'sending'
    AND (lease_until IS NULL OR lease_until < ?))
) AS has_work`;

export async function processScheduledWork(env: Env): Promise<void> {
  // One platform failure must not prevent the other approved queues from running.
  let failed = false;
  if (await hasDueWork(env)) {
    try { await processFacebookUploadBatch(env); }
    catch { failed = true; console.error("Facebook upload batch failed."); }
    try { await publishDueBluesky(env); }
    catch { failed = true; console.error("Bluesky scheduled batch failed."); }
    try { await processInstagramBatch(env); }
    catch { failed = true; console.error("Instagram scheduled batch failed."); }
    // TikTok Direct Post has no native scheduling: cron fires approved jobs
    // at their time. The probe above includes due TikTok jobs.
    try { await processTikTokBatch(env); }
    catch { failed = true; console.error("TikTok scheduled batch failed."); }
  }
  // Threads runs on every tick, outside the idle probe: it also renews the
  // Threads sign-in, which must not wait for a due post. Renewal and
  // publishing are separate: a failed renewal must not hold back due posts
  // while the current sign-in is still valid.
  try { await runThreadsCron(env); }
  catch { failed = true; console.error("Threads scheduled batch failed."); }
  if (failed) throw new Error("One or more scheduled publication batches failed.");
}

/** False only when the probe proves there is no Facebook, Bluesky, Instagram or TikTok work. */
async function hasDueWork(env: Env): Promise<boolean> {
  const now = new Date();
  const iso = now.toISOString();
  try {
    const pending = await env.DB.prepare(HAS_SCHEDULED_WORK)
      .bind(facebookClaimCutoff(now), blueskyClaimCutoff(iso), iso, Number(instagramConfigured(env)),
        iso, iso, iso, iso, iso, iso, iso).first<number>("has_work");
    return pending !== 0;
  } catch {
    // A fresh or older database may lack a table or column. The existing
    // batches handle their own setup. A probe error must not starve them.
    console.warn("Scheduled work lookup failed. Running the platform batches.");
    return true;
  }
}
