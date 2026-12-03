// Owner decision 2 December 2026: drafts carry group and subreddit suggestions
// for Gus. They are stored with the draft and shown on the review page, never
// published and never checked against the house rules.
import {before,after,test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {createPost,ensureSchema,getPost,listPosts,saveEditorDraft} from "../src/db.ts";
import {handleGetPost,handleUpdateDraft} from "../src/mcp.ts";
import {groupSuggestionsSchema,renderGroupSuggestions,MAX_GROUP_SUGGESTIONS,MAX_SUBREDDIT_SUGGESTIONS} from "../src/group-suggestions.ts";
import type {Env} from "../src/env.ts";

const ORIGIN="https://gs-poster.test";
let mf:Miniflare,db:D1Database;

before(async()=>{
  mf=new Miniflare(convertV4MiniflareOptions({modules:true,cf:false,
    script:"export default {fetch(){return new Response('')}}",
    compatibilityDate:"2026-09-01",d1Databases:["DB"]}));
  db=await mf.getD1Database("DB") as unknown as D1Database;
  // A deployed database from before this change: posts has no group_suggestions column.
  await db.prepare(`CREATE TABLE posts (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    status TEXT NOT NULL, label TEXT, release TEXT, message TEXT NOT NULL, link TEXT, images TEXT NOT NULL DEFAULT '[]',
    scheduled_at TEXT, fb_post_id TEXT, permalink TEXT, note TEXT, error TEXT, created_by TEXT, approved_at TEXT)`).run();
  await db.prepare(`INSERT INTO posts (id,created_at,updated_at,status,message) VALUES ('p_old','2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z','draft','Old draft')`).run();
  await ensureSchema(db);
});
after(async()=>{await mf?.dispose();});

const MSG="Four goblins wait in the cave. Free in the Archive: patreon.com/GSGrimoire";
const SUGGESTIONS={
  groups:[
    {name:"D&D 5e Dungeon Masters",url:"https://www.facebook.com/groups/example",angle:"A ready encounter for a busy DM."},
    {name:"TTRPG Map Makers",angle:"Show the cave map first."},
  ],
  subreddits:[{name:"r/DnDBehindTheScreen",angle:"Lead with the encounter design."}],
};
function envWith():Env{return {DB:db,ALLOWED_GITHUB_LOGINS:"Alice",TIMEZONE:"Europe/Copenhagen"} as unknown as Env;}
function body(r:any){return JSON.parse(r.content[0].text);}
async function draft(group_suggestions:any=null){
  return createPost(db,{message:MSG,label:"Goblins",release:"NPC",images:[],video:null,created_by:"test",
    scheduled_at:null,facebook_enabled:true,tiktok_enabled:false,bluesky:null,group_suggestions} as any);
}

test("migration adds the column to an existing posts table and keeps old rows",async()=>{
  const cols=(await db.prepare("PRAGMA table_info(posts)").all<{name:string}>()).results.map(c=>c.name);
  assert.ok(cols.includes("group_suggestions"));
  const old=await getPost(db,"p_old");
  assert.equal(old?.message,"Old draft");
  assert.equal(old?.group_suggestions,null);
});

test("a new draft stores the suggestions and get_post returns them",async()=>{
  const p=await draft(groupSuggestionsSchema.parse(SUGGESTIONS));
  assert.deepEqual(p.group_suggestions,SUGGESTIONS);
  const r=await handleGetPost(envWith(),ORIGIN,"Alice",p.id);
  assert.deepEqual(body(r).group_suggestions,SUGGESTIONS);
  assert.equal(body(r).message,MSG,"the caption is untouched by the suggestions");
});

test("update_draft sets, keeps when omitted, and removes with null",async()=>{
  const p=await draft();
  let r=await handleUpdateDraft(envWith(),ORIGIN,"Alice",{id:p.id,group_suggestions:groupSuggestionsSchema.parse(SUGGESTIONS),expected_updated_at:p.updated_at} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
  assert.deepEqual(body(r).post.group_suggestions,SUGGESTIONS);
  r=await handleUpdateDraft(envWith(),ORIGIN,"Alice",{id:p.id,label:"Renamed",expected_updated_at:body(r).updated_at} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
  assert.deepEqual((await getPost(db,p.id))!.group_suggestions,SUGGESTIONS);
  r=await handleUpdateDraft(envWith(),ORIGIN,"Alice",{id:p.id,group_suggestions:null,expected_updated_at:body(r).updated_at} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
  assert.equal((await getPost(db,p.id))!.group_suggestions,null);
});

test("empty lists are stored as no suggestions",async()=>{
  const p=await draft();
  const r=await handleUpdateDraft(envWith(),ORIGIN,"Alice",{id:p.id,group_suggestions:{groups:[],subreddits:[]},expected_updated_at:p.updated_at} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
  assert.equal((await getPost(db,p.id))!.group_suggestions,null);
  const raw=await db.prepare("SELECT group_suggestions FROM posts WHERE id=?").bind(p.id).first<{group_suggestions:string|null}>();
  assert.equal(raw?.group_suggestions,null);
});

test("the web editor save keeps the suggestions it does not edit",async()=>{
  const p=await draft(groupSuggestionsSchema.parse(SUGGESTIONS));
  const v=await saveEditorDraft(db,p.id,p.updated_at,{message:MSG+" Edited.",tiktok_caption:null,tiktok_title:null,
    bluesky_enabled:false,instagram_enabled:false,images:[],tiktok_images:null,video:null,tiktok_video:null,
    facebook_enabled:true,tiktok_enabled:false,scheduled_at:null,label:"Goblins",release:"NPC"},null);
  assert.ok(v);
  const saved=(await getPost(db,p.id))!;
  assert.equal(saved.message,MSG+" Edited.");
  assert.deepEqual(saved.group_suggestions,SUGGESTIONS);
});

test("suggestions are not checked against the house rules",async()=>{
  // Prices and em dashes are refused in captions; in notes for Gus they are fine.
  const notes=groupSuggestionsSchema.parse({groups:[{name:"Deals — TTRPG",angle:"They like $5 bundles."}]});
  const p=await draft();
  const r=await handleUpdateDraft(envWith(),ORIGIN,"Alice",{id:p.id,group_suggestions:notes,expected_updated_at:p.updated_at} as any);
  assert.equal(r.isError,undefined,JSON.stringify(body(r)));
});

test("the schema enforces limits, Facebook https links and subreddit names",()=>{
  const g=(n:number)=>Array.from({length:n},(_,i)=>({name:"G"+i,angle:"a"}));
  const s=(n:number)=>Array.from({length:n},(_,i)=>({name:"r/sub"+i,angle:"a"}));
  assert.ok(groupSuggestionsSchema.safeParse({groups:g(MAX_GROUP_SUGGESTIONS)}).success);
  assert.ok(!groupSuggestionsSchema.safeParse({groups:g(MAX_GROUP_SUGGESTIONS+1)}).success);
  assert.ok(groupSuggestionsSchema.safeParse({subreddits:s(MAX_SUBREDDIT_SUGGESTIONS)}).success);
  assert.ok(!groupSuggestionsSchema.safeParse({subreddits:s(MAX_SUBREDDIT_SUGGESTIONS+1)}).success);
  for(const url of ["http://www.facebook.com/groups/x","https://evil.example/groups/x","javascript:alert(1)",
    "https://www.facebook.com.evil.example/x","https://user:pw@www.facebook.com/groups/x",
    "https://www.facebook.com/about","https://www.facebook.com:8443/groups/x",
    "https://www.facebook.com/groups/x/posts/123"])
    assert.ok(!groupSuggestionsSchema.safeParse({groups:[{name:"G",url,angle:"a"}]}).success,url);
  const group = groupSuggestionsSchema.parse({
    groups:[{name:"G",url:"https://WWW.FACEBOOK.COM/groups/example/?ref=share#top",angle:"a"}],
  }).groups[0];
  assert.equal(group.url,"https://www.facebook.com/groups/example/");
  for(const name of ["DnD","r/","r/a","r/has space","r/../x","r/abcdefghijklmnopqrstuv"])
    assert.ok(!groupSuggestionsSchema.safeParse({subreddits:[{name,angle:"a"}]}).success,name);
  assert.ok(!groupSuggestionsSchema.safeParse({groups:[{name:"G",angle:""}]}).success,"angle is required");
  assert.ok(!groupSuggestionsSchema.safeParse({groups:[],extra:1}).success,"unknown keys are refused");
});

test("malformed suggestions leave drafts readable and can be replaced",async()=>{
  for (const raw of ["{", JSON.stringify({groups:[{name:"G"}]})]) {
    const p = await draft();
    await db.prepare("UPDATE posts SET group_suggestions=? WHERE id=?").bind(raw,p.id).run();
    const listed = (await listPosts(db)).find(post => post.id === p.id);
    assert.equal(listed?.group_suggestions,null);
    assert.equal(listed?.message,MSG);
    const read = await handleGetPost(envWith(),ORIGIN,"Alice",p.id);
    assert.equal(body(read).group_suggestions,null);

    const saved = await handleUpdateDraft(envWith(),ORIGIN,"Alice",{
      id:p.id,group_suggestions:groupSuggestionsSchema.parse(SUGGESTIONS),expected_updated_at:p.updated_at,
    });
    assert.equal(saved.isError,undefined,JSON.stringify(body(saved)));
    assert.deepEqual((await getPost(db,p.id))?.group_suggestions,SUGGESTIONS);
  }
});

test("the review card escapes text and only links validated URLs",()=>{
  const html=renderGroupSuggestions(groupSuggestionsSchema.parse({
    groups:[{name:"<script>x</script>",angle:"\"onmouseover=1"}],subreddits:[{name:"r/DnD",angle:"a"}]}));
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("\"onmouseover"));
  assert.ok(html.includes('href="https://www.reddit.com/r/DnD/"'));
  assert.ok(html.includes("Never published"));
  assert.equal(renderGroupSuggestions(null),"");
});

test("no publishing path reads the suggestions",()=>{
  for(const f of ["publish.ts","facebook.ts","facebook-queue.ts","bluesky.ts","instagram-publish.ts","tiktok-inbox.ts","tiktok-release.ts","tiktok-posting.ts","x-share.ts"])
    assert.ok(!readFileSync(new URL("../src/"+f,import.meta.url),"utf8").includes("group_suggestions"),f);
});
