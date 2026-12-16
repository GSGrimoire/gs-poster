/**
 * Images come from GitHub or private upload references: the image library (public raw URLs) or a private
 * repo (needs GITHUB_READ_TOKEN). Nothing else is fetched, so the server
 * cannot be pointed at arbitrary URLs.
 */
import type { Env } from "./env.ts";
import { isUploadRef, openUpload, parseUploadRef, readUpload } from "./upload.ts";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
};

export interface GitHubRef {
  owner: string;
  repo: string;
  ref: string;
  path: string;
}

/** raw.githubusercontent.com/{o}/{r}/{ref|refs/heads/ref}/{path} or github.com/{o}/{r}/blob|raw/{ref}/{path} */
export function parseGitHubUrl(input: string): GitHubRef | null {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  let seg: string[];
  try { seg = u.pathname.split("/").filter(Boolean).map(decodeURIComponent); }
  catch { return null; }
  const [owner, repo] = seg;
  if (!owner || !repo || !/^[a-z0-9_-]+$/i.test(owner) || !/^[a-z0-9_.-]+$/i.test(repo) ||
      repo === "." || repo === "..") return null;
  let revisionIndex: number;
  if (u.hostname === "raw.githubusercontent.com") {
    revisionIndex = seg[2] === "refs" && (seg[3] === "heads" || seg[3] === "tags") && seg.length >= 6 ? 4 : 2;
  } else if (u.hostname === "github.com" && (seg[2] === "blob" || seg[2] === "raw")) {
    revisionIndex = 3;
  } else return null;
  const ref = seg[revisionIndex];
  const path = seg.slice(revisionIndex + 1);
  const invalidSegment = (part: string) => !part || part === "." || part === ".." || /[\\\x00-\x1f\x7f]/.test(part);
  if (!ref || invalidSegment(ref) || !path.length || path.some(part => invalidSegment(part) || part.includes("/")))
    return null;
  return { owner, repo, ref, path: path.join("/") };
}

/** An authenticated fallback can only read repositories explicitly configured on the Worker. */
export function allowsPrivateGitHubMedia(env: Env, ref: GitHubRef): boolean {
  const requested = (ref.owner + "/" + ref.repo).toLowerCase();
  return [env.GITHUB_STAGING_REPO, ...(env.GITHUB_READ_REPOS ?? "").split(",")]
    .some(repo => repo?.trim().toLowerCase() === requested);
}

export function imageType(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return Object.hasOwn(ALLOWED_TYPES, ext) ? ALLOWED_TYPES[ext] : null;
}

export function checkImageUrl(url: string): string | null {
  if (isUploadRef(url)) {
    const r = parseUploadRef(url);
    return r && imageType(r.ext)
      ? null
      : "Invalid image upload reference. Use a JPG, PNG or GIF reference from request_upload.";
  }
  const ref = parseGitHubUrl(url);
  if (!ref) return `Not a GitHub file URL: ${url}. Use a raw.githubusercontent.com or github.com/.../blob/... link.`;
  if (!imageType(ref.path)) return `Unsupported image type: ${ref.path}. Use JPG, PNG or GIF.`;
  return null;
}

export interface ImageBytes {
  bytes: ArrayBuffer;
  type: string;
  name: string;
}

async function openGitHubImage(env: Env, url: string) {
  const ref = parseGitHubUrl(url);
  if (!ref) throw new Error(`Not a GitHub file URL: ${url}`);
  const type = imageType(ref.path);
  if (!type) throw new Error(`Unsupported image type: ${ref.path}`);
  const name = ref.path.split("/").pop() || "image";
  const encPath = ref.path.split("/").map(encodeURIComponent).join("/");

  // Public files: fixed GitHub raw host, without a token or redirects.
  let res = await fetch(`https://raw.githubusercontent.com/${ref.owner}/${ref.repo}/${encodeURIComponent(ref.ref)}/${encPath}`, {
    headers: { "User-Agent": "gs-poster" },
    redirect: "manual",
  });
  // Private files: only the fixed GitHub API host receives the read token.
  // A redirect is rejected, never followed with Authorization headers.
  if (!res.ok && env.GITHUB_READ_TOKEN && allowsPrivateGitHubMedia(env, ref)) {
    await res.body?.cancel().catch(() => undefined);
    res = await fetch(
      `https://api.github.com/repos/${ref.owner}/${ref.repo}/contents/${encPath}?ref=${encodeURIComponent(ref.ref)}`,
      {
        headers: {
          Authorization: `Bearer ${env.GITHUB_READ_TOKEN}`,
          Accept: "application/vnd.github.raw+json",
          "User-Agent": "gs-poster",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "manual",
      },
    );
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    const hint = " Private media needs a configured repository and read-only token.";
    throw new Error(`Could not fetch ${ref.owner}/${ref.repo}/${ref.path} (HTTP ${res.status}).${hint}`);
  }
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_IMAGE_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`${name} is ${(len / 1048576).toFixed(1)} MB; the limit is 10 MB.`);
  }
  if (!res.body) throw new Error(`No image body returned for ${name}.`);
  return { body: res.body, type, name };
}

function limitImageBody(source: ReadableStream<Uint8Array>, tooLarge: string): ReadableStream<Uint8Array> {
  // Count decoded bytes even when the source reports a size.
  let size = 0;
  return source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > MAX_IMAGE_BYTES) throw new Error(tooLarge);
      controller.enqueue(chunk);
    },
  }));
}

/** For authenticated previews. Publishing callers still use fetchImage. */
export async function openImageStream(env: Env, url: string): Promise<{ body: ReadableStream<Uint8Array>; type: string }> {
  if (isUploadRef(url)) {
    const ref = parseUploadRef(url);
    const type = ref ? imageType(ref.ext) : null;
    if (!ref || !type) throw new Error("Invalid image upload reference.");
    const object = await openUpload(env, ref);
    if (object.size > MAX_IMAGE_BYTES) {
      await object.body.cancel().catch(() => undefined);
      throw new Error("Uploaded image exceeds 10 MB.");
    }
    return { body: limitImageBody(object.body, "Uploaded image exceeds 10 MB."), type };
  }
  const image = await openGitHubImage(env, url);
  return { body: limitImageBody(image.body, `${image.name} is over 10 MB.`), type: image.type };
}

export async function fetchImage(env: Env, url: string): Promise<ImageBytes> {
  if (isUploadRef(url)) {
    const ref = parseUploadRef(url);
    const type = ref ? imageType(ref.ext) : null;
    if (!ref || !type) throw new Error("Invalid image upload reference.");
    const bytes = await readUpload(env, ref);
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("Uploaded image exceeds 10 MB.");
    return { bytes, type, name: ref.id + "." + ref.ext };
  }
  const { body, type, name } = await openGitHubImage(env, url);
  // A remote server may omit or lie about Content-Length. Bound the stream
  // before allocating, rather than buffering an unlimited remote response.
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`${name} is over 10 MB.`);
      }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const combined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
  return { bytes: combined.buffer, type, name };
}
