// Claude can prepare the Instagram carousel through update_draft: the same
// fenced save as the editor, own photos only, house caption rules, and never
// any sending. Real D1 in workerd; the production handler.
import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {createPost,ensureSchema,getPost} from "../src/db.ts";
import {handleUpdateDraft} from "../src/mcp.ts";
import type {Env} from "../src/env.ts";

let mf:Miniflare,db:D1Database;
before(async()=>{
  mf=new Miniflare(convertV4MiniflareOptions({modules:true,cf:false,script:"export default {fetch(){return new Response('')}}",
    compatibilityDate:"2026-09-01",d1Databases:["DB"]}));
  db=await mf.getD1Database("DB") as unknown as D1Database;
  await ensureSchema(db);
});
after(async()=>{await mf?.dispose();});

const IMG=(n:number)=>"https://raw.githubusercontent.com/GoofySpook/GSImageLibrary/main/test/"+n+".png";
const MSG="Winter cave map. Free in the Archive: patreon.com/GSGrimoire";
const env=()=>({DB:db,ALLOWED_GITHUB_LOGINS:"Alice",TIMEZONE:"Europe/Copenhagen"}) as unknown as Env;
const body=(r:any)=>JSON.parse(r.content[0].text);
const item=(url:string,o:Partial<{mode:"crop"|"pad";cx:number;cy:number;zoom:number;bg:any}>={})=>
  ({url,mode:"crop" as const,cx:0.5,cy:0.5,zoom:1,bg:"dark" as const,...o});
async function draft(){
  return createPost(db,{message:MSG,label:"Cave",release:"Maps",images:[IMG(1),IMG(2)],video:null,created_by:"test",
    scheduled_at:null,facebook_enabled:true,tiktok_enabled:false,bluesky:null} as any);
}
const ig=(items:any[],extra:any={})=>({caption:"Winter cave, four phases. #dnd #battlemap",frame:"4:5" as const,items,...extra});

test("update_draft sets the Instagram carousel and reads it back exactly",async()=>{
  const p=await draft();
  const want=ig([item(IMG(2),{mode:"pad",bg:"parchment"}),item(IMG(1),{cx:0.2,zoom:1.5})]);
  const r=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:p.updated_at,instagram:want} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
  assert.deepEqual((await getPost(db,p.id))!.instagram,want);
  assert.deepEqual(body(r).post.instagram.items,want.items);
  assert.match(body(r).post.instagram.note,/Prepared only/);
  // Other edits leave it alone; null removes it.
  const r2=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:body(r).updated_at,message:MSG+" Edited."} as any);
  assert.deepEqual((await getPost(db,p.id))!.instagram,want);
  const r3=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:body(r2).updated_at,instagram:null} as any);
  assert.equal(r3.isError,undefined);
  assert.equal((await getPost(db,p.id))!.instagram,null);
});

test("only this post's photos, house caption rules, and Instagram limits",async()=>{
  const p=await draft();
  const cases:[any,RegExp][]=[
    [ig([item("https://evil.example/x.png")]),/not one of this post's photos/],
    [ig([item(IMG(1)),item(IMG(1))]),/twice/],
    [ig([item(IMG(1))],{caption:"Only 5 kr. in the Archive"}),/Instagram caption:/],
    [ig([item(IMG(1))],{caption:Array.from({length:31},(_,i)=>"#t"+i).join(" ")}),/30 hashtags/],
  ];
  for(const [input,re] of cases){
    const r=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:p.updated_at,instagram:input} as any);
    assert.equal(r.isError,true);
    assert.match(JSON.stringify(body(r)),re);
  }
  assert.equal((await getPost(db,p.id))!.instagram,null,"nothing was saved");
  assert.equal((await getPost(db,p.id))!.updated_at,p.updated_at);
});

test("a photo added in the same update may be used",async()=>{
  const p=await draft();
  const r=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:p.updated_at,
    images:[IMG(1),IMG(2),IMG(3)],instagram:ig([item(IMG(3))])} as any);
  // IMG(3) is a GitHub image; preflight may refuse it offline, but never with the own-photo error.
  assert.doesNotMatch(JSON.stringify(body(r)),/not one of this post's photos/);
});

test("Instagram alone counts as a platform; stale versions save nothing",async()=>{
  const p=await draft();
  const r=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:p.updated_at,
    facebook_enabled:false,instagram:ig([item(IMG(1))])} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
  const saved=(await getPost(db,p.id))!;
  assert.equal(saved.facebook_enabled,false);
  assert.equal(saved.instagram!.items.length,1);
  const stale=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:p.updated_at,instagram:null} as any);
  assert.equal(stale.isError,true);
  assert.equal((await getPost(db,p.id))!.instagram!.items.length,1);
});

test("update_draft sets an Instagram Reel video and refuses photos plus video",async()=>{
  const vid="https://raw.githubusercontent.com/GoofySpook/GSImageLibrary/main/reel.mp4";
  const p=await createPost(db,{message:MSG,label:"Reel",release:"Maps",images:[],video:vid,created_by:"test",
    scheduled_at:null,facebook_enabled:true,tiktok_enabled:false,bluesky:null} as any);
  const want={caption:"Winter cave reel. #dnd",frame:"4:5" as const,items:[],video:vid};
  const r=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:p.updated_at,
    facebook_enabled:false,instagram:want} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
  assert.deepEqual((await getPost(db,p.id))!.instagram,want);
  const bad=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:body(r).updated_at,
    instagram:{...want,items:[item(IMG(1))]}} as any);
  assert.equal(bad.isError,true);
  assert.match(JSON.stringify(body(bad)),/either Instagram photos or a Reel video/);
  assert.deepEqual((await getPost(db,p.id))!.instagram,want,"refusal saved nothing");
});

test("createPost stores an Instagram Reel and the TikTok auto-music preference",async()=>{
  const vid="https://raw.githubusercontent.com/GoofySpook/GSImageLibrary/main/reel2.mp4";
  const p=await createPost(db,{message:MSG,label:"Reel only",release:"Maps",images:[IMG(1)],video:null,created_by:"test",
    scheduled_at:null,facebook_enabled:false,tiktok_enabled:true,tiktok_auto_music:true,bluesky:null,
    instagram:{caption:"Reel only. #dnd",frame:"4:5",items:[],video:vid}} as any);
  const saved=(await getPost(db,p.id))!;
  assert.equal(saved.instagram!.video,vid);
  assert.equal(saved.tiktok_auto_music,true);
  const r=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:p.updated_at,tiktok_auto_music:false} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
  assert.equal((await getPost(db,p.id))!.tiktok_auto_music,false);
});

test("carousel with explicit video null saves without a false mismatch",async()=>{
  const p=await draft();
  const r=await handleUpdateDraft(env(),"https://x","Alice",{id:p.id,expected_updated_at:p.updated_at,
    instagram:{...ig([item(IMG(1))]),video:null}} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
  assert.equal((await getPost(db,p.id))!.instagram!.items.length,1);
});

// draft_post itself, through the real MCP tool: the Instagram Reel path and
// its upload:// ownership checks. Removing either ownership line in mcp.ts
// (draft_post or update_draft) must turn one of these red.
import {createMcpHandler} from "agents/mcp/server";
import {buildServer} from "../src/mcp.ts";
import {uploadStatusForOwner} from "../src/upload.ts";

const ALICE_REEL="upload://"+"a".repeat(32)+".mp4";
const BOB_REEL="upload://"+"b".repeat(32)+".mp4";
const PENDING_REEL="upload://"+"c".repeat(32)+".mp4";
async function seedUploads(){
  await uploadStatusForOwner(db,ALICE_REEL,"Alice"); // creates the uploads table
  const now=new Date().toISOString();
  for(const [id,status,by] of [["a".repeat(32),"stored","Alice"],["b".repeat(32),"stored","Bob"],["c".repeat(32),"pending","Alice"]] as const)
    await db.prepare("INSERT OR IGNORE INTO uploads (id, token_hash, ext, max_bytes, status, created_at, expires_at, bytes, created_by) VALUES (?, 'hash', 'mp4', 20000000, ?, ?, ?, 200, ?)")
      .bind(id,status,now,now,by).run();
}
async function callDraftPost(login:string,args:object){
  const e={DB:db,ALLOWED_GITHUB_LOGINS:"Alice,Bob",TIMEZONE:"Europe/Copenhagen"} as unknown as Env;
  const handler=createMcpHandler(()=>buildServer(e,"https://poster.test"),{authContext:{props:{login}}});
  const response=await handler.fetch(new Request("https://poster.test/mcp",{
    method:"POST",
    headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream","MCP-Protocol-Version":"2025-11-25"},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"draft_post",arguments:args}}),
  }));
  const text=await response.text();
  assert.equal(response.status,200,text);
  const message=JSON.parse(response.headers.get("Content-Type")?.startsWith("text/event-stream")
    ? text.match(/^data: (.*)$/m)?.[1] ?? "" : text);
  assert.ok(message.result,text);
  return {isError:message.result.isError,body:JSON.parse(message.result.content[0].text)};
}
const reelDraft=(video:string,extra:any={})=>({message:MSG,label:"Reel draft",facebook_enabled:false,tiktok_enabled:false,
  instagram:{caption:"Winter cave reel. #dnd",frame:"4:5",items:[],video},...extra});

test("draft_post saves an Instagram-only Reel from the owner's stored upload, unapproved",async()=>{
  await seedUploads();
  const r=await callDraftPost("Alice",reelDraft(ALICE_REEL));
  assert.equal(r.isError,undefined,JSON.stringify(r.body));
  const saved=(await getPost(db,r.body.post.id))!;
  assert.equal(saved.instagram!.video,ALICE_REEL);
  assert.equal(saved.facebook_enabled,false);
  assert.equal(saved.status,"draft");
  assert.equal(saved.approved_at,null);
});

test("draft_post refuses another editor's Reel, a pending upload, an empty target and a priced caption",async()=>{
  await seedUploads();
  const cases:[any,RegExp][]=[
    [reelDraft(BOB_REEL),/does not belong/],
    [reelDraft(PENDING_REEL),/not stored/],
    [{message:MSG,facebook_enabled:false,instagram:{caption:"Winter cave. #dnd",frame:"4:5",items:[]}},/add carousel photos or a Reel video/],
    [reelDraft(ALICE_REEL,{instagram:{caption:"Only 5 kr. in the Archive",frame:"4:5",items:[],video:ALICE_REEL}}),/Instagram caption:/],
  ];
  for(const [args,re] of cases){
    const r=await callDraftPost("Alice",args);
    assert.equal(r.isError,true,JSON.stringify(r.body));
    assert.match(JSON.stringify(r.body),re);
  }
});

test("a Reel-only GitHub MP4 draft can then be edited without resending instagram",async()=>{
  const vid="https://raw.githubusercontent.com/GoofySpook/GSImageLibrary/main/reel-only.mp4";
  const r=await callDraftPost("Alice",reelDraft(vid,{video:vid}));
  assert.equal(r.isError,undefined,JSON.stringify(r.body));
  const id=r.body.post.id;
  const e={DB:db,ALLOWED_GITHUB_LOGINS:"Alice,Bob",TIMEZONE:"Europe/Copenhagen"} as unknown as Env;
  const edited=await handleUpdateDraft(e,"https://poster.test","Alice",
    {id,expected_updated_at:r.body.post.updated_at,label:"Renamed reel"} as any);
  assert.equal(edited.isError,undefined,JSON.stringify(body(edited)));
  const saved=(await getPost(db,id))!;
  assert.equal(saved.label,"Renamed reel");
  assert.equal(saved.instagram!.video,vid);
  // update_draft ownership: another editor's upload cannot be attached here either.
  await seedUploads();
  const stolen=await handleUpdateDraft(e,"https://poster.test","Alice",
    {id,expected_updated_at:saved.updated_at,instagram:{caption:"Winter cave reel. #dnd",frame:"4:5",items:[],video:BOB_REEL}} as any);
  assert.equal(stolen.isError,true);
  assert.match(JSON.stringify(body(stolen)),/does not belong/);
  assert.equal((await getPost(db,id))!.instagram!.video,vid,"refusal saved nothing");
});
