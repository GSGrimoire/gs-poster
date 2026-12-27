/** Human-facing TikTok publishing choices, accessed only by a GitHub-authenticated editor. */
import type {Env} from "./env.ts";
import type {Session} from "./session.ts";
import {csrfToken} from "./session.ts";
import {getPost,tiktokMedia} from "./db.ts";
import {tiktokConnection,getTikTokCreatorOptions,type TikTokCreatorOptions} from "./tiktok.ts";
import {canRetryTikTokTransfer,getTikTokInboxTransfer} from "./tiktok-inbox.ts";
import {getTikTokJob} from "./tiktok-direct.ts";
import {esc,helpTip,html,page} from "./html.ts";
import {imagePreviewUrl,linkedThumbnail} from "./image-preview.ts";
import {TIKTOK_MEDIA_PREFIX} from "./tiktok-media.ts";

/**
 * Both TikTok paths are shown (issue #149). The app is not audited and, for
 * personal GS Poster, will not be: Direct Post lands private (SELF_ONLY),
 * the account must be private at posting time, and the owner flips the post
 * to Everyone in TikTok afterwards. Audit is a GrowFox requirement.
 */
export const TIKTOK_DIRECT_POST_VISIBLE=true;

export async function tiktokOptionsPage(env:Env,session:Session,postId:string):Promise<Response> {
  const p=await getPost(env.DB,postId);
  if(!p||!p.tiktok_enabled)return html(page("Not found",
    "<p>This TikTok post does not exist.</p>",{login:session.login}),{status:404});
  const conn=await tiktokConnection(env.DB);
  if(!conn)return html(page("Connect TikTok",
    '<p><a href="/tiktok/settings">Connect TikTok first.</a></p>',{login:session.login}),{status:409});
  const directJob=await getTikTokJob(env.DB,postId);
  if(directJob&&directJob.status!=="cancelled")
    return html(page("Direct Post already approved",
      '<p>This post already has an approved TikTok Direct Post ('+esc(directJob.status)+
      '), so it cannot also be sent to TikTok now. Cancel the Direct Post with your PIN in the TikTok card on the post page first.</p>'+
      '<p><a href="/post/'+esc(postId)+'">Back to post</a></p>',{login:session.login}),{status:409});
  const existing=await getTikTokInboxTransfer(env.DB,postId);
  if(existing&&!canRetryTikTokTransfer(existing))
    return html(page("Existing transfer",
      '<p>A TikTok transfer already exists. Review it on the post page before sending again.</p>'+
      '<p><a href="/post/'+esc(postId)+'">Back to post</a></p>',
      {login:session.login}),{status:409});
  const media=tiktokMedia(p);
  const type=media.video?"VIDEO":media.images.length?"PHOTO":null;
  if(!type)return html(page("Attach media",
    '<p>Attach a video or images before sending to TikTok.</p><p><a href="/post/'+esc(postId)+'">Back</a></p>',
    {login:session.login}),{status:409});
  const post=p;
  const scopes=conn.scopes.split(",");
  let creator:TikTokCreatorOptions|null=null,creatorError="";
  if(TIKTOK_DIRECT_POST_VISIBLE&&scopes.includes("video.publish")) {
    try{creator=await getTikTokCreatorOptions(env);}
    catch(e){creatorError=e instanceof Error?e.message:"TikTok creator information unavailable.";}
  }
  const csrf=await csrfToken(env,session);
  // Public-facing title must never default to the internal GS Poster draft name.
  const title=(p.tiktok_title??"").trim();
  const caption=(p.tiktok_caption ?? p.message).slice(0,type==="PHOTO"?4000:2200);
  const preview=type==="PHOTO"?
    '<div class="tiktok-carousel-preview">'+media.images.slice(0,35).map((source,i)=>
      '<figure class="tiktok-slide">'+linkedThumbnail(imagePreviewUrl(p.id,i,source,"tiktok"),"Carousel image "+(i+1))+
      '<figcaption>'+String(i+1)+' / '+String(media.images.length)+'</figcaption></figure>').join("")+'</div>':
    '<video controls playsinline preload="metadata" style="width:100%;max-height:420px;border-radius:12px" src="/video/'+esc(p.id)+'/tiktok"></video>';
  function fields(mode:"MEDIA_UPLOAD"|"DIRECT_POST") {
    return `
      <input type="hidden" name="csrf" value="${esc(csrf)}">
      <input type="hidden" name="expected_updated_at" value="${esc(post.updated_at)}">
      <input type="hidden" name="post_mode" value="${mode}">
      <input type="hidden" name="media_type" value="${type}">
      <label for="title-${mode}">TikTok title (up to 90 characters)</label>
      <input type="text" id="title-${mode}" name="tiktok_title" maxlength="90" value="${esc(title)}"${type==="PHOTO"?' required placeholder="Title shown to TikTok viewers"':""}>
      <label for="caption-${mode}">TikTok ${type==="PHOTO"?"description (up to 4,000 characters)":"caption (up to 2,200 characters)"}</label>
      <textarea id="caption-${mode}" name="tiktok_caption" maxlength="${type==="PHOTO"?4000:2200}" style="min-height:120px">${esc(caption)}</textarea>
      <label><input type="checkbox" name="is_aigc" value="1"> AI-generated content (declare to TikTok)</label>
      <label><input type="checkbox" name="confirm_tiktok" value="1" required> I have rights to the media and explicitly authorize transferring it to TikTok now, not at the calendar time.</label>
      ${mode==="DIRECT_POST"?'<p class="hint">By posting, you agree to TikTok\'s Music Usage Confirmation.</p>':""}
      <label>Approval PIN<input type="password" name="pin" required autocomplete="off"></label>`;
  }
  const inbox=scopes.includes("video.upload")?`<form method="post" action="/post/${esc(p.id)}/tiktok-send" class="step-card">
      ${TIKTOK_DIRECT_POST_VISIBLE?'<div class="eyebrow">Option A | Controlled transfer</div>':""}
      <h3 style="margin:9px 0">Send to TikTok inbox</h3>
      <p class="form-info">Send ${type==="PHOTO"?"this carousel":"the video"} to TikTok and finish its caption, privacy and publication in TikTok itself. No publication occurs from this choice until you finish it inside TikTok.</p>
      ${type==="VIDEO"?helpTip("TikTok video caption", "Set the final caption inside TikTok after sending the video."):""}
      ${fields("MEDIA_UPLOAD")}
      <button class="primary" type="submit">Send to TikTok inbox</button>
    </form>`:
    '<p class="notice err">video.upload not granted. Reconnect with this permission in TikTok settings.</p>';
  const privacy='<option value="" selected>Choose privacy</option>'+(creator?.privacy_level_options.map(v=>
    '<option value="'+esc(v)+'"'+(v!=="SELF_ONLY"?' disabled':'')+'>'+
    esc(v==="SELF_ONLY"?"Only me (private, flip to Everyone in TikTok later)":v+" (needs TikTok app audit)")+'</option>').join("")||"");
  const direct=!TIKTOK_DIRECT_POST_VISIBLE?"":creator&&creator.privacy_level_options.includes("SELF_ONLY")?
    `<form method="post" action="/post/${esc(p.id)}/tiktok-send" class="step-card">
      <div class="eyebrow">Option B | Immediate private publication</div>
      <h3 style="margin:9px 0">Direct Post now (private)</h3>
      <p class="notice">This creates an actual TikTok post immediately, as a private Only me post. This app is not audited, so TikTok only allows private Direct Posts and your TikTok account must be set to private when it posts. After it lands, change the post to Everyone in TikTok. This form does not wait for a calendar time; scheduled Direct Post is approved from the draft editor.</p>
      <p>Creator: <strong>${esc(creator.creator_nickname)} (${esc(creator.creator_username)})</strong></p>
      ${fields("DIRECT_POST")}
      <label for="tt-privacy">Privacy choices reported by TikTok</label>
      <select name="privacy_level" id="tt-privacy" required>${privacy}</select>
      <p class="hint">Comments ${creator.comment_disabled?"disabled":"available"}, Duets ${creator.duet_disabled?"disabled":"available"}, Stitches ${creator.stitch_disabled?"disabled":"available"}.</p>
      <label><input type="checkbox" name="allow_comment" value="1" ${creator.comment_disabled?"disabled":""}> Allow comments${creator.comment_disabled?" (disabled in your TikTok settings)":""}</label>
      ${type==="VIDEO"?`
        <label><input type="checkbox" name="allow_duet" value="1" ${creator.duet_disabled?"disabled":""}> Allow Duets${creator.duet_disabled?" (disabled in your TikTok settings)":""}</label>
        <label><input type="checkbox" name="allow_stitch" value="1" ${creator.stitch_disabled?"disabled":""}> Allow Stitches${creator.stitch_disabled?" (disabled in your TikTok settings)":""}</label>`:
        `<label><input type="checkbox" name="auto_music" value="1"${p.tiktok_auto_music?" checked":""}> Add TikTok recommended music</label><p class="hint">TikTok picks the track on Direct Post. You can change it later in TikTok.</p>`}
      <label><input type="checkbox" name="commercial_disclosure" value="1"> This content promotes a brand, product or service</label>
      <label><input type="checkbox" name="brand_organic" value="1"> Your brand (labelled Promotional content)</label>
      <label><input type="checkbox" name="brand_content" value="1"> Paid partnership (cannot be private, so unaudited Direct Post refuses it)</label>
      <label><input type="checkbox" name="confirm_direct" value="1" required> I consent to creating a private TikTok post immediately.</label>
      <button class="primary" type="submit">Publish privately now</button>
    </form>`:
    '<p class="hint">'+esc(creatorError||"Direct Post requires video.publish consent and the Only me option. Reconnect in TikTok settings and consent to Direct Post, or use Send to TikTok inbox.")+'</p>';
  const body=`<div class="hero">
    <div class="hero-kicker">GS Grimoire | Final review</div>
    <h2>${TIKTOK_DIRECT_POST_VISIBLE?"Choose how to share on TikTok.":"Send to your TikTok inbox."}</h2>
    <p>${type==="PHOTO"?media.images.length+" images in carousel order":"One MP4 video"} | ${esc(p.label||"Untitled post")}. ${TIKTOK_DIRECT_POST_VISIBLE?"Both methods require":"Sending requires"} your approval PIN. Your calendar date does not trigger TikTok posting. For inbox transfer, add music inside the TikTok app. Direct Post can add TikTok recommended music to a photo carousel.</p>
    </div>
    <p><a href="/post/${esc(p.id)}">← Back to post</a></p>
    <style>
    .tiktok-carousel-preview{display:flex;gap:10px;overflow-x:auto;scroll-snap-type:x mandatory;margin:14px 0 22px;padding-bottom:10px}
    .tiktok-slide{margin:0;flex:0 0 min(190px,45vw);scroll-snap-align:start;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--panel)}
    .tiktok-slide img{width:100%;aspect-ratio:3/4;object-fit:cover;display:block}
    .tiktok-slide figcaption{font:750 12px system-ui,sans-serif;padding:8px 10px;color:var(--accent2)}
    </style>
    <section aria-label="Selected TikTok media">
      <div class="eyebrow">Your media | Final order</div>
      ${preview}
    </section>
    <p class="choice-advice">For photo carousels or link-based videos, TikTok must verify <code>${esc(TIKTOK_MEDIA_PREFIX)}</code> in your developer app. Original media stays private, and temporary links are created only after an explicit transfer.</p>
    ${TIKTOK_DIRECT_POST_VISIBLE?'<div class="step-heading" style="margin-top:23px"><span class="step-number">✓</span><div><h3>Select one publishing method</h3><p class="hint">These are independent choices. Nothing has been transferred yet.</p></div></div>':""}
    ${inbox}${direct}`;
  return html(page("TikTok publishing options",body,{login:session.login}));
}
