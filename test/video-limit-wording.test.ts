// PR #94 review (ChatGPT-2, Finding 1): the 300 MB private storage limit must not
// read as a Bluesky delivery limit. Assistants and editors must see both figures.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {BLUESKY_VIDEO_URL_DESCRIPTION} from "../src/mcp.ts";
import {BLUESKY_VIDEO_TRANSPORT_MAX_BYTES,PRIVATE_VIDEO_MAX_BYTES,megabytes} from "../src/video-limits.ts";

test("megabytes formats decimal limits",()=>{
  assert.equal(megabytes(300_000_000),"300 MB");
  assert.equal(megabytes(50_000_000),"50 MB");
  assert.equal(megabytes(20_000_000),"20 MB");
});

test("Bluesky video tool description states the storage and the Bluesky delivery limit",()=>{
  assert.match(BLUESKY_VIDEO_URL_DESCRIPTION,new RegExp(`storage accepts MP4 files up to ${megabytes(PRIVATE_VIDEO_MAX_BYTES)}`));
  assert.match(BLUESKY_VIDEO_URL_DESCRIPTION,new RegExp(`at most ${megabytes(BLUESKY_VIDEO_TRANSPORT_MAX_BYTES)} to Bluesky`));
  assert.match(BLUESKY_VIDEO_URL_DESCRIPTION,/cannot be approved for Bluesky/);
});

test("no tool or editor text presents a storage figure as a platform limit",()=>{
  const mcp=readFileSync(new URL("../src/mcp.ts",import.meta.url),"utf8");
  const editor=readFileSync(new URL("../src/draft-editor.ts",import.meta.url),"utf8");
  assert.doesNotMatch(mcp,/upload:\/\/ MP4 reference \(up to 300 MB\)/);
  assert.doesNotMatch(editor,/allow up to 50 MB for other platforms/);
  assert.doesNotMatch(editor,/other targets allow up to 50 MB/);
});
