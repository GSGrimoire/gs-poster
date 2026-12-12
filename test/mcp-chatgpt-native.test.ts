import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMcpHandler } from "agents/mcp/server";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { buildServer } from "../src/mcp.ts";
import type { Env } from "../src/env.ts";
import { parseUploadRef, readUpload } from "../src/upload.ts";

const origin = "https://poster.test";
const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5WuioAAAAASUVORK5CYII=", "base64"));
const redPng = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"));

test("the native MCP attachment tool advertises fileParams and preserves verified media on a partial batch", async t => {
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, cf: false, script: "export default { fetch() { return new Response('') } }",
    compatibilityDate: "2026-09-01", d1Databases: ["DB"], r2Buckets: ["UPLOADS"],
  }));
  t.after(() => runtime.dispose());
  const env = {
    DB: await runtime.getD1Database("DB"), UPLOADS: await runtime.getR2Bucket("UPLOADS"),
    ALLOWED_GITHUB_LOGINS: "Alice,Bob",
  } as unknown as Env;

  const file = (name: string) => ({
    file_id: `file-${name}`, download_url: `https://files.oaiusercontent.com/test/${name}?signature=private-test`,
  });
  const files = [file("first"), file("second"), file("expired"), file("later")];
  const realFetch = globalThis.fetch;
  const downloads: string[] = [];
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "files.oaiusercontent.com") return realFetch(input, init);
    downloads.push(url.pathname);
    assert.equal(init?.redirect, "manual");
    return Promise.resolve(url.pathname.endsWith("/expired")
      ? new Response("upstream private-test detail", { status: 403 })
      : new Response(url.pathname.endsWith("/second") ? redPng : png, {
        headers: { "Content-Type": "application/octet-stream" },
      }));
  });

  async function rpc(login: string, method: string, params = {}) {
    const handler = createMcpHandler(() => buildServer(env, origin), { authContext: { props: { login } } });
    const response = await handler.fetch(new Request(`${origin}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
    const body = await response.text();
    assert.equal(response.status, 200, body);
    const message = JSON.parse(response.headers.get("Content-Type")?.startsWith("text/event-stream")
      ? body.match(/^data: (.*)$/m)?.[1] ?? "" : body);
    assert.ok(message.result, body);
    return message.result;
  }
  async function callTool(login: string, name: string, args: object) {
    const result = await rpc(login, "tools/call", { name, arguments: args });
    return { isError: result.isError, body: JSON.parse(result.content[0].text) };
  }

  const listing = await rpc("Alice", "tools/list");
  const tool = listing.tools.find((entry: { name: string }) => entry.name === "import_chatgpt_files");
  assert.deepEqual(tool._meta["openai/fileParams"], ["files"]);
  const item = tool.inputSchema.properties.files.items;
  assert.deepEqual([...item.required].sort(), ["download_url", "file_id"]);
  assert.deepEqual(Object.keys(item.properties).sort(), ["download_url", "file_id", "file_name", "mime_type"]);

  const revoked = await callTool("FormerEditor", "import_chatgpt_files", { files });
  assert.equal(revoked.isError, true);
  assert.deepEqual(downloads, []);

  const { body: batch } = await callTool("Alice", "import_chatgpt_files", { files });
  assert.deepEqual(downloads, ["/test/first", "/test/second", "/test/expired"]);
  assert.equal(batch.imported_count, 2);
  assert.equal(batch.all_ready, false);
  assert.equal(batch.stopped_at_index, 3);
  assert.equal(batch.stopped_code, "download_unavailable");
  assert.doesNotMatch(JSON.stringify(batch), /private-test|files\.oaiusercontent\.com|file-expired/);
  const originals = [png, redPng];
  assert.deepEqual(batch.uploads.map((upload: { index: number; sha256: string }) => [upload.index, upload.sha256]),
    originals.map((bytes, i) => [i + 1, createHash("sha256").update(bytes).digest("hex")]));

  const references = batch.uploads.map((upload: { reference: string }) => upload.reference);
  assert.equal(new Set(references).size, 2);
  for (const [i, reference] of references.entries()) {
    const parsed = parseUploadRef(reference);
    assert.ok(parsed);
    assert.deepEqual(new Uint8Array(await readUpload(env, parsed)), originals[i]);
  }
  const ownerStatus = await callTool("Alice", "check_uploads", { references });
  assert.equal(ownerStatus.body.all_ready, true);
  const otherStatus = await callTool("Bob", "check_uploads", { references });
  assert.equal(otherStatus.body.ready_count, 0);
});
