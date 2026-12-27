/** Explicit, PIN-gated TikTok photo carousels and private Direct Post.
 * Uses TikTok PULL_FROM_URL from short-lived, unguessable public grants.
 * Scheduling lives in tiktok-direct.ts; nothing here bypasses creator consent.
 */
import type {Env} from "./env.ts";
import {getPost,audit,tiktokMedia} from "./db.ts";
import {tiktokAccessToken,getTikTokCreatorOptions} from "./tiktok.ts";
import {createTikTokMediaGrant,ensureTikTokMediaSchema} from "./tiktok-media.ts";
import {classifyTikTokInit,assertNoTikTokDirectJob,ensureTikTokInboxSchema,getTikTokInboxTransfer,markTikTokRejected,markTikTokUncertain,TikTokRejected,TikTokUncertain,claimTikTokTransfer,type TikTokInboxTransfer} from "./tiktok-inbox.ts";
import {parseUploadRef} from "./upload.ts";

export type TikTokPostMode="MEDIA_UPLOAD"|"DIRECT_POST";
export type TikTokMediaType="PHOTO"|"VIDEO";
export interface TikTokPostOptions {
  mode:TikTokPostMode;mediaType:TikTokMediaType;
  caption:string;title:string;privacy:string;
  disableComment:boolean;disableDuet:boolean;disableStitch:boolean;
  autoMusic:boolean;brandOrganic:boolean;brandContent:boolean;aiGenerated:boolean;
}
const API="https://open.tiktokapis.com";
export function validateTikTokPostOptions(options:TikTokPostOptions) {
  if(!["MEDIA_UPLOAD","DIRECT_POST"].includes(options.mode))throw Error("Invalid TikTok posting mode.");
  if(!["PHOTO","VIDEO"].includes(options.mediaType))throw Error("Invalid TikTok media type.");
  if(options.title.length>90)throw Error("TikTok photo title exceeds 90 characters.");
  if(options.mediaType==="PHOTO"&&!options.title.trim())
    throw Error("Enter a public TikTok carousel title; the internal draft name is not a publishing title.");
  if(options.caption.length>(options.mediaType==="PHOTO"?4000:2200))
    throw Error("TikTok caption is too long.");
  // Both commercial labels may be selected; TikTok then labels the post as a
  // paid partnership. Branded content cannot be private, per TikTok guidelines.
  if(options.mode==="DIRECT_POST"&&options.privacy!=="SELF_ONLY")
    throw Error("This TikTok app is not audited, so Direct Post can only create a private Only me (SELF_ONLY) post. Choose Only me, then change the post to Everyone in TikTok after it lands, or use Send to TikTok inbox.");
  if(options.mode==="DIRECT_POST"&&options.brandContent&&options.privacy==="SELF_ONLY")
    throw Error("Branded content visibility cannot be private, and unaudited Direct Post is private only. Untick paid partnership, or use Send to TikTok inbox and declare it in TikTok.");
}
async function contentInit(env:Env,options:TikTokPostOptions,urls:string[]) {
  const token=await tiktokAccessToken(env,options.mode==="DIRECT_POST"?"video.publish":"video.upload");
  const info:Record<string,unknown>={
    title:options.title,description:options.caption,
  };
  if(options.mode==="DIRECT_POST") {
    info.privacy_level=options.privacy;
    info.disable_comment=options.disableComment;
    info.brand_organic_toggle=options.brandOrganic;
    info.brand_content_toggle=options.brandContent;
    if(options.mediaType==="PHOTO") info.auto_add_music=options.autoMusic;
    else {
      info.title=options.caption.slice(0,2200);
      delete info.description;
      info.disable_duet=options.disableDuet;
      info.disable_stitch=options.disableStitch;
    }
  }
  const payload:Record<string,unknown>=options.mediaType==="PHOTO"?{
    media_type:"PHOTO",post_mode:options.mode,post_info:info,
    source_info:{source:"PULL_FROM_URL",photo_cover_index:0,photo_images:urls},
    is_aigc:options.aiGenerated,
  }:{
    post_info:{...info,is_aigc:options.aiGenerated},
    source_info:{source:"PULL_FROM_URL",video_url:urls[0]},
  };
  const endpoint=options.mediaType==="PHOTO"?
    "/v2/post/publish/content/init/":"/v2/post/publish/video/init/";
  let result:Response;
  try {
    result=await fetch(API+endpoint,{
      method:"POST",headers:{"Authorization":"Bearer "+token,
        "Content-Type":"application/json; charset=UTF-8"},
      body:JSON.stringify(payload),redirect:"manual",
    });
  }catch{throw new TikTokUncertain(null);}
  const verdict=classifyTikTokInit<{publish_id?:string}>(result.status,
    await result.json().catch(()=>({})) as {data?:{publish_id?:string};error?:{code?:string}});
  if(verdict.kind==="rejected")throw new TikTokRejected(verdict.code);
  if(verdict.kind==="uncertain")throw new TikTokUncertain(verdict.publishId);
  return verdict.data.publish_id;
}

export async function startTikTokContentTransfer(
  env:Env,postId:string,expectedVersion:string,actor:string,options:TikTokPostOptions,
):Promise<TikTokInboxTransfer> {
  validateTikTokPostOptions(options);
  if(options.mediaType==="VIDEO"&&options.mode==="MEDIA_UPLOAD")
    throw Error("Use the existing private video inbox upload path.");
  const p=await getPost(env.DB,postId);
  if(!p || !p.tiktok_enabled || p.updated_at!==expectedVersion)
    throw Error("TikTok target changed. Reload before posting.");
  if(!["draft","scheduled","published"].includes(p.status))
    throw Error("This post cannot be sent to TikTok in its current state.");
  await assertNoTikTokDirectJob(env.DB,postId);
  const media=tiktokMedia(p);
  const refs=options.mediaType==="PHOTO"?media.images:media.video?[media.video]:[];
  if(!refs.length)throw Error(options.mediaType==="PHOTO"?
    "Attach images to the TikTok draft first.":"Attach an MP4 to the TikTok draft first.");
  if(options.mediaType==="PHOTO"&&refs.length>35)
    throw Error("TikTok supports at most 35 photos per carousel.");
  for(const ref of refs){
    const parsed=parseUploadRef(ref);
    if(!parsed|| (options.mediaType==="VIDEO")!==(parsed.ext==="mp4"))
      throw Error("TikTok needs private uploaded images or video. Reattach the files first.");
  }
  // Validate creator permissions and current available privacy levels before
  // claiming a direct post. Unaudited Direct Post uses private SELF_ONLY only.
  if(options.mode==="DIRECT_POST") {
    const creator=await getTikTokCreatorOptions(env);
    if(!creator.privacy_level_options.includes(options.privacy))
      throw Error("Privacy option is not currently available for this TikTok account.");
    if(creator.comment_disabled&&!options.disableComment)
      throw Error("TikTok has disabled comments for this account.");
    if(options.mediaType==="VIDEO"&&
      (creator.duet_disabled&&!options.disableDuet||
       creator.stitch_disabled&&!options.disableStitch))
      throw Error("TikTok has disabled Duets or Stitches for this account.");
  } else {
    await tiktokAccessToken(env,"video.upload");
  }
  await ensureTikTokInboxSchema(env.DB);
  await ensureTikTokMediaSchema(env.DB);
  // Atomic and irreversible claim BEFORE creating public share links or
  // calling TikTok prevents concurrent duplicate publishes.
  const when = await claimTikTokTransfer(env.DB, postId, expectedVersion, JSON.stringify(refs), actor, options.mode, options.mediaType);
  return executeClaimedTikTokTransfer(env, postId, actor, options, refs, when);
}

/**
 * Send an already-claimed transfer. The claim row is the duplicate barrier:
 * it exists before any media grant or TikTok call, and an uncertain outcome
 * is recorded for human reconciliation, never retried automatically.
 */
export async function executeClaimedTikTokTransfer(
  env:Env,postId:string,actor:string,options:TikTokPostOptions,refs:string[],when:string,
):Promise<TikTokInboxTransfer> {
  try {
    const urls:string[]=[];
    for(const ref of refs)urls.push(await createTikTokMediaGrant(env,postId,ref,
      options.mediaType==="PHOTO"?"image":"video",actor));
    const publishId=await contentInit(env,options,urls);
    await env.DB.prepare(
      "UPDATE tiktok_inbox_transfers SET publish_id=?,status='processing',updated_at=? "+
      "WHERE post_id=? AND created_at=? AND status='transferring' AND publish_id IS NULL"
    ).bind(publishId,new Date().toISOString(),postId,when).run();
    await audit(env.DB,actor,
      options.mode==="DIRECT_POST"?"tiktok-direct-post-started":"tiktok-carousel-upload-started",
      postId,options.mode+" "+options.mediaType+"; processing by TikTok").catch(()=>undefined);
  }catch(error){
    if(error instanceof TikTokRejected){
      const recorded=await markTikTokRejected(env.DB,postId,when,error.code,actor).catch(()=>false);
      if(recorded)throw error;
      await markTikTokUncertain(env.DB,postId,when,null,
        "TikTok refused the transfer, but GS Poster could not record it safely. Check TikTok, then clear this attempt.").catch(()=>undefined);
      throw Error("TikTok refused the transfer ("+error.code+"), but GS Poster could not record it safely. Reload the post.");
    }
    await markTikTokUncertain(env.DB,postId,when,error instanceof TikTokUncertain?error.publishId:null,
      "Transfer outcome uncertain. Check TikTok before attempting another transfer.").catch(()=>undefined);
    throw Error("TikTok transfer was not confirmed. Check TikTok and its permissions. No automatic retry was made.");
  }
  return (await getTikTokInboxTransfer(env.DB,postId))!;
}
