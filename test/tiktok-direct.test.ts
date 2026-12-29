// Issue #149: TikTok mode choice. Inbox stays default; Direct Post is
// PIN-approved, frozen, cron-fired at publish_at, private while unaudited.
// Real bundled handleWeb in workerd; fake TikTok API; no real post.
import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {createPost,deletePost,ensureSchema,getPost} from "../src/db.ts";
import {ensureTikTokSchema,sealTikTokTokens} from "../src/tiktok.ts";
import {ensureTikTokInboxSchema} from "../src/tiktok-inbox.ts";
import {cancelTikTokJob,closeAmbiguousTikTokJob,ensureTikTokJobs,getTikTokJob,processTikTokBatch,retryTikTokJob} from "../src/tiktok-direct.ts";
import {validateTikTokPostOptions} from "../src/tiktok-posting.ts";
import {tiktokReleasePlan} from "../src/tiktok-release.ts";
import {handleUpdateDraft} from "../src/mcp.ts";
import {csrfToken,makeSession,SESSION_COOKIE,type Session} from "../src/session.ts";
import type {Env} from "../src/env.ts";

const ORIGIN="https://gs-poster.test";
const SECRET="test-cookie-secret";
const PIN="975310";
const TT_KEY="this-is-a-secure-test-only-encryption-key-456";
const signer={COOKIE_SECRET:SECRET} as Env;
const MSG="Goblin carousel. Free in the Archive: patreon.com/GSGrimoire";
let mf:Miniflare,db:D1Database;
const outbound:{method:string;url:string;body:string}[]=[];
let tiktokMode:"ok"|"reject"|"network"="ok";
let seq=0;

async function fakeTikTok(req:Request):Promise<Response>{
  const body=req.method==="GET"?"":await req.clone().text().catch(()=>"");
  outbound.push({method:req.method,url:req.url,body});
  const u=new URL(req.url);
  if(u.hostname==="open.tiktokapis.com"&&u.pathname.endsWith("/creator_info/query/"))
    return Response.json({data:{creator_username:"gsgrimoire",creator_nickname:"GS Grimoire",
      privacy_level_options:["PUBLIC_TO_EVERYONE","MUTUAL_FOLLOW_FRIENDS","SELF_ONLY"],
      comment_disabled:false,duet_disabled:false,stitch_disabled:true,
      max_video_post_duration_sec:600},error:{code:"ok"}});
  if(u.hostname==="open.tiktokapis.com"&&u.pathname.endsWith("/init/")){
    if(tiktokMode==="network")return new Response("upstream timeout",{status:504});
    if(tiktokMode==="reject")return Response.json(
      {error:{code:"unaudited_client_can_only_post_to_private_accounts",message:"x"}},{status:403});
    return Response.json({data:{publish_id:"p_pub_test_"+(++seq)},error:{code:"ok"}});
  }
  return new Response("blocked in test",{status:599});
}

before(async()=>{
  const out=await build({entryPoints:["test/fixtures/web-entry.ts"],bundle:true,format:"esm",
    platform:"neutral",target:"es2022",write:false,external:["cloudflare:*","node:*"],
    conditions:["workerd","worker","browser"],mainFields:["module","main"],logLevel:"silent"});
  mf=new Miniflare(convertV4MiniflareOptions({modules:true,cf:false,script:out.outputFiles[0].text,
    compatibilityDate:"2026-09-01",compatibilityFlags:["nodejs_compat"],d1Databases:["DB"],r2Buckets:["UPLOADS"],
    outboundService:fakeTikTok,
    bindings:{COOKIE_SECRET:SECRET,ALLOWED_GITHUB_LOGINS:"gsgrimoire",APPROVE_PIN:PIN,TIMEZONE:"Europe/Copenhagen",
      TIKTOK_CLIENT_KEY:"sandbox-key",TIKTOK_CLIENT_SECRET:"sandbox-secret",TIKTOK_TOKEN_ENCRYPTION_KEY:TT_KEY}}));
  db=await mf.getD1Database("DB") as unknown as D1Database;
  await ensureSchema(db);await ensureTikTokSchema(db);await ensureTikTokInboxSchema(db);await ensureTikTokJobs(db);
});
after(async()=>{await mf?.dispose();});

const env=()=>({DB:db,ALLOWED_GITHUB_LOGINS:"GSGrimoire",TIMEZONE:"Europe/Copenhagen",
  TIKTOK_CLIENT_KEY:"sandbox-key",TIKTOK_CLIENT_SECRET:"sandbox-secret",
  TIKTOK_TOKEN_ENCRYPTION_KEY:TT_KEY}) as unknown as Env;

async function connectTikTok(scope="user.info.basic,video.upload,video.publish"){
  const now=Math.floor(Date.now()/1000);
  const token={access_token:"test-access",refresh_token:"test-refresh",open_id:"creator",scope,
    expires_in:3600,refresh_expires_in:200000,token_type:"Bearer"};
  await db.prepare("DELETE FROM tiktok_accounts").run();
  await db.prepare("INSERT INTO tiktok_accounts(account_key,open_id,token_cipher,scopes,connected_by,access_expires_at,refresh_expires_at,updated_at) VALUES('primary',?,?,?,?,?,?,?)")
    .bind("creator",await sealTikTokTokens(env(),token),scope,"GSGrimoire",now+3600,now+200000,new Date().toISOString()).run();
}
const hex=(n:number)=>("a".repeat(28)+String(n).padStart(4,"0")).slice(0,32);
async function ttDraft(mode:"inbox"|"direct"="direct",scheduledH=3){
  const images=[1,2,3].map(i=>"upload://"+hex(++seq*10+i)+".png");
  return createPost(db,{message:MSG,label:"Internal title",tiktok_title:"Public goblin gallery",
    release:"NPC",images,tiktok_images:images,video:null,created_by:"test",
    scheduled_at:new Date(Date.now()+scheduledH*3600e3).toISOString(),
    facebook_enabled:false,tiktok_enabled:true,tiktok_mode:mode,tiktok_auto_music:true,bluesky:null} as any);
}
async function send(path:string,fields:Record<string,string>){
  const raw=await makeSession(signer,"GSGrimoire");
  const csrf=await csrfToken(signer,{login:"GSGrimoire",raw} as Session);
  return mf.dispatchFetch(ORIGIN+path,{method:"POST",
    headers:{Origin:ORIGIN,"Sec-Fetch-Site":"same-origin","Content-Type":"application/x-www-form-urlencoded",
      Cookie:SESSION_COOKIE+"="+raw},
    body:new URLSearchParams({csrf,...fields}).toString(),redirect:"manual"});
}
async function page(id:string){
  const raw=await makeSession(signer,"GSGrimoire");
  return (await mf.dispatchFetch(ORIGIN+"/post/"+id,{headers:{Cookie:SESSION_COOKIE+"="+raw}})).text();
}
const approveDirect=(p:{id:string;updated_at:string},extra:Record<string,string>={})=>
  send("/post/"+p.id+"/approve",{expected_updated_at:p.updated_at,target_tiktok:"1",confirm_tiktok:"1",
    tiktok_privacy:"SELF_ONLY",tiktok_auto_music_release:"1",pin:PIN,...extra});
const initCalls=()=>outbound.filter(r=>r.url.endsWith("/init/"));
const reset=async()=>{outbound.length=0;tiktokMode="ok";
  await db.prepare("DELETE FROM pin_failures").run();};
/** Run cron with the fake TikTok API as global fetch. */
async function cron(now=new Date()){
  const real=globalThis.fetch;
  globalThis.fetch=((input:any,init:any)=>fakeTikTok(new Request(input,init))) as typeof fetch;
  try{await processTikTokBatch(env(),now);}finally{globalThis.fetch=real;}
}

test("mode defaults to inbox, direct round-trips through storage and MCP update",async()=>{
  await reset();await connectTikTok();
  const img="https://raw.githubusercontent.com/GoofySpook/GSImageLibrary/main/mode.png";
  const p=await createPost(db,{message:MSG,label:"Mode",tiktok_title:"Public title",release:"NPC",
    images:[img],tiktok_images:[img],video:null,created_by:"test",scheduled_at:null,
    facebook_enabled:false,tiktok_enabled:true,bluesky:null} as any);
  assert.equal((await getPost(db,p.id))!.tiktok_mode,"inbox");
  const r=await handleUpdateDraft(env(),"https://x","GSGrimoire",
    {id:p.id,expected_updated_at:p.updated_at,tiktok_mode:"direct"} as any);
  assert.equal(r.isError,undefined,JSON.stringify(r));
  const saved=(await getPost(db,p.id))!;
  assert.equal(saved.tiktok_mode,"direct");
  assert.match(JSON.parse(r.content[0].text).post.tiktok_mode,/direct/);
  const bad=await handleUpdateDraft(env(),"https://x","GSGrimoire",
    {id:p.id,expected_updated_at:saved.updated_at,tiktok_mode:"public"} as any);
  // Schema enum is enforced by the MCP layer; the handler must never store it.
  assert.notEqual((await getPost(db,p.id))!.tiktok_mode,"public" as any);
  void bad;
});

test("direct plan requires video.publish and explains the inbox alternative",async()=>{
  const p=await ttDraft("direct");
  const plan=tiktokReleasePlan(p,{scopes:"user.info.basic,video.upload"},null,null);
  assert.equal(plan.ok,false);
  if(!plan.ok)assert.match(plan.reason,/video\.publish.*Send to TikTok inbox/);
  const ok=tiktokReleasePlan(p,{scopes:"user.info.basic,video.publish"},null,null);
  assert.equal(ok.ok,true);
  if(ok.ok)assert.equal(ok.mode,"direct");
});

test("privacy and commercial validation explain the unaudited limits",()=>{
  const base={mode:"DIRECT_POST" as const,mediaType:"PHOTO" as const,caption:MSG,title:"T",
    privacy:"SELF_ONLY",disableComment:true,disableDuet:true,disableStitch:true,
    autoMusic:true,brandOrganic:false,brandContent:false,aiGenerated:false};
  assert.doesNotThrow(()=>validateTikTokPostOptions(base));
  assert.doesNotThrow(()=>validateTikTokPostOptions({...base,brandOrganic:true,brandContent:false}));
  assert.throws(()=>validateTikTokPostOptions({...base,privacy:"PUBLIC_TO_EVERYONE"}),
    /not audited.*private Only me.*Everyone in TikTok.*Send to TikTok inbox/);
  assert.throws(()=>validateTikTokPostOptions({...base,brandContent:true}),
    /Branded content visibility cannot be private/);
});

test("editor shows direct choices with no privacy default and honest wording",async()=>{
  await reset();await connectTikTok();
  const p=await ttDraft("direct");
  const html=await page(p.id);
  assert.match(html,/Direct Post at the publish time/);
  assert.match(html,/private Only me post/);
  assert.match(html,/account must be set to private when it posts/);
  assert.match(html,/name="tiktok_privacy" required/);
  assert.match(html,/<option value="" selected>Choose privacy<\/option>/);
  assert.match(html,/PUBLIC_TO_EVERYONE \(needs TikTok app audit\)/);
  assert.match(html,/Music Usage Confirmation/);
  assert.equal(initCalls().length,0,"rendering sends nothing");
});

test("PIN approval queues scheduled direct, cron fires once at due time, no duplicate",async()=>{
  await reset();await connectTikTok();
  const p=await ttDraft("direct",3);
  const r=await approveDirect(p);
  const html=await r.text();
  assert.equal(r.status,200,html.match(/notice err" role="alert">([^<]+)/)?.[1]??html.slice(0,600));
  assert.match(html,/approved for Direct Post at/);
  assert.match(html,/private Only me post/);
  assert.equal(initCalls().length,0,"approval queues, it does not send");
  const job=(await getTikTokJob(db,p.id))!;
  assert.equal(job.status,"scheduled");
  assert.equal(job.privacy,"SELF_ONLY");
  assert.equal(job.auto_music,true);
  // Delete is blocked while the job is in flight.
  assert.equal(await deletePost(db,p.id,["draft","rejected"]),false);
  // Cron before due time sends nothing.
  await cron(new Date(Date.now()+3600e3));
  assert.equal(initCalls().length,0);
  // Cron at due time sends exactly one DIRECT_POST with auto music.
  await cron(new Date(Date.now()+4*3600e3));
  assert.equal(initCalls().length,1);
  const payload=JSON.parse(initCalls()[0].body);
  assert.equal(payload.post_mode,"DIRECT_POST");
  assert.equal(payload.post_info.privacy_level,"SELF_ONLY");
  assert.equal(payload.post_info.auto_add_music,true);
  assert.equal(payload.post_info.brand_organic_toggle,false);
  assert.equal((await getTikTokJob(db,p.id))!.status,"done");
  const transfer=await db.prepare("SELECT status,post_mode FROM tiktok_inbox_transfers WHERE post_id=?")
    .bind(p.id).first<any>();
  assert.equal(transfer.status,"processing");
  assert.equal(transfer.post_mode,"DIRECT_POST");
  // Second cron run never resends.
  await cron(new Date(Date.now()+5*3600e3));
  assert.equal(initCalls().length,1);
});

test("approval without a privacy choice is refused and queues nothing",async()=>{
  await reset();await connectTikTok();
  const p=await ttDraft("direct");
  const r=await send("/post/"+p.id+"/approve",{expected_updated_at:p.updated_at,target_tiktok:"1",
    confirm_tiktok:"1",pin:PIN});
  assert.notEqual(r.status,200);
  assert.match(await r.text(),/Choose a TikTok privacy level/);
  assert.equal(await getTikTokJob(db,p.id),null);
  assert.equal(initCalls().length,0);
});

test("definite unaudited refusal is retryable; unclear outcome is not",async()=>{
  await reset();await connectTikTok();
  const p=await ttDraft("direct",0);
  await db.prepare("UPDATE posts SET scheduled_at=NULL WHERE id=?").bind(p.id).run();
  const fresh=(await getPost(db,p.id))!;
  const r=await approveDirect(fresh);
  assert.equal(r.status,200,await r.clone().text().then(t=>t.slice(0,400)));
  tiktokMode="reject";
  await cron();
  let job=(await getTikTokJob(db,p.id))!;
  assert.equal(job.status,"failed");
  assert.equal(job.ambiguous,false);
  assert.match(job.error!,/not audited.*private|private.*account/i);
  assert.match(job.error!,/Nothing reached TikTok; fix the cause and retry/);
  // Retry with PIN route, then cron succeeds.
  tiktokMode="ok";
  const retry=await send("/post/"+p.id+"/tiktok-direct-retry",{pin:PIN});
  assert.equal(retry.status,200);
  await cron();
  job=(await getTikTokJob(db,p.id))!;
  assert.equal(job.status,"done");

  const q=await ttDraft("direct",0);
  await db.prepare("UPDATE posts SET scheduled_at=NULL WHERE id=?").bind(q.id).run();
  const qFresh=(await getPost(db,q.id))!;
  assert.equal((await approveDirect(qFresh)).status,200);
  tiktokMode="network";
  await cron();
  const qJob=(await getTikTokJob(db,q.id))!;
  assert.equal(qJob.status,"failed");
  assert.equal(qJob.ambiguous,true);
  assert.match(qJob.error!,/will not send it again/);
  assert.equal(await retryTikTokJob(env(),q.id,"GSGrimoire"),false,"unclear outcome never retries");
  const calls=initCalls().length;
  await cron();
  assert.equal(initCalls().length,calls,"cron does not resend an unclear job");
  assert.equal(await closeAmbiguousTikTokJob(env(),q.id,"GSGrimoire"),true);
});

test("cancel stops a waiting job and releases the delete guard",async()=>{
  await reset();await connectTikTok();
  const p=await ttDraft("direct");
  assert.equal((await approveDirect(p)).status,200);
  assert.equal(await deletePost(db,p.id,["draft","rejected"]),false);
  assert.equal(await cancelTikTokJob(env(),p.id,"GSGrimoire"),true);
  await cron(new Date(Date.now()+9*3600e3));
  assert.equal(initCalls().length,0,"cancelled job never sends");
  assert.equal(await deletePost(db,p.id,["draft","rejected"]),true);
});

test("P1-1 retryable FAILED transfer: approval queues and cron resends once",async()=>{
  await reset();await connectTikTok();
  const p=await ttDraft("direct",0);
  await db.prepare("UPDATE posts SET scheduled_at=NULL WHERE id=?").bind(p.id).run();
  const now=new Date().toISOString();
  await db.prepare(`INSERT INTO tiktok_inbox_transfers(post_id,status,publish_id,media_ref,created_at,updated_at,sent_by,error,remote_status,post_mode,media_type,failure_code)
    VALUES(?,'failed','p_old_failed','[]',?,?, 'GSGrimoire','x','FAILED','DIRECT_POST','PHOTO','photo_pull_failed')`)
    .bind(p.id,now,now).run();
  const fresh=(await getPost(db,p.id))!;
  assert.equal((await approveDirect(fresh)).status,200);
  await cron();
  assert.equal(initCalls().length,1,"cron must not reject a retryable transfer as ambiguous");
  assert.equal((await getTikTokJob(db,p.id))!.status,"done");
  // Job retry path accepts the same retryable definition.
  const q=await ttDraft("direct",0);
  await db.prepare("UPDATE posts SET scheduled_at=NULL WHERE id=?").bind(q.id).run();
  assert.equal((await approveDirect((await getPost(db,q.id))!)).status,200);
  await db.prepare(`INSERT INTO tiktok_inbox_transfers(post_id,status,publish_id,media_ref,created_at,updated_at,sent_by,error,remote_status,post_mode,media_type,failure_code)
    VALUES(?,'failed','p_old_failed2','[]',?,?, 'GSGrimoire','x','FAILED','DIRECT_POST','PHOTO','internal')`)
    .bind(q.id,now,now).run();
  await db.prepare("UPDATE tiktok_jobs SET status='failed',ambiguous=0,error='x' WHERE post_id=?").bind(q.id).run();
  assert.equal(await retryTikTokJob(env(),q.id,"GSGrimoire"),true);
  await cron();
  assert.equal((await getTikTokJob(db,q.id))!.status,"done");
});

test("P1-2 immediate TikTok sends refuse while a direct job exists",async()=>{
  await reset();await connectTikTok();
  const p=await ttDraft("direct");
  assert.equal((await approveDirect(p)).status,200);
  const fresh=(await getPost(db,p.id))!;
  const sendNow=await send("/post/"+p.id+"/tiktok-send",{expected_updated_at:fresh.updated_at,
    confirm_tiktok:"1",confirm_direct:"1",post_mode:"DIRECT_POST",media_type:"PHOTO",
    privacy_level:"SELF_ONLY",tiktok_title:"Public goblin gallery",pin:PIN});
  assert.notEqual(sendNow.status,200);
  assert.match(await sendNow.text(),/already has an approved TikTok Direct Post/);
  const upload=await send("/post/"+p.id+"/tiktok-upload",{expected_updated_at:fresh.updated_at,
    confirm_tiktok:"1",pin:PIN});
  assert.notEqual(upload.status,200);
  assert.match(await upload.text(),/already has an approved TikTok Direct Post/);
  const raw=await makeSession(signer,"GSGrimoire");
  const options=await mf.dispatchFetch(ORIGIN+"/post/"+p.id+"/tiktok-options",
    {headers:{Cookie:SESSION_COOKIE+"="+raw}});
  assert.equal(options.status,409);
  assert.match(await options.text(),/already approved/);
  assert.equal(initCalls().length,0,"nothing sent immediately");
  assert.equal((await getTikTokJob(db,p.id))!.status,"scheduled");
});

test("P1-3 interrupted sending sweeps to unclear; live sending cannot close",async()=>{
  await reset();await connectTikTok();
  await db.prepare("UPDATE tiktok_jobs SET status='cancelled' WHERE status IN ('scheduled','preparing')").run();
  const p=await ttDraft("direct");
  assert.equal((await approveDirect(p)).status,200);
  const future=new Date(Date.now()+5*3600e3).toISOString();
  await db.prepare("UPDATE tiktok_jobs SET status='sending',lease_until=? WHERE post_id=?")
    .bind(future,p.id).run();
  assert.equal(await closeAmbiguousTikTokJob(env(),p.id,"GSGrimoire"),false,"live send cannot close");
  const callsBefore=initCalls().length;
  await cron(new Date(Date.now()+4*3600e3));
  assert.equal((await getTikTokJob(db,p.id))!.status,"sending","live send left alone");
  assert.equal(initCalls().length,callsBefore);
  const past=new Date(Date.now()+3*3600e3).toISOString();
  await db.prepare("UPDATE tiktok_jobs SET lease_until=? WHERE post_id=?").bind(past,p.id).run();
  await cron(new Date(Date.now()+4*3600e3));
  const job=(await getTikTokJob(db,p.id))!;
  assert.equal(job.status,"failed");
  assert.equal(job.ambiguous,true);
  assert.match(job.error!,/may or may not be on TikTok/);
  assert.equal(initCalls().length,callsBefore,"interrupted send never resent");
  assert.equal(await retryTikTokJob(env(),p.id,"GSGrimoire"),false);
  assert.equal(await closeAmbiguousTikTokJob(env(),p.id,"GSGrimoire"),true);
});

test("P1-4 mixed approval validation failure approves nothing",async()=>{
  await reset();await connectTikTok();
  for(const extra of [{},{tiktok_privacy:"SELF_ONLY",tiktok_commercial:"1"}]){
    const images=[1,2].map(i=>"upload://"+hex(++seq*10+i)+".png");
    const p=await createPost(db,{message:MSG,label:"Mixed",tiktok_title:"Public goblin gallery",
      release:"NPC",images,tiktok_images:images,video:null,created_by:"test",
      scheduled_at:new Date(Date.now()+3*3600e3).toISOString(),
      facebook_enabled:true,tiktok_enabled:true,tiktok_mode:"direct",bluesky:null} as any);
    const r=await send("/post/"+p.id+"/approve",{expected_updated_at:p.updated_at,
      target_facebook:"1",target_tiktok:"1",confirm_tiktok:"1",pin:PIN,...extra});
    assert.equal(r.status,400);
    assert.match(await r.text(),/Nothing was approved for any platform/);
    const saved=(await getPost(db,p.id))!;
    assert.equal(saved.status,"draft","sibling approval must not proceed");
    assert.equal(saved.approved_at,null);
    assert.equal(await getTikTokJob(db,p.id),null);
  }
  assert.equal(initCalls().length,0);
});

test("P1-5 standalone scheduled direct is not reclassified as inbox on page load",async()=>{
  await reset();await connectTikTok();
  const p=await ttDraft("direct",0);
  await db.prepare("UPDATE posts SET scheduled_at=NULL WHERE id=?").bind(p.id).run();
  assert.equal((await approveDirect((await getPost(db,p.id))!)).status,200);
  await cron();
  assert.equal((await getTikTokJob(db,p.id))!.status,"done");
  const html=await page(p.id);
  assert.match(html,/TikTok Direct Post/);
  const saved=(await getPost(db,p.id))!;
  assert.equal(saved.status,"draft","inbox reconciliation must not move a direct post");
  assert.equal(saved.approved_at,null);
});
