// Issue #140: the five-minute cron must persist in repo config so a deploy
// cannot revert the live schedule to every minute, and the Facebook photo
// lead formula must stay inside the 80-photo maximum.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {facebookPhotoMinLeadMs,nextFacebookImageBatch,MAX_IMAGES} from "../src/validate.ts";

const MIN=60_000;

test("wrangler.jsonc persists the five-minute cron",()=>{
  const src=readFileSync(new URL("../wrangler.jsonc",import.meta.url),"utf8")
    .split("\n").filter((l)=>!l.trim().startsWith("//")).join("\n");
  const config=JSON.parse(src);
  assert.deepEqual(config.triggers,{crons:["*/5 * * * *"]});
});

test("prepare-deploy inherits triggers instead of rewriting them",()=>{
  const script=readFileSync(new URL("../scripts/prepare-deploy.mjs",import.meta.url),"utf8");
  assert.doesNotMatch(script,/triggers|crons/,
    "deploy preparation must not override the persisted cron");
});

test("photo lead boundaries and the 80-photo maximum",()=>{
  assert.equal(MAX_IMAGES,80);
  assert.equal(facebookPhotoMinLeadMs(24),30*MIN);
  assert.equal(facebookPhotoMinLeadMs(25),35*MIN);
  assert.equal(facebookPhotoMinLeadMs(80),65*MIN);
  assert.throws(()=>nextFacebookImageBatch(0,81),/Invalid Facebook upload checkpoint or image count/);
});
