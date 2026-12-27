/** Manually initiated TikTok inbox transfers. They never directly publish videos.
 * Existing media is read from the same private store as Facebook/Bluesky.
 */
import type {Env} from "./env.ts";
import {getPost,audit,tiktokMedia,TIKTOK_INBOX_TRANSFERS_DDL} from "./db.ts";
import {fetchVideo,INITIAL_VIDEO_MAX_BYTES} from "./video.ts";
import {tiktokAccessToken,tiktokConnection} from "./tiktok.ts";
import {ensureTikTokMediaSchema} from "./tiktok-media.ts";

export type TikTokInboxStatus = "transferring"|"transfer_complete"|"inbox_ready"|"processing"|"published_by_creator"|"failed"|"needs_review"|"rejected"|"cleared";

/** TikTok refused with a 4xx error code and returned no publish_id. */
export class TikTokRejected extends Error {
  readonly code:string;
  constructor(code:string) {
    super(tiktokRejectionAdvice(code));
    this.code=code;
  }
}
/** The outcome cannot be excluded remotely; a publish_id is kept when TikTok sent one. */
export class TikTokUncertain extends Error {
  readonly publishId:string|null;
  constructor(publishId:string|null) {
    super("TikTok did not give a clear answer.");
    this.publishId=publishId;
  }
}
/** Only TikTok's lower-case error codes are kept; never tokens, URLs or free text. */
export function safeTikTokCode(value:unknown):string {
  const code=String(value??"");
  return /^[a-z0-9_]{1,100}$/.test(code)?code:"unknown";
}
function safePublishId(value:unknown):string|null {
  return typeof value==="string"&&/^[A-Za-z0-9_.~-]{1,64}$/.test(value)?value:null;
}
/**
 * Classify a TikTok init response. Only a 4xx answer with an explicit non-ok
 * code and NO publish_id is a definitive refusal. Anything carrying a
 * publish_id, any 5xx or an unreadable body is uncertain.
 */
export function classifyTikTokInit<T extends {publish_id?:string}>(
  status:number,body:{data?:T;error?:{code?:string}},
):{kind:"ok";data:T&{publish_id:string}}|{kind:"rejected";code:string}|{kind:"uncertain";publishId:string|null} {
  const code=body.error?.code;
  const publishId=safePublishId(body.data?.publish_id);
  if(status>=200&&status<300&&code==="ok"&&publishId&&body.data)
    return {kind:"ok",data:{...body.data,publish_id:publishId}};
  if(publishId||body.data?.publish_id!==undefined)return {kind:"uncertain",publishId};
  if(status>=400&&status<500&&code&&code!=="ok")return {kind:"rejected",code:safeTikTokCode(code)};
  return {kind:"uncertain",publishId:null};
}
export function tiktokRejectionAdvice(code:string):string {
  const advice:Record<string,string>={
    url_ownership_unverified:"TikTok has not verified GS Poster's media address, so it may not fetch the images. Open TikTok settings in GS Poster, host the verification file from TikTok's developer portal (URL properties), and finish the verification there.",
    unaudited_client_can_only_post_to_private_accounts:"The TikTok app is not audited yet, so Direct Post only works while the TikTok account is set to private. Use 'Send to TikTok inbox' instead, or make the account private for the test.",
    scope_not_authorized:"TikTok has not granted the permission this needs. Disconnect and reconnect TikTok with the right permissions.",
    access_token_invalid:"The TikTok connection has expired or been revoked. Reconnect TikTok.",
    privacy_level_option_mismatch:"That privacy option is not available for this TikTok account. Pick another.",
    spam_risk_too_many_posts:"TikTok's daily posting limit was reached. Try again tomorrow.",
    spam_risk_user_banned_from_posting:"TikTok currently blocks posting from this account.",
    reached_active_user_cap:"The TikTok app's daily user limit was reached. Try again later.",
    rate_limit_exceeded:"TikTok is rate limiting requests. Wait a few minutes and try again.",
    invalid_params:"TikTok rejected the request details (caption, title or photo count).",
    picture_size_check_failed:"TikTok rejected an image size. Use images of at most 1080 pixels and 20 MB.",
    file_format_check_failed:"TikTok rejected an image or video format.",
  };
  return "TikTok refused the transfer ("+code+") and returned no publish ID. "+
    (advice[code]??"Check the TikTok developer app and account, then try again.");
}
// These provider-confirmed failures can be fixed or retried by the owner.
const retryableFailures = ["file_format_check_failed", "duration_check_failed", "frame_rate_check_failed",
  "picture_size_check_failed", "internal", "video_pull_failed", "photo_pull_failed"];
export function canRetryTikTokTransfer(transfer: TikTokInboxTransfer): boolean {
  return ((transfer.status === "rejected" || transfer.status === "cleared") && !transfer.publish_id) ||
    (transfer.status === "failed" && transfer.remote_status === "FAILED" && !!transfer.publish_id &&
      retryableFailures.includes(transfer.failure_code ?? ""));
}

/** Immediate sends must not bypass an approved scheduled Direct Post job. */
export async function assertNoTikTokDirectJob(db: D1Database, postId: string): Promise<void> {
  await ensureTikTokInboxSchema(db);
  const job = await db.prepare(
    "SELECT status FROM tiktok_jobs WHERE post_id = ? AND status <> 'cancelled'")
    .bind(postId).first<{ status: string }>().catch(() => null);
  if (job) throw new Error("This post already has an approved TikTok Direct Post (" + job.status +
    "), so it cannot also be sent to TikTok now. Cancel the Direct Post with your PIN in the TikTok card first, then send it immediately if you still want to.");
}

export async function claimTikTokTransfer(
  db: D1Database, postId: string, expectedVersion: string, media: string, actor: string,
  mode: "MEDIA_UPLOAD" | "DIRECT_POST", mediaType: "PHOTO" | "VIDEO",
): Promise<string> {
  const now = new Date().toISOString();
  const claim = await db.prepare(`INSERT INTO tiktok_inbox_transfers
    (post_id,status,publish_id,media_ref,created_at,updated_at,sent_by,error,remote_status,post_mode,media_type,post_version)
    SELECT id,'transferring',NULL,?,?,?,?,NULL,NULL,?,?,updated_at FROM posts
    WHERE id=? AND updated_at=? AND tiktok_enabled=1 AND status IN ('draft','scheduled','published')
    ON CONFLICT(post_id) DO UPDATE SET status='transferring',publish_id=NULL,media_ref=excluded.media_ref,
      created_at=excluded.created_at,updated_at=excluded.updated_at,sent_by=excluded.sent_by,error=NULL,
      remote_status=NULL,post_mode=excluded.post_mode,media_type=excluded.media_type,
      post_version=excluded.post_version,failure_code=NULL
    WHERE (tiktok_inbox_transfers.status IN ('rejected','cleared') AND tiktok_inbox_transfers.publish_id IS NULL)
       OR (tiktok_inbox_transfers.status='failed' AND tiktok_inbox_transfers.remote_status='FAILED'
         AND tiktok_inbox_transfers.publish_id IS NOT NULL
         AND tiktok_inbox_transfers.failure_code IN (${retryableFailures.map(() => "?").join(",")}))`)
    .bind(media,now,now,actor,mode,mediaType,postId,expectedVersion,...retryableFailures).run();
  if (claim.meta.changes !== 1)
    throw new Error("This post changed or a TikTok transfer already exists. Reload and check its status before sending.");
  return now;
}

/**
 * Claim a transfer for an approved Direct Post job that has crossed its
 * one-way sending barrier. Fenced on the job, not the post version, because
 * sibling approvals may have moved the post version after PIN approval.
 * Same duplicate barrier as claimTikTokTransfer.
 */
export async function claimTikTokTransferForJob(
  db: D1Database, postId: string, media: string, actor: string, mediaType: "PHOTO" | "VIDEO",
): Promise<string> {
  const now = new Date().toISOString();
  const claim = await db.prepare(`INSERT INTO tiktok_inbox_transfers
    (post_id,status,publish_id,media_ref,created_at,updated_at,sent_by,error,remote_status,post_mode,media_type,post_version)
    SELECT id,'transferring',NULL,?,?,?,?,NULL,NULL,'DIRECT_POST',?,updated_at FROM posts
    WHERE id=? AND tiktok_enabled=1
      AND EXISTS (SELECT 1 FROM tiktok_jobs k WHERE k.post_id=posts.id AND k.status='sending')
    ON CONFLICT(post_id) DO UPDATE SET status='transferring',publish_id=NULL,media_ref=excluded.media_ref,
      created_at=excluded.created_at,updated_at=excluded.updated_at,sent_by=excluded.sent_by,error=NULL,
      remote_status=NULL,post_mode=excluded.post_mode,media_type=excluded.media_type,
      post_version=excluded.post_version,failure_code=NULL
    WHERE (tiktok_inbox_transfers.status IN ('rejected','cleared') AND tiktok_inbox_transfers.publish_id IS NULL)
       OR (tiktok_inbox_transfers.status='failed' AND tiktok_inbox_transfers.remote_status='FAILED'
         AND tiktok_inbox_transfers.publish_id IS NOT NULL
         AND tiktok_inbox_transfers.failure_code IN (${retryableFailures.map(() => "?").join(",")}))`)
    .bind(media,now,now,actor,mediaType,postId,...retryableFailures).run();
  if (claim.meta.changes !== 1)
    throw new Error("A TikTok transfer already exists for this post, so nothing was sent again. Check the TikTok card.");
  return now;
}

/**
 * Record a definitive refusal for one attempt, fenced by its claim time.
 * Grants are deleted first in the same D1 transaction, while the row is still
 * `transferring`, so no new attempt can have claimed it or created grants yet.
 * Throws if the transaction fails; nothing is swallowed.
 */
export async function markTikTokRejected(
  db:D1Database,postId:string,attempt:string,code:string,actor:string,
):Promise<boolean> {
  await ensureTikTokMediaSchema(db);
  const fence="EXISTS (SELECT 1 FROM tiktok_inbox_transfers WHERE post_id=? AND created_at=? "+
    "AND status='transferring' AND publish_id IS NULL)";
  const [, updated]=await db.batch([
    db.prepare("DELETE FROM tiktok_media_grants WHERE post_id=? AND "+fence).bind(postId,postId,attempt),
    db.prepare("UPDATE tiktok_inbox_transfers SET status='rejected',error=?,remote_status=?,updated_at=? "+
      "WHERE post_id=? AND created_at=? AND status='transferring' AND publish_id IS NULL")
      .bind(tiktokRejectionAdvice(code),code,new Date().toISOString(),postId,attempt),
  ]);
  if((updated.meta.changes??0)!==1)return false;
  await audit(db,actor,"tiktok-transfer-rejected",postId,code).catch(()=>undefined);
  return true;
}
/** Keep an attempt blocked for human review, storing TikTok's publish_id if it sent one. */
export async function markTikTokUncertain(
  db:D1Database,postId:string,attempt:string,publishId:string|null,message:string,
):Promise<void> {
  await db.prepare(
    "UPDATE tiktok_inbox_transfers SET status='needs_review',error=?,publish_id=COALESCE(publish_id,?),updated_at=? "+
    "WHERE post_id=? AND created_at=? AND status='transferring'"
  ).bind(message,publishId,new Date().toISOString(),postId,attempt).run();
}
/**
 * PIN-gated: the editor checked TikTok and says an uncertain attempt that
 * never received a publish_id is not there. This is the editor's word, not
 * TikTok's, so it is recorded as `cleared`, distinct from `rejected`.
 * Rows with a publish_id are never cleared. Throws if the transaction fails.
 */
export async function clearUnconfirmedTikTokTransfer(db:D1Database,postId:string,actor:string):Promise<boolean> {
  await ensureTikTokInboxSchema(db);
  await ensureTikTokMediaSchema(db);
  const fence="EXISTS (SELECT 1 FROM tiktok_inbox_transfers WHERE post_id=? AND status='needs_review' AND publish_id IS NULL)";
  const [, updated]=await db.batch([
    db.prepare("DELETE FROM tiktok_media_grants WHERE post_id=? AND "+fence).bind(postId,postId),
    db.prepare("UPDATE tiktok_inbox_transfers SET status='cleared',error=?,updated_at=? "+
      "WHERE post_id=? AND status='needs_review' AND publish_id IS NULL")
      .bind("Cleared by "+actor+" after checking TikTok. TikTok never confirmed either way. "+
        "If this post appears on TikTok later, remove the duplicate there.",
        new Date().toISOString(),postId),
  ]);
  if((updated.meta.changes??0)!==1)return false;
  await audit(db,actor,"tiktok-transfer-cleared",postId,"editor confirmed absent on TikTok").catch(()=>undefined);
  return true;
}
export interface TikTokInboxTransfer {
  post_id:string;status:TikTokInboxStatus;publish_id:string|null;
  media_ref:string;created_at:string;updated_at:string;sent_by:string;error:string|null;
  remote_status:string|null;
  post_version?:string|null; failure_code?:string|null;
  post_mode?: "MEDIA_UPLOAD"|"DIRECT_POST"; media_type?: "VIDEO"|"PHOTO";
}
const API="https://open.tiktokapis.com";
export function allowedTikTokUploadUrl(value:string):boolean {
  try {
    const u=new URL(value);
    // TikTok returns signed upload URLs. Never forward a signed URL to an unrelated host.
    return u.protocol==="https:"&&u.port===""&&u.username===""&&u.password==="" &&
      (u.hostname==="open-upload.tiktokapis.com" ||
       /^upload(?:\.[a-z0-9-]+)?\.tiktokapis\.com$/.test(u.hostname)) &&
      u.pathname.startsWith("/video/");
  }catch{return false;}
}
export async function ensureTikTokInboxSchema(db:D1Database):Promise<void> {
  await db.prepare(TIKTOK_INBOX_TRANSFERS_DDL).run();
  const columns=await db.prepare("PRAGMA table_info(tiktok_inbox_transfers)").all<{name:string}>();
  for(const [col,definition] of [["post_mode","TEXT NOT NULL DEFAULT 'MEDIA_UPLOAD'"],["media_type","TEXT NOT NULL DEFAULT 'VIDEO'"],["post_version","TEXT"],["failure_code","TEXT"]]) {
    if(!columns.results.some(x=>x.name===col)) {
      try{await db.prepare("ALTER TABLE tiktok_inbox_transfers ADD COLUMN "+col+" "+definition).run();}
      catch(error){if(!/duplicate column name/i.test(String(error)))throw error;}
    }
  }
}
export async function getTikTokInboxTransfer(db:D1Database,id:string):Promise<TikTokInboxTransfer|null> {
  await ensureTikTokInboxSchema(db);
  return await db.prepare("SELECT * FROM tiktok_inbox_transfers WHERE post_id=?")
    .bind(id).first<TikTokInboxTransfer>()??null;
}
async function postJson<T>(env:Env,path:string,payload:object,scope:"video.upload"|"video.publish"="video.upload"):Promise<T> {
  const access=await tiktokAccessToken(env,scope);
  const res=await fetch(API+path,{
    method:"POST",
    headers:{"Authorization":"Bearer "+access,"Content-Type":"application/json; charset=UTF-8"},
    body:JSON.stringify(payload),redirect:"manual",
  });
  const parsed=await res.json().catch(()=>({})) as {data?:T;error?:{code?:string}};
  if(!res.ok || parsed.error?.code!=="ok" || !parsed.data)
    throw new Error("TikTok rejected the request. Check Content Posting API approval, permission limits and account status.");
  return parsed.data;
}
export async function startTikTokInboxTransfer(
  env:Env,postId:string,expectedVersion:string,actor:string,
):Promise<TikTokInboxTransfer> {
  if(!await tiktokConnection(env.DB))throw new Error("Connect TikTok first.");
  const post=await getPost(env.DB,postId);
  if(!post||post.updated_at!==expectedVersion)throw new Error("Post changed. Reload before uploading.");
  if(post.status==="publishing" || post.status==="cancelled" || post.status==="failed" ||
     post.status==="rejected")
    throw new Error("This post cannot be transferred in its current state.");
  if(!post.tiktok_enabled)throw new Error("TikTok is not selected for this draft.");
  await assertNoTikTokDirectJob(env.DB,postId);
  const media=tiktokMedia(post).video;
  if(!media)throw new Error("Attach an MP4 video to the post first.");
  if(!/^upload:\/\/[a-f0-9]{32}\.mp4$/.test(media))
    throw new Error("TikTok inbox transfer requires a private uploaded MP4. Please reattach it in GS Poster.");
  const bytes=await fetchVideo(env,media);
  if(!bytes.length||bytes.length>INITIAL_VIDEO_MAX_BYTES)throw new Error("Video must be under 20 MB.");
  await ensureTikTokInboxSchema(env.DB);
  // Claim the same saved version before the external call.
  const now = await claimTikTokTransfer(env.DB, postId, expectedVersion, media, actor, "MEDIA_UPLOAD", "VIDEO");
  let stage="initialization";
  try {
    const access=await tiktokAccessToken(env,"video.upload");
    let res:Response;
    try {
      res=await fetch(API+"/v2/post/publish/inbox/video/init/",{
        method:"POST",redirect:"manual",
        headers:{"Authorization":"Bearer "+access,"Content-Type":"application/json; charset=UTF-8"},
        body:JSON.stringify({source_info:{source:"FILE_UPLOAD",video_size:bytes.length,
          chunk_size:bytes.length,total_chunk_count:1}}),
      });
    }catch{throw new TikTokUncertain(null);}
    const verdict=classifyTikTokInit<{publish_id?:string;upload_url?:string}>(
      res.status,await res.json().catch(()=>({})) as {data?:{publish_id?:string;upload_url?:string};error?:{code?:string}});
    if(verdict.kind==="rejected")throw new TikTokRejected(verdict.code);
    if(verdict.kind==="uncertain")throw new TikTokUncertain(verdict.publishId);
    const data=verdict.data;
    if(!data.upload_url||!allowedTikTokUploadUrl(data.upload_url))
      throw new TikTokUncertain(data.publish_id);
    // Record publish_id BEFORE uploading bytes for subsequent status reconciliation.
    const saved=await env.DB.prepare(
      "UPDATE tiktok_inbox_transfers SET publish_id=?,updated_at=? WHERE post_id=? AND created_at=? AND status='transferring' AND publish_id IS NULL"
    ).bind(data.publish_id,new Date().toISOString(),postId,now).run();
    if(saved.meta.changes!==1)throw new Error("Upload state changed before transfer.");
    stage="transfer";
    const result=await fetch(data.upload_url,{
      method:"PUT",redirect:"manual",
      headers:{"Content-Type":"video/mp4","Content-Length":String(bytes.length),
        "Content-Range":"bytes 0-"+(bytes.length-1)+"/"+bytes.length},
      body:bytes,
    });
    if(result.status!==201)throw new Error("TikTok did not confirm receipt of the complete video.");
    await env.DB.prepare(
      "UPDATE tiktok_inbox_transfers SET status='transfer_complete',updated_at=? "+
      "WHERE post_id=? AND publish_id=? AND status='transferring'"
    ).bind(new Date().toISOString(),postId,data.publish_id).run();
    await audit(env.DB,actor,"tiktok-inbox-video-transferred",postId,
      "TikTok video transfer completed; creator must publish in app").catch(()=>undefined);
  }catch(error){
    if(stage==="initialization"&&error instanceof TikTokRejected){
      const recorded=await markTikTokRejected(env.DB,postId,now,error.code,actor).catch(()=>false);
      if(recorded)throw error;
      await markTikTokUncertain(env.DB,postId,now,null,
        "TikTok refused the upload, but GS Poster could not record it safely. Check TikTok, then clear this attempt.").catch(()=>undefined);
      throw new Error("TikTok refused the upload ("+error.code+"), but GS Poster could not record it safely. Reload the post.");
    }
    const msg=stage==="transfer"
      ? "Upload may have reached TikTok. Check status before any new attempt."
      : "TikTok did not give a clear answer to the video upload. Check TikTok before any new attempt.";
    await markTikTokUncertain(env.DB,postId,now,
      error instanceof TikTokUncertain?error.publishId:null,msg).catch(()=>undefined);
    throw new Error(msg);
  }
  return (await getTikTokInboxTransfer(env.DB,postId))!;
}
export async function refreshTikTokInboxTransfer(env:Env,id:string,actor:string):Promise<TikTokInboxTransfer> {
  const row=await getTikTokInboxTransfer(env.DB,id);
  if(!row||!row.publish_id)throw new Error("No TikTok publish ID is recorded for this post.");
  const data=await postJson<{status?:string;fail_reason?:string}>(
    env,"/v2/post/publish/status/fetch/",{publish_id:row.publish_id},row.post_mode==="DIRECT_POST"?"video.publish":"video.upload");
  const remote=String(data.status||"");
  const status:TikTokInboxStatus=remote==="SEND_TO_USER_INBOX"?"inbox_ready":
    remote==="PUBLISH_COMPLETE"?"published_by_creator":
    remote==="FAILED"?"failed":"processing";
  // Do not regress a final result to processing when status checks overlap.
  const failure = remote === "FAILED" ? safeTikTokCode(data.fail_reason) : null;
  const checked = env.DB.prepare(`UPDATE tiktok_inbox_transfers SET status=?,remote_status=?,error=?,failure_code=?,updated_at=?
    WHERE post_id=? AND publish_id=? AND status NOT IN ('published_by_creator','failed')`)
    .bind(status,remote,failure ? "TikTok reported the transfer failed (" + failure + ")." : null,
      failure,new Date().toISOString(),id,row.publish_id);
  if (failure) {
    await ensureTikTokMediaSchema(env.DB);
    await env.DB.batch([checked, env.DB.prepare(`DELETE FROM tiktok_media_grants WHERE post_id=?
      AND EXISTS (SELECT 1 FROM tiktok_inbox_transfers WHERE post_id=? AND publish_id=? AND status='failed')`)
      .bind(id,id,row.publish_id)]);
  } else {
    await checked.run();
  }
  await audit(env.DB,actor,"tiktok-inbox-status-checked",id,
    remote + (failure && safePublishId(row.publish_id) ? " (" + row.publish_id + ")" : "")).catch(()=>undefined);
  return (await getTikTokInboxTransfer(env.DB,id))!;
}
