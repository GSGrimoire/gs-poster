/**
 * The human side: GitHub sign-in, the OAuth consent page for connecting
 * Claude, and the approval page where Gus approves, edits, rejects or cancels.
 */
import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { allowedLogins, missingSecrets, type Env } from "./env.ts";
import { audit, attachDraftImage, markXOpened, attachDraftVideo, createPost, deletePost, getPost, saveEditorDraft, listPosts, listCalendarPosts, MONTH_CALENDAR_PAGE_SIZE, pinLocked, recordPinFailure, type BlueskyDraft, type Post, tiktokMedia } from "./db.ts";
import { markTikTokInboxApproved, markTikTokCreatorPublished, reopenTikTokInboxDraft, reconcileOldTikTokInboxDrafts, searchPosts, searchActivity, normalizedSearch, getTikTokHistoryState, type HistoryPost, type Paged, type TikTokHistoryState } from "./history.ts";
import { checkBluesky } from "./bluesky.ts";
import { actionWarning, esc, helpTip, html, page } from "./html.ts";
import { brandAsset } from "./brand.ts";
import { CALENDAR_JS, MONTH_CALENDAR_JS, renderCalendar, renderMonthCalendar, weekStart, weekRange, monthStart, monthRange, calendarReturnAfterMove } from "./calendar.ts";
import { blankNewDraft, presetNewDraft, newDraftPrefill, parseNewDraft, renderNewDraft, soonestDraftTime, type NewDraftFields } from "./new-draft.ts";
import { NEW_DRAFT_JS } from "./new-draft-client.ts";
import { CHAT_UPLOAD_JS } from "./chat-upload.ts";
import { publicPage } from "./public-pages.ts";
import { TIKTOK_CONNECT_JS, tiktokCallback, tiktokSettings, tiktokSettingsAction } from "./tiktok-web.ts";
import { getTikTokCreatorOptions, tiktokConnection, type TikTokCreatorOptions } from "./tiktok.ts";
import { tiktokOptionsPage, TIKTOK_DIRECT_POST_VISIBLE } from "./tiktok-options.ts";
import { serveTikTokMedia } from "./tiktok-media.ts";
import { THREADS_CONNECT_JS, threadsCallback, threadsSettings, threadsSettingsAction } from "./threads-web.ts";
import { threadsAccountCallback, threadsDeletionStatus } from "./threads.ts";
import { cancelThreadsJob, closeAmbiguousThreadsJob, getThreadsJob, queueThreadsOnApproval, retryThreadsJob,
  serveThreadsMedia, threadsFreezeProblem, threadsItems, threadsJobCard, threadsPhotoDigest, threadsPending, threadsReleasePlan } from "./threads-publish.ts";
import { cancelInstagramJob, closeAmbiguousInstagramJob, getInstagramJob, instagramFreezeProblem, instagramJobCard, instagramPending, instagramReleasePlan,
  queueInstagramOnApproval, retryInstagramJob, serveInstagramMedia } from "./instagram-publish.ts";
import { startTikTokContentTransfer,type TikTokPostOptions } from "./tiktok-posting.ts";
import { canRetryTikTokTransfer, getTikTokInboxTransfer, startTikTokInboxTransfer, refreshTikTokInboxTransfer, clearUnconfirmedTikTokTransfer } from "./tiktok-inbox.ts";
import { DRAFT_MEDIA_JS, draftMediaPanel } from "./draft-media.ts";
import { DRAFT_EDITOR_JS, parseEditorForm, postPhotos, renderDraftEditor } from "./draft-editor.ts";
import { renderInstagram } from "./instagram.ts";
import { createUpload, isStoredOwnerUpload, isStoredOwnerVideo } from "./upload.ts";
import { importTikTokLinkedImage, TikTokImportError } from "./tiktok-import.ts";
import { prepareLinkedVideo, VideoPrepareError, type VideoPrepareTarget } from "./video-import.ts";
import { fetchImage, openImageStream } from "./media.ts";
import { imagePreviewUrl, imageVersion, linkedThumbnail } from "./image-preview.ts";
import { fetchVideo } from "./video.ts";
import { assertFacebookVideoSize } from "./facebook.ts";
import {
  getFacebookUploadProgress, resumeFailedFacebookUploads, abandonFacebookUpload,
  markFacebookUploadPosted, BULK_FACEBOOK_THRESHOLD,
} from "./facebook-queue.ts";
import { approveAndPublish, backToDraft, cancelScheduled, refreshScheduled, rejectPost, retryFailedBluesky, retryFailedFacebook, reschedulePost, editPendingCaptions, restoreCancelledPost, isStuckPublishing, reconcileStuckPublishing } from "./publish.ts";
import {
  checkCsrf,
  cookie,
  csrfToken,
  getCookie,
  LOGIN_STATE_COOKIE,
  makeSession,
  randomToken,
  readSession,
  safeEqual,
  SESSION_COOKIE,
  sessionCookie,
  sha256,
  type Session,
} from "./session.ts";
import { isSameOrigin, safeNext } from "./origin.ts";
import { formatLocal, localToUtc, toLocalInput } from "./time.ts";
import { checkMessage, checkWhen, mediaLooksPending } from "./validate.ts";
import { decideReleaseTime, earliestValidTime, minLeadFor, EDITOR_BUFFER_MS } from "./schedule.ts";
import { sendTikTokOnApproval, tiktokReleasePlan } from "./tiktok-release.ts";
import { cancelTikTokJob, closeAmbiguousTikTokJob, getTikTokJob, queueTikTokDirectOnApproval,
  retryTikTokJob, tiktokFreezeProblem, validateTikTokDirectApproval, tiktokJobCard, tiktokJobPending, type TikTokDirectChoices } from "./tiktok-direct.ts";
import { renderXCard, xAvailable, X_SHARE_JS } from "./x-share.ts";
import { renderGroupSuggestions } from "./group-suggestions.ts";

const redirect = (location: string, headers?: Headers): Response => {
  const h = headers ?? new Headers();
  h.set("Location", location);
  h.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers: h });
};

function sameOrigin(req: Request): boolean {
  return isSameOrigin(new URL(req.url).origin, req.headers.get("Origin"), req.headers.get("Sec-Fetch-Site"));
}

async function requireSession(env: Env, req: Request): Promise<Session | Response> {
  const s = await readSession(env, req);
  if (s) return s;
  const u = new URL(req.url);
  return redirect(`/login?next=${encodeURIComponent(u.pathname + u.search)}`);
}

export async function handleWeb(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path === "/health") return Response.json({ok:true});
  const brand = brandAsset(req, path);
  if (brand) return brand;
  // Public legal/app-review URLs are deliberately outside the GitHub login wall.
  if (path === "/about" || path === "/terms" || path === "/privacy") {
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed",{status:405,headers:{"Allow":"GET, HEAD"}});
    const response = publicPage(path.slice(1) as "about" | "terms" | "privacy");
    return req.method === "HEAD" ? new Response(null,{status:response.status,headers:response.headers}) : response;
  }
  if (path === "/upload-client.js" && req.method === "GET")
    return new Response(CHAT_UPLOAD_JS,{headers:{
      "Content-Type":"application/javascript; charset=utf-8","Cache-Control":"no-store",
      "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"
    }});
  if (path === "/tiktok/callback") return tiktokCallback(req,env);
  if (path.startsWith("/tiktok/media/")) return serveTikTokMedia(req,env);
  // Public by design: Meta fetches approved Instagram media through short-lived,
  // hashed links that only work while their job is preparing or sending.
  if (path.startsWith("/instagram/media/")) return serveInstagramMedia(req,env);
  // Threads: same kind of short-lived media links; Meta's signed account
  // callbacks (verified with the app secret); the sign-in callback checks the session itself.
  if (path.startsWith("/threads/media/")) return serveThreadsMedia(req,env);
  if (path.startsWith("/threads/delete/status/")) return threadsDeletionStatus(req,env);
  if (path === "/threads/deauthorize") return threadsAccountCallback(req,env,"deauthorize");
  if (path === "/threads/delete") return threadsAccountCallback(req,env,"delete");
  if (path === "/threads/callback") return threadsCallback(req,env);
  if (path === "/robots.txt") return new Response(
    "User-agent: *\nAllow: /about\nAllow: /terms\nAllow: /privacy\nDisallow: /\n",
    {headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"public, max-age=3600"}});

  if (path === "/login") return login(req, env);
  if (path === "/callback") return callback(req, env);
  if (path === "/logout") {
    const h = new Headers();
    h.append("Set-Cookie", cookie(SESSION_COOKIE, "", 0));
    return redirect("/", h);
  }
  if (path === "/authorize") return authorize(req, env);

  const auth = await requireSession(env, req);
  if (auth instanceof Response) return auth;
  const session = auth;
  if (path === "/tiktok-connect.js" && req.method === "GET")
    return new Response(TIKTOK_CONNECT_JS,{headers:{
      "Content-Type":"application/javascript; charset=utf-8",
      "Cache-Control":"no-store","X-Content-Type-Options":"nosniff"
    }});
  if (path === "/tiktok/settings" && req.method === "GET") return tiktokSettings(env,session,url.searchParams.get("notice")||"");
  if (path === "/threads-connect.js" && req.method === "GET")
    return new Response(THREADS_CONNECT_JS,{headers:{"Content-Type":"application/javascript; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
  if (path === "/threads/settings" && req.method === "GET") return threadsSettings(env,session,url.searchParams.get("notice")||"");
  if (/^\/threads\/(connect|disconnect)$/.test(path) && req.method === "POST")
    return threadsSettingsAction(req,env,session,path.split("/").pop()!);
  if (/^\/tiktok\/(connect|disconnect|verify)$/.test(path) && req.method === "POST")
    return tiktokSettingsAction(req,env,session,path.split("/").pop()!);

  if (path === "/new-draft.js" && req.method === "GET") return new Response(NEW_DRAFT_JS, {headers:{"Content-Type":"application/javascript; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
  if (path === "/draft-editor.js" && req.method === "GET") return new Response(DRAFT_EDITOR_JS, { headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  if (path === "/x-share.js" && req.method === "GET") return new Response(X_SHARE_JS, { headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  if (path === "/draft-media.js" && req.method === "GET") return new Response(DRAFT_MEDIA_JS, { headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  const uploadAction = /^\/post\/(p_[a-z0-9]+)\/(upload-link|attach-image|video-link|attach-video|import-tiktok-image|import-video)$/.exec(path);
  if (uploadAction && req.method === "POST") return draftImageAction(req, env, session, uploadAction[1], uploadAction[2]);
  if (path === "/calendar.js" && req.method === "GET") return new Response(CALENDAR_JS, { headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  if (path === "/calendar-month.js" && req.method === "GET") return new Response(MONTH_CALENDAR_JS, { headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  // Server clock and schedule rules for the editor's "Earliest valid time" button (#61). Read-only.
  if (path === "/earliest-time" && req.method === "GET") {
    const photos = Math.max(0, Math.min(1000, Number(url.searchParams.get("photos")) || 0));
    const at = earliestValidTime(new Date(), { facebook: url.searchParams.get("facebook") === "1", photos }, EDITOR_BUFFER_MS);
    return Response.json({ iso: at.toISOString(), local: toLocalInput(at, env.TIMEZONE), text: formatLocal(at, env.TIMEZONE) },
      { headers: { "Cache-Control": "no-store" } });
  }
  if ((path === "/" || path === "/calendar") && req.method === "GET") return dashboard(env, session, url.searchParams);
  if (path === "/history" && req.method === "GET") return historyPage(env, session, url.searchParams);
  if (path === "/new" && (req.method === "GET" || req.method === "POST")) return newDraftPage(req,env,session);

  const ttOptions=/^\/post\/(p_[a-z0-9]+)\/tiktok-options$/.exec(path);
  if(ttOptions && req.method==="GET") return tiktokOptionsPage(env,session,ttOptions[1]);
  const m = /^\/post\/(p_[a-z0-9]+)(?:\/(save|approve|reject|cancel|redraft|delete-draft|return-to-drafts|retry-bluesky|retry-facebook|resume-facebook|abandon-facebook|reconcile-facebook|reconcile-stuck|reschedule|edit-caption|restore-cancelled|tiktok-upload|tiktok-status|tiktok-send|tiktok-clear|tiktok-redraft|tiktok-direct-cancel|tiktok-direct-retry|tiktok-direct-close|instagram-cancel|instagram-retry|instagram-close|threads-cancel|threads-retry|threads-close|x-opened))?$/.exec(path);
  if (m) {
    const [, id, action] = m;
    if (!action && req.method === "GET") return postPage(env, session, id, {});
    if (action && req.method === "POST") return postAction(req, env, session, id, action);
  }
  const video = /^\/video\/(p_[a-z0-9]+)\/(facebook|bluesky|tiktok|instagram)$/.exec(path);
  if (video && req.method === "GET") return videoProxy(req,env,video[1],video[2]);
  const igVideo = /^\/instagram\/(p_[a-z0-9]+)\/video\.mp4$/.exec(path);
  if (igVideo && req.method === "GET") return instagramVideo(env,igVideo[1]);
  const igPhoto = /^\/instagram\/(p_[a-z0-9]+)\/(\d+)\.jpg$/.exec(path);
  if (igPhoto && req.method === "GET") return instagramPhoto(env, igPhoto[1], Number(igPhoto[2]));
  const media = /^\/media\/(p_[a-z0-9]+)\/(\d+)$/.exec(path);
  if (media && req.method === "GET") return mediaProxy(env, media[1], Number(media[2]), url.searchParams.get("thumb") === "1", url.searchParams.get("platform"), url.searchParams.get("v"));

  return html(page("Not found", `<p class="empty">Nothing here.</p>`, { login: session.login }), { status: 404 });
}

// ---------------------------------------------------------------- sign-in

async function login(req: Request, env: Env): Promise<Response> {
  const missing = ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "COOKIE_SECRET"].filter((k) => !env[k as keyof Env]);
  if (missing.length) {
    return html(page("Setup needed", `<div class="notice err">Sign-in is not set up yet. Missing secrets: ${missing.map(esc).join(", ")}.</div>`), { status: 503 });
  }
  const url = new URL(req.url);
  const state = randomToken();
  await env.OAUTH_KV.put(`gsp-login:${await sha256(state)}`, JSON.stringify({ next: safeNext(url.searchParams.get("next")) }), { expirationTtl: 600 });
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.searchParams.set("client_id", env.GITHUB_CLIENT_ID!);
  gh.searchParams.set("redirect_uri", `${url.origin}/callback`);
  gh.searchParams.set("state", state);
  gh.searchParams.set("allow_signup", "false");
  const h = new Headers();
  h.append("Set-Cookie", cookie(LOGIN_STATE_COOKIE, state, 600));
  return redirect(gh.toString(), h);
}

async function callback(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const bound = getCookie(req, LOGIN_STATE_COOKIE) || "";
  const fail = (msg: string, status = 400) => html(page("Sign-in failed", `<div class="notice err">${esc(msg)}</div><p><a href="/login">Try again</a></p>`), { status });

  if (url.searchParams.get("error")) return fail("GitHub sign-in was cancelled.");
  if (!state || !bound || !safeEqual(state, bound)) return fail("This sign-in link expired or was opened in another browser.");
  const key = `gsp-login:${await sha256(state)}`;
  const saved = await env.OAUTH_KV.get<{ next: string }>(key, "json");
  await env.OAUTH_KV.delete(key);
  if (!saved || !code) return fail("This sign-in link expired. Start again.");

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "gs-poster" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: `${url.origin}/callback`,
    }),
  });
  const tok = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
  if (!tok.access_token) return fail("GitHub did not accept the sign-in. Check the OAuth app's callback URL.");
  const userRes = await fetch("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${tok.access_token}`, "User-Agent": "gs-poster", Accept: "application/vnd.github+json" },
  });
  const user = (await userRes.json().catch(() => ({}))) as { login?: string };
  // We only needed the identity. Drop GitHub's token now.
  await fetch(`https://api.github.com/applications/${env.GITHUB_CLIENT_ID}/token`, {
    method: "DELETE",
    headers: {
      Authorization: `Basic ${btoa(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`)}`,
      "User-Agent": "gs-poster",
      Accept: "application/vnd.github+json",
    },
    body: JSON.stringify({ access_token: tok.access_token }),
  }).catch(() => undefined);

  if (!user.login) return fail("Could not read your GitHub account.");
  if (!allowedLogins(env).includes(user.login.toLowerCase())) {
    return fail(`The GitHub account "${user.login}" is not allowed to use this server.`, 403);
  }
  const h = new Headers();
  h.append("Set-Cookie", sessionCookie(await makeSession(env, user.login)));
  h.append("Set-Cookie", cookie(LOGIN_STATE_COOKIE, "", 0));
  // Checked again here: a login started before this check existed may still be in KV.
  return redirect(safeNext(saved.next), h);
}

// ---------------------------------------------------------------- connecting Claude (OAuth consent)

async function authorize(req: Request, env: Env): Promise<Response> {
  const session = await readSession(env, req);
  if (!session) {
    const u = new URL(req.url);
    if (req.method !== "GET") return html(page("Signed out", `<div class="notice err">Your session ended. Start connecting again.</div>`), { status: 401 });
    return redirect(`/login?next=${encodeURIComponent(u.pathname + u.search)}`);
  }
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (req.method === "GET") {
      const areq = await oauth.parseAuthRequest(req);
      const details = await oauth.describeConsent(areq);
      const consent = await oauth.beginConsent(areq);
      const formCsrf = await csrfToken(env, session);
      const origin = details.clientDomain
        ? `Published by <strong>${esc(details.clientDomain)}</strong>.`
        : "This app registered itself, so its name is not verified.";
      const loop = details.redirectIsLoopback
        ? `<div class="notice err">This sends access to an app on your own computer. Continue only if you just started connecting from it.</div>`
        : "";
      const body = `
        <h2>Connect an app</h2>
        <div class="card">
          <p><strong>${esc(details.clientName)}</strong> wants to use GS Poster as ${esc(session.login)}.</p>
          <p class="hint">${origin} Access goes to <strong>${esc(details.redirectHost)}</strong>.</p>
          <p class="hint">It will be able to draft, edit and list posts, and read your Page's recent posts. It cannot publish: only you can, from this site, with your PIN.</p>
          ${loop}
          <form method="post">
            <input type="hidden" name="handle" value="${esc(consent.handle)}">
            <input type="hidden" name="csrf" value="${esc(formCsrf)}">
            ${details.scope.map((s) => `<input type="hidden" name="scope" value="${esc(s)}">`).join("")}
            <div class="row"><button class="primary" name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></div>
          </form>
        </div>`;
      const headers = new Headers(consent.headers);
      headers.set("Content-Type", "text/html; charset=utf-8");
      headers.set("Cache-Control", "no-store");
      return new Response(page("Connect an app", body, { login: session.login }), { headers });
    }

    if (req.method === "POST") {
      // The OAuth provider independently requires a single-use, browser-bound
      // consent handle. These editor-session checks add defense in depth to
      // both Approve and Deny without weakening provider validation.
      if (!sameOrigin(req))
        return new Response("Cross-site consent requests are not allowed.", { status: 403 });
      const form = await req.formData();
      if (!await checkCsrf(env, session, String(form.get("csrf") || "")))
        return new Response("This consent form expired. Reload and review the requested access.", { status: 403 });
      const handle = String(form.get("handle") || "");
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(req, handle);
        return redirect(denied.redirectTo, new Headers(denied.headers));
      }
      const approved = await oauth.approveConsent(req, handle, { scope: form.getAll("scope").map(String) });
      // Reuse the same consent descriptor rather than trusting the client name as an authenticated identity.
      const connectingClient = await oauth.describeConsent(approved.request);
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: encodeURIComponent(session.login.toLowerCase()),
        metadata: { login: session.login, connectedAt: new Date().toISOString(),
          clientName: connectingClient.clientName, clientDomain: connectingClient.clientDomain ?? null },
        scope: approved.request.scope,
        props: { login: session.login, clientName: connectingClient.clientName,
          clientDomain: connectingClient.clientDomain ?? null },
      });
      await audit(env.DB, session.login, "connected-app", null, approved.request.clientId);
      return redirect(redirectTo, new Headers(approved.headers));
    }
  } catch (error) {
    if (error instanceof AuthorizationError && (error as any).redirectTo) return redirect((error as any).redirectTo);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const msg = error instanceof AuthorizationError ? error.description : "This app could not be verified.";
      return html(page("Could not connect", `<div class="notice err">${esc(msg)}</div>`, { login: session.login }), { status: 400 });
    }
    throw error;
  }
  return new Response("Method not allowed", { status: 405 });
}

// ---------------------------------------------------------------- approval site

function statusChip(p: Post, tiktokState: TikTokHistoryState): string {
  const label = tiktokState === "inbox" ? "TikTok Inbox" : p.status;
  return `<span class="chip s-${esc(p.status)}">${esc(label)}</span>`;
}

function whenText(env: Env, p: Post, tiktokState: TikTokHistoryState = null): string {
  if (tiktokState === "inbox") return "TikTok transfer, finish in app";
  if (tiktokState === "published") return "Published by creator on TikTok";
  if (p.scheduled_at) return formatLocal(new Date(p.scheduled_at), env.TIMEZONE);
  if (p.status === "published" && p.approved_at) return `posted ${formatLocal(new Date(p.approved_at), env.TIMEZONE)}`;
  return "posts on approval";
}

function shortTime(env: Env, iso: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: env.TIMEZONE, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}

function photoGrid(photos: string[]): string {
  return photos.length ? `<div class="thumbs">${photos.join("")}</div>` : "";
}

function postCard(env: Env, p: HistoryPost, csrf?: string): string {
  const tiktokOnly = p.tiktokHistoryState !== null;
  const gallery = tiktokOnly ? tiktokMedia(p).images : p.images;
  const platform = tiktokOnly ? "tiktok" : "facebook";
  const thumbs = gallery.length
    ? `<div class="thumbs">${gallery.slice(0,6).map((source, i) => `<img src="${esc(imagePreviewUrl(p.id, i, source, platform, true))}" alt="" loading="lazy">`).join("")}</div>`
    : "";
  const live = p.permalink ? ` | <a href="${esc(p.permalink)}" rel="noreferrer">view on Facebook</a>` : "";
  const bsky = p.bluesky?.permalink ? ` | <a href="${esc(p.bluesky.permalink)}" rel="noreferrer">view on Bluesky</a>` : "";
  return `<div class="card"><a class="stretch" href="/post/${p.id}">
    <div class="meta">${statusChip(p, p.tiktokHistoryState)}${p.label ? `<strong>${esc(p.label)}</strong>` : ""}${p.release ? `<span>${esc(p.release)}</span>` : ""}<span>${esc(whenText(env, p, p.tiktokHistoryState))}</span>${p.tiktok_enabled?'<span class="chip">TikTok</span>':""}</div>
    <p class="caption clip">${esc(tiktokOnly ? (p.tiktok_caption ?? p.message) : p.facebook_enabled ? p.message : (p.bluesky?.caption ?? p.message))}</p>${thumbs}</a>
    ${live || bsky ? `<div class="meta" style="margin-top:8px">${(live + bsky).slice(3)}</div>` : ""}
    ${p.status === "rejected" && !p.approved_at && csrf ? `<form method="post" action="/post/${p.id}/return-to-drafts" class="row">
      <input type="hidden" name="csrf" value="${esc(csrf)}">
      <input type="hidden" name="expected_updated_at" value="${esc(p.updated_at)}">
      <button type="submit">Return to drafts</button></form>` : ""}</div>`;
}


/** Keep page numbers bounded; query parameters never enter database SQL. */
function viewPage(params: URLSearchParams, key: string): number {
  const raw = params.get(key) ?? "1";
  return /^\d{1,6}$/.test(raw) ? Math.min(100_000, Math.max(1,Number(raw))) : 1;
}
function pager<T>(data: Paged<T>, params: URLSearchParams, key: string, path: string, anchor: string): string {
  if (data.total <= 20) return "";
  const link = (n: number, label: string, enabled: boolean) => {
    if (!enabled) return '<span class="page-disabled">' + esc(label) + '</span>';
    const p = new URLSearchParams(params);
    p.set(key,String(n));
    return '<a class="page-link" href="' + esc(path + "?" + p.toString() + "#" + anchor) + '">' + esc(label) + '</a>';
  };
  const range = Array.from(new Set([1, data.pages, data.page-1, data.page, data.page+1]))
    .filter((n) => n >= 1 && n <= data.pages).sort((a,b) => a-b);
  return '<nav class="pager" aria-label="' + esc(anchor + " pages") + '">' +
    '<span>Showing ' + ((data.page-1)*20+1) + ' to ' + Math.min(data.page*20,data.total) +
    ' of ' + data.total + '</span>' +
    link(data.page-1,"Previous",data.page>1) +
    range.map((n,i) => (i>0 && n-range[i-1]>1 ? '<span aria-hidden="true">…</span>' : '') +
      (n === data.page ? '<strong aria-current="page">' + n + '</strong>' :
        link(n,String(n),true))).join("") +
    link(data.page+1,"Next",data.page<data.pages) + '</nav>';
}
function postSection(
  env: Env, id: string, title: string, data: Paged<HistoryPost>, params: URLSearchParams,
  path: string, key: string, empty: string, csrf?: string,
): string {
  return '<details class="history-section" id="' + esc(id) + '" open>' +
    '<summary><span>' + esc(title) + '</span><span class="history-count">' +
    data.total + '</span></summary>' +
    '<div class="history-section-body">' +
    (data.items.length ? data.items.map((p) => postCard(env,p,csrf)).join("") :
      '<p class="empty">' + esc(empty) + '</p>') +
    pager(data,params,key,path,id) + '</div></details>';
}

async function dashboard(env: Env, session: Session, params: URLSearchParams): Promise<Response> {
  const now = new Date();
  const currentDate = toLocalInput(now, env.TIMEZONE).slice(0, 10);
  const view = params.get("view")==="month" ? "month" : "week";
  // Month is observational: opening it must never reconcile old transfers or
  // refresh scheduled publishing state. The legacy Week dashboard keeps its
  // prior behavior until reconciliation is moved to a controlled job.
  if (view!=="month") {
    await refreshScheduled(env).catch(() => undefined);
    await reconcileOldTikTokInboxDrafts(env.DB);
  }
  let start = weekStart(currentDate);
  let month = currentDate.slice(0,7);
  try { if (params.get("week")) start = weekStart(params.get("week")!); }
  catch { /* invalid week: show the current week */ }
  try { if (params.get("month")) month = monthStart(params.get("month")!).slice(0,7); }
  catch { /* invalid month: show current month */ }
  const pageRaw=params.get("month_page")||"1";
  const monthPage=/^[1-9]\d{0,2}$/.test(pageRaw) ? Number(pageRaw) : 1;
  const range = view==="month" ? monthRange(month,env.TIMEZONE) : weekRange(start,env.TIMEZONE);
  const calendarPosts = await listCalendarPosts(env.DB,range.from,range.to,view==="month",
    view==="month"?(monthPage-1)*MONTH_CALENDAR_PAGE_SIZE:0);
  const csrf = await csrfToken(env,session);
  const calendar = view==="month" ? renderMonthCalendar(env,calendarPosts.slice(0,MONTH_CALENDAR_PAGE_SIZE),month,now,
    {page:monthPage,hasNext:calendarPosts.length>MONTH_CALENDAR_PAGE_SIZE},csrf)
    : renderCalendar(env,calendarPosts,csrf,start,now);
  const draftSearch = normalizedSearch(params.get("q") ?? "");
  const drafts = await searchPosts(env.DB,"drafts",draftSearch,viewPage(params,"drafts_page"));
  const missing = missingSecrets(env);
  const body =
    (missing.length ? '<div class="notice err">Not fully set up. Missing secrets: ' +
      missing.map(esc).join(", ") + '.</div>' : '') +
    '<div class="row" style="justify-content:space-between;align-items:center">' +
    '<h2 style="margin:0">'+(view==="month"?"Monthly":"Weekly")+' planner</h2><div class="inline-actions">' +
    '<a class="btn" href="/history">View History</a>' +
    '<a class="btn" href="/threads/settings">Threads connection</a>' +
    '<a class="btn" href="/new?preset=tiktok-carousel">New TikTok carousel</a>' +
    '<a class="btn" href="/new?preset=free-song-sunday">Free Song Sunday video</a>' +
    '<a class="btn" href="/new">New draft</a></div></div>' +
    calendar +
    '<form class="history-search" method="get" action="/" role="search">' +
    '<label for="drafts-q">Search drafts</label>' +
    '<input type="search" id="drafts-q" name="q" maxlength="120" placeholder="Search titles, captions or releases" value="' +
    esc(draftSearch) + '"><button class="primary" type="submit">Search</button>' +
    (draftSearch ? '<a class="btn" href="/">Clear</a>' : '') + '</form>' +
    postSection(env,"drafts","Drafts",drafts,params,"/","drafts_page",
      "No drafts match this search.",csrf) ;
  return html(page("GS Poster",body,{login:session.login,wide:true}));
}

async function historyPage(env: Env, session: Session, params: URLSearchParams): Promise<Response> {
  await reconcileOldTikTokInboxDrafts(env.DB);
  const search = normalizedSearch(params.get("q") ?? "");
  const [scheduled,published,other,activity] = await Promise.all([
    searchPosts(env.DB,"scheduled",search,viewPage(params,"scheduled_page")),
    searchPosts(env.DB,"published",search,viewPage(params,"published_page")),
    searchPosts(env.DB,"other",search,viewPage(params,"other_page")),
    searchActivity(env.DB,search,viewPage(params,"activity_page")),
  ]);
  const activityMarkup = '<details class="history-section" id="activity" open>' +
    '<summary><span>Activity</span><span class="history-count">' + activity.total + '</span></summary>' +
    '<div class="history-section-body">' +
    (activity.items.length ? '<table class="log"><caption class="sr-only">Activity history</caption><tbody>' +
      activity.items.map((a) => '<tr><td class="ts">' + esc(shortTime(env,a.ts)) +
        '</td><td>' + esc(a.actor) + '</td><td>' + esc(a.action) +
        (a.post_id ? ' <a href="/post/' + esc(a.post_id) + '">' + esc(a.post_id) + '</a>' : '') +
        (a.detail ? '<span class="activity-detail">' + esc(a.detail) + '</span>' : '') +
        '</td></tr>').join("") + '</tbody></table>' :
      '<p class="empty">No matching activity.</p>') +
    pager(activity,params,"activity_page","/history","activity") + '</div></details>';
  const body =
    '<div class="help-heading"><h2>History</h2>' +
    helpTip("History records", "TikTok inbox transfers are finished and published in the TikTok app.") + '</div>' +
    '<form class="history-search" method="get" action="/history" role="search">' +
    '<label for="history-q">Search history</label>' +
    '<input type="search" id="history-q" name="q" maxlength="120" placeholder="Search posts, captions, labels or activity" value="' +
    esc(search) + '"><button class="primary" type="submit">Search</button>' +
    (search ? '<a class="btn" href="/history">Clear</a>' : '') + '</form>' +
    postSection(env,"scheduled","Scheduled / In Inbox",scheduled,params,"/history","scheduled_page",
      "No scheduled or inbox posts match this search.") +
    postSection(env,"published","Published",published,params,"/history","published_page",
      "No published posts match this search.") +
    postSection(env,"other","Failed / Cancelled",other,params,"/history","other_page",
      "No failed or cancelled posts match this search.") +
    activityMarkup;
  return html(page("History",body,{login:session.login,wide:true}));
}

/** Only creates a draft. No PIN, Graph or publishing calls are permitted here. */
async function newDraftPage(req: Request,env:Env,session:Session):Promise<Response> {
  const csrf=await csrfToken(env,session);
  const show=(fields:NewDraftFields,error?:string,status=200)=>
    html(page("New draft",renderNewDraft(fields,csrf,env.TIMEZONE,error),{login:session.login}),{status});
  if(req.method==="GET"){
    const params=new URL(req.url).searchParams;
    const when=newDraftPrefill(params.get("when"),env.TIMEZONE);
    return show(presetNewDraft(params.get("preset"),when));
  }
  if(!sameOrigin(req))return new Response("Cross-site request refused",{status:403});
  if(Number(req.headers.get("content-length")||0)>160_000)
    return show(blankNewDraft(),"Draft form exceeds its size limit.",413);
  let form:FormData;
  try{form=await req.formData();}
  catch{return show(blankNewDraft(),"Invalid draft form.",400);}
  if(!(await checkCsrf(env,session,String(form.get("csrf")||""))))
    return show(blankNewDraft(),"Session expired. Refresh and try again.",403);
  const str=(name:string)=>String(form.get(name)||"");
  const fields:NewDraftFields={
    label:str("label"),release:str("release"),message:str("message"),
    tiktokCaption:str("tiktok_caption"),bsCaption:str("bs_caption"),facebook:form.get("facebook")==="1",
    instagram:form.get("instagram")==="1",instagramCaption:str("ig_caption"),
    bluesky:form.get("bluesky")==="1",tiktok:form.get("tiktok")==="1",when:form.get("asap")==="1" ? soonestDraftTime(env.TIMEZONE) : str("when"),
    contentKind:str("content_kind") as NewDraftFields["contentKind"],
  };
  try{
    const input=parseNewDraft(fields,env.TIMEZONE,session.login);
    const created=await createPost(env.DB,input);
    await audit(env.DB,session.login,"web-drafted",created.id,created.scheduled_at || undefined).catch(()=>undefined);
    if ((req.headers.get("accept") || "").includes("application/json")) {
      return Response.json({id:created.id,updated_at:created.updated_at,status:"draft"}, {headers:{"Cache-Control":"no-store"}});
    }
    return redirect("/post/"+encodeURIComponent(created.id));
  }catch(error){
    const message=error instanceof Error?error.message:"Could not save draft.";
    if ((req.headers.get("accept") || "").includes("application/json")) {
      return Response.json({error:message},{status:400,headers:{"Cache-Control":"no-store"}});
    }
    return show(fields,message,400);
  }
}

interface PageState {
  error?: string;
  notice?: string;
  message?: string;
  when?: string;
}

async function postPage(env: Env, session: Session, id: string, state: PageState, status = 200): Promise<Response> {
  await reconcileOldTikTokInboxDrafts(env.DB);
  const p = await getPost(env.DB, id);
  if (!p) return html(page("Not found", `<p class="empty">That post does not exist (it may have been deleted).</p><p><a href="/">Back</a></p>`, { login: session.login }), { status: 404 });
  const csrf = await csrfToken(env, session);
  const tiktokConn = await tiktokConnection(env.DB);
  const tiktokTransfer = await getTikTokInboxTransfer(env.DB,p.id);
  const tiktokState = await getTikTokHistoryState(env.DB, p.id);
  const ttMedia=tiktokMedia(p);
  // A draft may keep an old cancelled job row until it is approved again; hide it.
  const fbQueue = p.images.length > BULK_FACEBOOK_THRESHOLD && p.approved_at && p.status !== "draft"
    ? await getFacebookUploadProgress(env.DB, p.id, p.images.length) : null;
  const message = state.message ?? p.message;
  const checks = p.facebook_enabled ? checkMessage(message, {hasImages:p.images.length>0||!!p.video}) : {errors:[],warnings:[]};
  const bsChecks = p.bluesky ? checkMessage(p.bluesky.caption, { hasImages: p.bluesky.images.length > 0 || !!p.bluesky.video }) : null;
  const checkList = [
    ...checks.errors.map((e) => `<li class="e">${esc(e)}</li>`),
    ...checks.warnings.map((w) => `<li class="w">${esc(w)}</li>`),
    ...(p.facebook_enabled && !p.images.length && !p.video && mediaLooksPending(p.label, p.release)
      ? ['<li class="e">The name says media is pending, but Facebook has no images or video yet.</li>'] : []),
    ...(p.tiktok_enabled && (p.tiktok_caption??p.message).length>(ttMedia.video?2200:4000)
      ? ['<li class="e">TikTok caption is too long for this format.</li>'] : []),
    ...(bsChecks?.errors ?? []).map((e) => `<li class="e">Bluesky: ${esc(e)}</li>`),
    ...(bsChecks?.warnings ?? []).map((w) => `<li class="w">Bluesky: ${esc(w)}</li>`),
  ].join("");
  const videoPreview = (target:"facebook"|"bluesky"|"tiktok"|"instagram") =>
    '<video controls playsinline preload="metadata" style="max-width:100%;max-height:440px;border-radius:8px" src="/video/' +
    esc(p.id) + '/' + target + '"></video>';
  const whenValue = state.when ?? (p.scheduled_at ? toLocalInput(new Date(p.scheduled_at), env.TIMEZONE) : "");
  const hidden = `<input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="expected_updated_at" value="${esc(p.updated_at)}">`;
  const bs = p.bluesky;
  const bsMedia = bs?.images ?? p.images.slice(0, 4).map((url) => ({ url, alt: "" }));
  const bsMediaFields = Array.from({ length: 4 }, (_, i) => {
    const item = bsMedia[i];
    return `<div><label for="bs_image_${i}">Bluesky image ${i + 1} (GitHub URL or private upload, optional)</label>
      <input type="text" id="bs_image_${i}" name="bs_image_${i}" value="${esc(item?.url ?? "")}">
      <label for="bs_alt_${i}">Alternative text from image library description</label>
      <input type="text" id="bs_alt_${i}" name="bs_alt_${i}" value="${esc(item?.alt ?? "")}"></div>`;
  }).join("");
  const patreon = bs?.patreon;
  const xCard = renderXCard(p, csrf, env.TIMEZONE);


  const ttJob = await getTikTokJob(env.DB, p.id);
  const igJob = await getInstagramJob(env.DB, p.id);
  const thJob = await getThreadsJob(env.DB, p.id);
  const localTime = (iso: string) => formatLocal(new Date(iso), env.TIMEZONE);
  let actions = instagramJobCard(igJob, p.id, csrf, localTime) + threadsJobCard(thJob, p.id, csrf, localTime) + tiktokJobCard(ttJob, p.id, csrf, localTime);
  const postVideo=ttMedia.video;
  if ((postVideo||ttMedia.images.length) && p.tiktok_enabled && !tiktokConn) {
    actions += actionWarning("Connect TikTok to send this draft", "/tiktok/settings", "e");
  }
  if ((postVideo||ttMedia.images.length) && p.tiktok_enabled && tiktokConn) {
    const ttRetry=!!tiktokTransfer&&canRetryTikTokTransfer(tiktokTransfer);
    // Unapproved drafts send TikTok from the editor's release form (#61); the
    // separate options step stays for scheduled and published posts.
    const inEditor=["draft","rejected"].includes(p.status)&&!p.approved_at;
    if((!tiktokTransfer||ttRetry) && !inEditor && ["draft","scheduled","published"].includes(p.status)) actions += `<div class="step-card">
      <div class="eyebrow">TikTok | ${ttRetry?"Fix the cause, then send again":"Ready for review"}</div>
      <h3 style="margin:8px 0">${TIKTOK_DIRECT_POST_VISIBLE?"Choose your TikTok publishing path":"Send to your TikTok inbox"}</h3>
      <p class="hint">Review the ${ttMedia.video?"video":"carousel"} before sending it to your TikTok inbox or Direct Posting it privately now. Sending needs your approval PIN. This separate step does not wait for the calendar time; scheduled Direct Post is approved from the draft editor.</p>
      <p><a class="btn" href="/post/${p.id}/tiktok-options">${TIKTOK_DIRECT_POST_VISIBLE?"Review TikTok posting options":"Review and send to TikTok inbox"}</a></p>
    </div>`;
    if (tiktokTransfer) {
      actions += `<div class="card"><h2>${tiktokTransfer.post_mode==="DIRECT_POST"?"TikTok Direct Post transfer":"TikTok inbox transfer"}</h2>
        <p>Status: <strong>${esc(tiktokTransfer.status.replaceAll("_"," "))}</strong></p>
        ${tiktokTransfer.error ? `<p class="notice err">${esc(tiktokTransfer.error)}</p>` : ""}
        <p class="hint">${tiktokTransfer.status==="rejected"?"TikTok refused this attempt and returned no publish ID. Fix the cause above, then use the TikTok posting options again.":
          tiktokTransfer.status==="cleared"?"You cleared this attempt after checking TikTok. GS Poster has no confirmation from TikTok. You can send it again; if a copy shows up on TikTok later, delete the duplicate there.":
          tiktokTransfer.status==="needs_review"?"The outcome is uncertain. Check TikTok before doing anything else.":
          tiktokTransfer.status==="failed"?"TikTok reported this attempt failed. Review the error before trying again.":
          tiktokTransfer.post_mode==="DIRECT_POST"?"TikTok is processing a private Direct Post. After it lands, change it to Everyone in TikTok.":"Open TikTok to finish editing and publishing if this was an inbox transfer."}</p>
        ${tiktokTransfer.status==="needs_review"&&!tiktokTransfer.publish_id?`<form method="post" action="/post/${p.id}/tiktok-clear">
          ${hidden}<p class="hint">TikTok never returned a publish ID for this attempt. Check your TikTok inbox, drafts and profile first.</p>
          <label><input type="checkbox" name="confirmed_not_on_tiktok" value="1" required> I checked TikTok and this ${tiktokTransfer.media_type==="VIDEO"?"video":"carousel"} is not there.</label>
          <label for="tiktok-clear-pin">Approval PIN</label>
          <input id="tiktok-clear-pin" name="pin" type="password" required>
          <button type="submit">Clear this attempt (sends nothing)</button></form>`:""}
        ${tiktokTransfer.publish_id?`<form method="post" action="/post/${p.id}/tiktok-status">
          ${hidden}<label for="tiktok-status-pin">Approval PIN</label>
          <input id="tiktok-status-pin" name="pin" type="password" required>
          <button type="submit">Refresh TikTok transfer status</button></form>`:""}
      </div>`;
    }
  }
  if (tiktokState === "inbox" && tiktokTransfer && (
    tiktokTransfer.status === "rejected" || tiktokTransfer.status === "cleared" ||
    (tiktokTransfer.status === "failed" && tiktokTransfer.remote_status === "FAILED")
  )) {
    actions += `<form method="post" action="/post/${p.id}/tiktok-redraft" class="card">
      ${hidden}<label for="tiktok-redraft-pin">Approval PIN</label>
      <input id="tiktok-redraft-pin" name="pin" type="password" required>
      <button type="submit">Move TikTok post back to drafts</button></form>`;
  }
  if ((p.status === "draft" || p.status === "rejected") && !p.approved_at) {
    // A TikTok transfer that may have reached TikTok keeps its post: the
    // transfer record is the only local evidence. Only a definitively
    // nothing-sent attempt (rejected/cleared, no publish ID) allows delete.
    const ttBlocking = (!!tiktokTransfer &&
      !((tiktokTransfer.status === "rejected" || tiktokTransfer.status === "cleared") && !tiktokTransfer.publish_id)) ||
      (!!ttJob && ttJob.status !== "cancelled");
    if (ttBlocking) {
      actions += `<div class="card"><p>This ${p.status === "rejected" ? "rejected post" : "draft"} cannot be deleted yet: ${ttJob && ttJob.status !== "cancelled" ? `a TikTok Direct Post job is <strong>${esc(ttJob.status)}</strong>. Cancel or close it with your PIN in the TikTok card first` : `a TikTok transfer for it is recorded as <strong>${esc(tiktokTransfer!.status.replaceAll("_", " "))}</strong>, so the media may already be on TikTok. Resolve it in the TikTok card above first`}; deleting now would erase the only record of that approval or send.</p></div>`;
    } else {
      actions += `<form method="post" action="/post/${p.id}/delete-draft" class="card">${hidden}
      <p>Deleting removes this ${p.status === "rejected" ? "rejected post" : "draft"} from GS Poster. Nothing is sent anywhere. It cannot be undone.</p>
      <label><input type="checkbox" name="confirmed_delete" value="1" required> I want to delete this ${p.status === "rejected" ? "rejected post" : "draft"}.</label>
      <div class="row"><button class="danger">Delete ${p.status === "rejected" ? "rejected post" : "draft"}</button></div></form>`;
    }
  }

  // Unapproved drafts get the one-page editor; the TikTok card goes in its rail.
  if (["draft", "rejected"].includes(p.status) && !p.approved_at) {
    const timeCheck = decideReleaseTime(p.scheduled_at ? new Date(p.scheduled_at) : null, new Date(),
      { facebook: p.facebook_enabled, photos: p.images.length }, false);
    const timeProblem = timeCheck.ok ? null : timeCheck.error + (timeCheck.suggestion
      ? ` Earliest valid now: ${formatLocal(timeCheck.suggestion, env.TIMEZONE)}, or tick the automatic move when you approve.` : "");
    const releaseProblems = [
      ...(p.facebook_enabled && !p.message.trim() && !p.images.length && !p.video
        ? [{ platform: "facebook" as const, message: "Facebook needs a caption or a photo." }] : []),
      ...(bs ? checkBluesky(bs).map((x) => ({ platform: "bluesky" as const, message: "Bluesky: " + x })) : []),
      ...(timeProblem ? [{ message: timeProblem }] : []),
    ];
    let tiktokCreator: TikTokCreatorOptions | null = null;
    let tiktokCreatorError = "";
    if (p.tiktok_enabled && p.tiktok_mode === "direct" && tiktokConn?.scopes.split(",").includes("video.publish")) {
      try { tiktokCreator = await getTikTokCreatorOptions(env); }
      catch (e) { tiktokCreatorError = e instanceof Error ? e.message : "TikTok creator information unavailable."; }
    }
    const editor = renderDraftEditor({
      post: p, csrf, tz: env.TIMEZONE, whenText: whenText(env, p, tiktokState), error: state.error, notice: state.notice,
      checksHtml: checkList, releaseProblems, mediaPanel: draftMediaPanel(p, csrf), tiktokCard: actions, xCard,
      tiktokPlan: tiktokReleasePlan(p, tiktokConn, tiktokTransfer, ttJob),
      tiktokCreator, tiktokCreatorError,
      instagramPlan: instagramReleasePlan(env, p, igJob),
      threadsPlan: await threadsReleasePlan(env, p, thJob),
      mediaLooksPending: p.facebook_enabled && !p.images.length && !p.video && mediaLooksPending(p.label, p.release),
      createdLine: `Drafted by ${p.created_by ?? "?"} | ${formatLocal(new Date(p.created_at), env.TIMEZONE)} | ${p.id}`,
    });
    return html(page(p.label || "Draft", editor, { login: session.login, wide: true }), { status });
  }
  if (p.status === "draft" && (p.facebook_enabled || p.bluesky)) {
    actions += `
      <form method="post" action="/post/${p.id}/approve" class="card">
        ${hidden}
        <p class="hint">Approve Facebook and Bluesky independently. TikTok always requires a separate transfer and PIN.</p>
        <div class="platform-preview-grid">
        ${p.facebook_enabled?`<section class="platform-preview"><h3>Facebook approval</h3>
        <label><input type="checkbox" name="target_facebook" value="1" checked> Publish to Facebook</label>
        <label for="message">Facebook caption</label>
        <textarea id="message" name="message">${esc(message)}</textarea>
        <p class="hint">${p.video?"Video (Facebook limit: 20 MB; private storage and other targets: up to 50 MB)":p.images.length+" images"}</p></section>`:
        `<input type="hidden" name="message" value="${esc(message)}">`}
        ${bs?`<section class="platform-preview"><h3>Bluesky approval</h3>
        <label><input type="checkbox" name="target_bluesky" value="1" checked> Publish to Bluesky</label>
        <label for="bs_caption">Bluesky caption (300 characters)</label>
        <textarea id="bs_caption" name="bs_caption">${esc(bs.caption)}</textarea>
        <p class="hint">Alt text is required for every selected Bluesky image. The optional Patreon card appears as a reply.</p>
        ${bsMediaFields}
        <label for="bs_video_url">Bluesky video (MP4 GitHub URL or private upload)</label>
        <input id="bs_video_url" type="text" name="bs_video_url" value="${esc(bs.video?.url??"")}">
        <label for="bs_video_alt">Video accessibility description</label>
        <input id="bs_video_alt" type="text" name="bs_video_alt" value="${esc(bs.video?.alt??"")}">
        <p class="hint">Choose video or images, not both.</p>
        <label for="bs_patreon_url">Free Patreon post URL</label>
        <input id="bs_patreon_url" name="bs_patreon_url" type="text" value="${esc(patreon?.url??"")}">
        <label for="bs_patreon_title">Patreon card title</label>
        <input id="bs_patreon_title" name="bs_patreon_title" type="text" value="${esc(patreon?.title??"")}">
        <label for="bs_patreon_description">Patreon card description</label>
        <input id="bs_patreon_description" name="bs_patreon_description" type="text" value="${esc(patreon?.description??"")}">
        </section>`:""}
        </div>
        <label for="when">Publish time (${esc(env.TIMEZONE)})</label>
        <input id="when" type="datetime-local" name="when" value="${esc(whenValue)}">
        <p class="hint">Leave empty to post the moment you approve. Otherwise at least ${Math.round(minLeadFor({ facebook: p.facebook_enabled, photos: p.images.length }) / 60000)} minutes from now${p.facebook_enabled && p.images.length ? ` for ${p.images.length} Facebook photos in the upload queue` : ""}, and at most 30 days.</p>
        ${p.images.length > 12 ? `<label><input type="checkbox" name="reviewed_all_images" value="1" required> I reviewed every photo in the full sequence above.</label>` : ""}
        ${mediaLooksPending(p.label, p.release) && !p.images.length && !p.video ? `<label><input type="checkbox" name="publish_without_media" value="1"> This post's name says media is pending, but it has no images or video. Publish without media anyway.</label>` : ""}
        <label for="pin">PIN</label>
        <input id="pin" type="password" name="pin" inputmode="numeric" autocomplete="off" required>
        <div class="row"><button class="primary">Approve and ${p.scheduled_at ? "schedule" : "post"}</button></div>
      </form>
      <details class="card"><summary>Reject instead</summary>
        <form method="post" action="/post/${p.id}/reject">${hidden}
          <label for="reason">What should the drafting assistant change? (optional)</label>
          <input id="reason" type="text" name="reason" maxlength="500">
          <div class="row"><button class="danger">Reject</button></div>
        </form>
      </details>`;
  }
  if (p.status !== "draft" && p.bluesky?.status === "failed" && p.approved_at) {
    actions += `<form method="post" action="/post/${p.id}/retry-bluesky" class="card">${hidden}
      <p>Bluesky publishing failed. Retry this approved target without reposting to Facebook.</p>
      <label for="retry-pin">PIN</label><input id="retry-pin" type="password" name="pin" inputmode="numeric" required>
      <div class="row"><button class="primary">Retry Bluesky only</button></div></form>`;
  }
  if (p.status === "cancelled") {
    actions += `<form method="post" action="/post/${p.id}/restore-cancelled" class="card">
      ${hidden}
      <h2>Reopen this cancelled post</h2>
      <p class="hint">This keeps the existing captions and media, but clears the old approval and release time. You can then replace the video and choose a new time before approving again.</p>
      <p class="hint">GS Poster will check that the previous Facebook post is no longer available. If it still exists or its status cannot be verified, reopening is blocked to avoid duplicate publication.</p>
      <label><input type="checkbox" name="confirmed_cancelled" value="1" required> I confirm this post was cancelled and has not been released on Facebook or Bluesky.</label>
      <label for="restore-pin">Approval PIN</label>
      <input id="restore-pin" name="pin" type="password" inputmode="numeric" autocomplete="off" required>
      <div class="row"><button class="primary" type="submit">Reopen as editable draft</button></div>
    </form>`;
  }
  if ((p.status === "scheduled" && tiktokState !== "inbox") || p.bluesky?.status === "scheduled") {
    actions += `<form method="post" action="/post/${p.id}/cancel" class="card">${hidden}
      <p>Pending for <strong>${esc(whenText(env, p, tiktokState))}</strong>. Cancellation stops pending targets only, not already published posts.</p>
      <label for="cancel-pin">PIN</label>
      <input id="cancel-pin" type="password" name="pin" inputmode="numeric" autocomplete="off" required>
      <div class="row"><button class="danger">Cancel pending targets</button></div>
      </form>`;
  }
  if (p.status === "scheduled" && tiktokState !== "inbox" && p.scheduled_at) {
    actions += `<form method="post" action="/post/${p.id}/reschedule" class="card">${hidden}
      <h2>Change release time</h2>
      ${helpTip("Changing release time", "Facebook and Bluesky are updated together when both are pending.")}
      <label for="move-time">New release time (${esc(env.TIMEZONE)})</label>
      <input id="move-time" type="datetime-local" name="when" value="${esc(whenValue)}" required>
      <label for="move-pin">Approval PIN</label><input id="move-pin" type="password" name="pin" required autocomplete="off">
      <div class="row"><button class="primary">Save new time</button></div></form>`;
  }
  if (p.status === "scheduled" && tiktokState !== "inbox") {
    actions += `<form method="post" action="/post/${p.id}/edit-caption" class="card">${hidden}
      <h2>Edit unreleased captions</h2>
      <p class="hint">Save caption changes without publishing. Media and publishing targets are fixed after approval. An approved post will be updated on Facebook where supported.</p>
      <div class="platform-preview-grid">
      ${p.facebook_enabled ? `<section class="platform-preview"><h3>Facebook</h3><label for="edit-message">Caption</label><textarea id="edit-message" name="message">${esc(p.message)}</textarea></section>` :
        `<input type="hidden" name="message" value="${esc(p.message)}">`}
      ${p.tiktok_enabled ? `<section class="platform-preview"><h3>TikTok</h3>
        <label for="edit-tiktok">Caption and hashtags</label>
        <textarea id="edit-tiktok" name="tiktok_caption">${esc(p.tiktok_caption??"")}</textarea>
        <p class="hint">Blank uses the shared caption. Already transferred TikTok content cannot be edited here.</p></section>` : ""}
      ${p.bluesky ? `<section class="platform-preview"><h3>Bluesky</h3><label for="edit-bluesky">Caption (300 characters)</label>
        <textarea id="edit-bluesky" name="bs_caption">${esc(p.bluesky.caption)}</textarea></section>` : ""}
      </div>
      <label for="edit-pin">Approval PIN</label><input id="edit-pin" type="password" name="pin" required autocomplete="off">
      <div class="row"><button class="primary">Save captions</button></div></form>`;
  }
  // Failed Facebook requests can have succeeded remotely despite a lost response.
  // Both recovery actions require a fresh PIN and explicit human reconciliation.
  if (p.status === "failed" && p.facebook_enabled && p.images.length <= BULK_FACEBOOK_THRESHOLD && p.approved_at && !p.fb_post_id) {
    actions += `<form method="post" action="/post/${p.id}/retry-facebook" class="card">${hidden}
      <p>Facebook publishing failed or returned an uncertain response. Check your Page for this exact post first. Retrying can create a duplicate if it already exists.</p>
      <label><input type="checkbox" name="confirmed_no_facebook" value="1" required> I checked Facebook and confirm this post does not exist.</label>
      <label for="facebook-retry-pin">PIN</label><input id="facebook-retry-pin" type="password" name="pin" inputmode="numeric" required>
      <div class="row"><button class="primary">Retry Facebook only</button></div></form>`;
  }
  if (fbQueue && p.status === "publishing" && fbQueue.status === "failed" && fbQueue.uploaded < fbQueue.total) {
    actions += `<form method="post" action="/post/${p.id}/resume-facebook" class="card">${hidden}
      <p>Facebook uploaded ${fbQueue.uploaded} of ${fbQueue.total} photos and paused before the final feed send.</p>
      <label for="resume-pin">PIN</label><input id="resume-pin" type="password" name="pin" inputmode="numeric" required>
      <div class="row"><button class="primary">Resume remaining uploads</button></div></form>`;
  }
  if (fbQueue && p.status === "publishing" && ["failed", "sending", "done"].includes(fbQueue.status)) {
    actions += `<div class="card"><p>The Facebook queue needs manual reconciliation. First check your Page for an existing post. Neither action sends another Facebook post.</p>
      <form method="post" action="/post/${p.id}/reconcile-facebook">${hidden}
      <label for="confirmed-fb-id">Existing Facebook post ID from this Page</label>
      <input id="confirmed-fb-id" name="facebook_post_id" type="text" required>
      <label for="reconcile-pin">PIN</label><input id="reconcile-pin" type="password" name="pin" required>
      <div class="row"><button class="primary">Mark verified Facebook post</button></div></form>
      <form method="post" action="/post/${p.id}/abandon-facebook">${hidden}
      <p class="hint">Abandon stops further sending, without deleting anything already posted. Afterwards you can move the post back to drafts, edit it and approve it again.</p>
      <label for="abandon-pin">PIN</label><input id="abandon-pin" type="password" name="pin" required>
      <div class="row"><button class="danger">Abandon unresolved Facebook queue</button></div></form></div>`;
  }
  // Issue #49: an approval request that ended before recording any result.
  // Nothing is resent; the editor confirms absence on Facebook, then the post
  // becomes `failed` and the existing PIN-gated redraft path applies.
  if (!fbQueue && await isStuckPublishing(env.DB, p)) {
    actions += `<form method="post" action="/post/${p.id}/reconcile-stuck" class="card">${hidden}
      ${p.approved_at ? "" : '<p class="hint">This post was approved with an older version of GS Poster that did not record the approval time. It is recovered the same way.</p>'}
      <p>This approval stopped before GS Poster recorded a Facebook result. Open Meta Business Suite and check both published and scheduled posts for this exact post. If it is there, leave this alone and note the Facebook post ID.</p>
      <label><input type="checkbox" name="confirmed_no_facebook" value="1" required> I checked Facebook and confirm this post is neither published nor scheduled.</label>
      <div class="row"><button>Mark as failed (sends nothing)</button></div></form>`;
  }
  if (p.status === "failed" && !p.fb_post_id &&
      !["scheduled", "publishing", "published"].includes(p.bluesky?.status ?? "")) {
    actions += `<form method="post" action="/post/${p.id}/redraft" class="card">${hidden}
      <p>Check Facebook first. This moves the post back to drafts without publishing it, so you can edit it and approve it again later.</p>
      <label><input type="checkbox" name="confirmed_no_facebook" value="1" required> I checked Facebook and confirm this post does not exist.</label>
      <div class="row"><button>Move back to drafts</button></div></form>`;
  }

  const facebookPhotos = p.images.map((source, i) =>
    linkedThumbnail(imagePreviewUrl(p.id, i, source, "facebook"), "Photo " + (i + 1)));
  const thumbs = photoGrid(facebookPhotos.slice(0, 12)) + (facebookPhotos.length > 12
    ? `<details class="card"><summary>Review remaining ${facebookPhotos.length - 12} photos in order</summary>${photoGrid(facebookPhotos.slice(12))}</details>`
    : "");
  const ttThumbs = photoGrid(ttMedia.images.map((source, i) =>
    linkedThumbnail(imagePreviewUrl(p.id, i, source, "tiktok"), "TikTok image " + (i + 1))));
  const bsThumbs = photoGrid((bs?.images ?? []).map(({ url }, i) =>
    linkedThumbnail(imagePreviewUrl(p.id, i, url, "bluesky"), "Bluesky image " + (i + 1))));

  const body = `
    <p><a href="/">← All posts and calendar</a></p>
    ${state.error ? `<div class="notice err">${esc(state.error)}</div>` : ""}
    ${state.notice ? `<div class="notice">${esc(state.notice)}</div>` : ""}
    ${p.error ? `<div class="notice err">Publishing error: ${esc(p.error)}</div>` : ""}
    ${p.bluesky?.error ? `<div class="notice err">Bluesky error: ${esc(p.bluesky.error)}</div>` : ""}
    ${fbQueue ? `<div class="notice">Facebook photo upload: ${fbQueue.uploaded}/${fbQueue.total} photos. Status: ${esc(fbQueue.status)}.${fbQueue.error ? " " + esc(fbQueue.error) : ""}</div>` : ""}
    ${p.status === "rejected" && p.note ? `<div class="notice">Your note for the drafting assistant: ${esc(p.note)}</div>` : ""}
    ${renderGroupSuggestions(p.group_suggestions)}
    <div class="card preview">
      <div class="meta">${statusChip(p, tiktokState)}${p.label ? `<strong>${esc(p.label)}</strong>` : ""}${p.release ? `<span>${esc(p.release)}</span>` : ""}<span>${esc(whenText(env, p, tiktokState))}</span>${p.permalink ? `<a href="${esc(p.permalink)}" rel="noreferrer">view on Facebook</a>` : ""}
        ${p.bluesky?.permalink ? `<a href="${esc(p.bluesky.permalink)}" rel="noreferrer">view on Bluesky</a>` : ""}
        <span>${esc(p.facebook_enabled ? "Facebook" : "")} ${p.bluesky ? "Bluesky: " + esc(p.bluesky.status) : ""} ${p.tiktok_enabled ? (p.tiktok_mode === "direct" ? "TikTok Direct Post (private)" : "TikTok inbox (manual publishing)") : ""}</span></div>
      <style>.platform-preview-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:14px}
        .platform-preview{background:var(--bg);border:1px solid var(--line);border-radius:12px;padding:14px;min-width:0}
        .platform-preview .thumbs img{width:82px;height:106px;object-fit:cover}
      </style>
      <div class="platform-preview-grid">
      ${p.facebook_enabled ? `<section class="platform-preview" aria-label="Facebook review">
        <h3>Facebook</h3><p class="caption">${esc(p.message)}</p>
        ${p.video?videoPreview("facebook"):thumbs}
        <p class="hint">${p.video?"Video":p.images.length+" images"} | separate Facebook approval</p></section>`:""}
      ${p.tiktok_enabled ? `<section class="platform-preview" aria-label="TikTok review">
        <h3>TikTok</h3><p class="caption">${esc(p.tiktok_caption ?? p.message)}</p>
        ${ttMedia.video?videoPreview("tiktok"):ttThumbs}
        <p class="hint">${ttMedia.video?"Video":ttMedia.images.length+" images"} | inbox on approval, or scheduled private Direct Post</p></section>`:""}
      ${p.instagram ? `<section class="platform-preview" aria-label="Instagram preparation">
        <h3>Instagram (manual)</h3><p class="caption">${esc(p.instagram.caption)}</p>
        ${p.instagram.video ? videoPreview("instagram")+
          `<p><a href="/instagram/${p.id}/video.mp4" download="instagram-${p.id}-reel.mp4">Download MP4 Reel</a></p>
          <p class="hint">Original MP4, not transcoded. Verify 9:16, H.264 and audio before posting.</p>`
          : p.instagram.items.map((_,i)=>`<a href="/instagram/${p.id}/${i}.jpg" download>Photo ${i+1}</a>`).join(" | ")}
        <p class="hint">${igJob ? "Instagram publishing status is shown in the Instagram card." : "Not approved for Instagram: download and post it yourself, or approve it for Instagram from the draft."}</p></section>` : ""}
      ${bs ? `<section class="platform-preview" aria-label="Bluesky review">
        <h3>Bluesky</h3><p class="caption">${esc(bs.caption)}</p>
        ${bs.video?videoPreview("bluesky"):bsThumbs}
        ${bs.images.length ? `<ul class="checks">${bs.images.map((img,i)=>`<li>Image ${i+1}: ${esc(img.alt)}</li>`).join("")}</ul>`:""}
        ${bs.patreon ? `<p class="meta">Patreon card: ${esc(bs.patreon.title)} | ${esc(bs.patreon.url)}</p>`:""}
        </section>`:""}
      </div>
      ${p.facebook_enabled && p.link && !p.images.length ? `<p class="meta">Link: ${esc(p.link)}</p>` : ""}
      ${checkList ? `<ul class="checks">${checkList}</ul>` : ""}
      <p class="meta" style="margin-top:10px">Drafted by ${esc(p.created_by ?? "?")} | ${esc(formatLocal(new Date(p.created_at), env.TIMEZONE))} | ${esc(p.id)}</p>
    </div>
    ${xCard}
    ${draftMediaPanel(p, csrf)}
    ${actions}`;
  return html(page(p.label || "Post", body, { login: session.login }), { status });
}

/** Private draft upload actions are authenticated, same-origin and CSRF checked.
 * They never invoke approval or release paths. */
async function draftImageAction(
  req: Request, env: Env, session: Session, id: string, action: string,
): Promise<Response> {
  const fail = (error: string, status = 400) =>
    Response.json({error}, {status, headers:{"Cache-Control":"no-store"}});
  if (!sameOrigin(req)) return fail("Cross-site upload refused.", 403);
  if (Number(req.headers.get("content-length") || 0) > 8192) return fail("Request too large.", 413);
  const input = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Invalid upload request.");
  if (!(await checkCsrf(env, session, String(input.csrf || "")))) return fail("Session expired. Reload the draft.", 403);
  const current = await getPost(env.DB,id);
  if (!current) return fail("Post not found.",404);
  if (!["draft","rejected"].includes(current.status) || current.approved_at)
    return fail("Media cannot be changed after approval.",409);
  try {
    if (action === "import-video") {
      const target=input.target;
      if (target!=="tiktok"&&target!=="bluesky"&&target!=="instagram")
        return fail("Choose TikTok, Bluesky or Instagram video.");
      const expected=typeof input.expected_updated_at==="string"?input.expected_updated_at:"";
      const result=await prepareLinkedVideo(env,id,target as VideoPrepareTarget,
        expected,session.login,new URL(req.url).origin);
      const logged=await audit(env.DB,session.login,"private-video-prepared",id,target).then(()=>true,()=>false);
      return Response.json({ok:true,...result,
        ...(logged?{}:{audit_warning:"Video imported, but the activity log could not be recorded."}),
      },{headers:{"Cache-Control":"no-store"}});
    }
    if (action === "import-tiktok-image") {
      if (typeof input.index !== "number" || !Number.isSafeInteger(input.index))
        return fail("Select a valid TikTok photo position.");
      const expected = typeof input.expected_updated_at === "string" ? input.expected_updated_at : "";
      const result = await importTikTokLinkedImage(env, id, input.index, expected,
        session.login, new URL(req.url).origin);
      const logged = await audit(env.DB, session.login, "tiktok-private-image-imported", id,
        "TikTok photo position " + String(input.index + 1)).then(() => true, () => false);
      return Response.json({
        ok: true, ...result,
        ...(logged ? {} : { audit_warning: "Image imported, but the activity log could not be recorded." }),
      }, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "upload-link") {
      const filename = String(input.filename || "");
      if (filename.length < 3 || filename.length > 200 ||
          !/\.(jpe?g|png|gif)$/i.test(filename)) return fail("Select a JPG, PNG or GIF image.");
      const grant = await createUpload(env, new URL(req.url).origin, {filename,actor:session.login});
      return Response.json({reference:grant.reference,upload_url:grant.upload_url,max_bytes:grant.max_bytes},
        {headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
    }
    if (action === "video-link") {
      const filename = String(input.filename || "");
      if (filename.length < 5 || filename.length > 200 || !/\.mp4$/i.test(filename))
        return fail("Select an MP4 video.");
      const grant = await createUpload(env,new URL(req.url).origin,{filename,actor:session.login});
      return Response.json({reference:grant.reference,upload_url:grant.upload_url,max_bytes:grant.max_bytes},
        {headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
    }
    if (action === "attach-video") {
      const reference = String(input.reference || "");
      const alt = String(input.alt || "").trim();
      const facebook = input.facebook === true;
      const bluesky = input.bluesky === true;
      const tiktok = input.tiktok === true;
      const instagram = input.instagram === true;
      const version = String(input.expected_updated_at || "");
      if (!facebook && !bluesky && !tiktok && !instagram) return fail("Select at least one video target.");
      if (instagram && !current.instagram) return fail("Instagram is not a selected draft target.");
      if (tiktok && !current.tiktok_enabled) return fail("TikTok is not selected for this draft.");
      if (facebook && !current.facebook_enabled) return fail("Facebook is not selected for this draft.");
      if (bluesky && !current.bluesky) return fail("Bluesky is not selected for this draft.");
      if (bluesky && !alt) return fail("Provide alternative text for Bluesky video.");
      if (alt.length > 1000) return fail("Video alternative text is too long.");
      if (version !== current.updated_at) return fail("The draft changed. Reload.",409);
      if (!(await isStoredOwnerVideo(env.DB,reference,session.login)))
        return fail("This private video is not stored or does not belong to your account.");
      const updated = await attachDraftVideo(env.DB,id,reference,alt,facebook,bluesky,version,tiktok,instagram);
      if (!updated) return fail("A target already has media or the draft changed. Reload.",409);
      const logged=await audit(env.DB,session.login,"draft-video-attached",id,
        [facebook?"facebook":"",bluesky?"bluesky":"",tiktok?"tiktok":"",instagram?"instagram":""]
          .filter(Boolean).join(" ")).then(()=>true,()=>false);
      return Response.json({ok:true,updated_at:updated,
        ...(logged?{}:{audit_warning:"Video attached, but the activity log could not be recorded."}),
      },{headers:{"Cache-Control":"no-store"}});
    }
    if (action === "attach-image") {
      const reference = String(input.reference || "");
      const alt = String(input.alt || "").trim();
      const facebook = input.facebook === true;
      const bluesky = input.bluesky === true;
      const tiktok = input.tiktok === true;
      const expected = String(input.expected_updated_at || "");
      const instagram = input.instagram === true;
      if (!facebook && !bluesky && !tiktok && !instagram) return fail("Select at least one photo target.");
      if (tiktok && !current.tiktok_enabled) return fail("TikTok is not a selected draft target.");
      if (instagram && !current.instagram) return fail("Instagram is not a selected draft target.");
      if (facebook && !current.facebook_enabled) return fail("Facebook is not a selected draft target.");
      if (bluesky && !current.bluesky) return fail("Bluesky is not a selected draft target.");
      if (alt.length > 1000) return fail("Alternative text exceeds 1,000 characters.");
      if (bluesky && !alt) return fail("Bluesky requires image alternative text.");
      if (!expected || expected !== current.updated_at) return fail("Draft changed. Reload before attaching.",409);
      if (!(await isStoredOwnerUpload(env.DB,reference,session.login)))
        return fail("The private image is missing, incomplete, or belongs to a different session.", 400);
      const updated = await attachDraftImage(env.DB,id,reference,alt,facebook,bluesky,expected,tiktok,instagram);
      if (!updated) return fail("The draft changed or a destination already has this photo, a video, or a full gallery. Reload to review.",409);
      const logged = await audit(env.DB,session.login,"draft-media-attached",id,
        [facebook?"facebook":"",bluesky?"bluesky":"",tiktok?"tiktok":"",instagram?"instagram":""]
          .filter(Boolean).join(" ")).then(()=>true,()=>false);
      return Response.json({ok:true,updated_at:updated,
        ...(logged?{}:{audit_warning:"Image attached, but the activity log could not be recorded."}),
      },{headers:{"Cache-Control":"no-store"}});
    }
    return fail("Unknown media action.",404);
  } catch(error) {
    if (error instanceof TikTokImportError || error instanceof VideoPrepareError) return fail(error.message, error.status);
    return fail(error instanceof Error ? error.message : "Upload failed.",400);
  }
}

async function postAction(req: Request, env: Env, session: Session, id: string, action: string): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Cross-site request refused", { status: 403 });
  const form = await req.formData();
  if (!(await checkCsrf(env, session, String(form.get("csrf") || "")))) {
    return postPage(env, session, id, { error: "The form expired. Reload the page and try again." }, 403);
  }

  // Logging an Open or Reopen in X press sends nothing and changes no content, so it
  // needs no PIN. The owner posts by hand in X. Session, same-origin and CSRF
  // above still apply.
  if (action === "x-opened") {
    const current = await getPost(env.DB, id);
    const noStore = { headers: { "Cache-Control": "no-store" } };
    if (!current) return Response.json({ ok: false, error: "Post not found." }, { status: 404, ...noStore });
    if (!xAvailable(current)) return Response.json({ ok: false, error: "This post is not offered for X." }, { status: 409, ...noStore });
    const first = await markXOpened(env.DB, id, session.login);
    if (!first) await audit(env.DB, session.login, "x-reopened", id, "composer reopened, posting is manual").catch(() => undefined);
    return Response.json({ ok: true, first }, noStore);
  }

  // Saving an unapproved draft is not a release, so it needs no PIN (owner
  // decision, 31 Oct 2026). Session, same-origin, CSRF and the version fence
  // above and in saveEditorDraft still apply. Approving still needs the PIN.
  if (action === "save") {
    // Autosave (#61) posts the same form with this header and gets JSON back.
    // Same session, same-origin, CSRF and version fence; never a release.
    const auto = req.headers.get("X-GS-Autosave") === "1";
    const fail = (error: string, status: number, current?: string) => auto
      ? Response.json({ ok: false, error, current_updated_at: current ?? null }, { status, headers: { "Cache-Control": "no-store" } })
      : postPage(env, session, id, { error }, status);
    const current = await getPost(env.DB, id);
    if (!current || !["draft", "rejected"].includes(current.status) || current.approved_at)
      return fail("Only unapproved drafts can be edited here.", 409);
    const version = String(form.get("expected_updated_at") ?? "");
    if (version !== current.updated_at)
      return fail("This draft changed somewhere else since you opened it. Your edits were not saved. Reload and edit again.", 409, current.updated_at);
    const parsed = parseEditorForm(form, current, env.TIMEZONE);
    if (parsed.errors.length || !parsed.next)
      return fail("Not saved: " + parsed.errors.join(" "), 400);
    const frozen = instagramFreezeProblem(await getInstagramJob(env.DB, id), current, parsed.next)
      ?? threadsFreezeProblem(await getThreadsJob(env.DB, id), current, parsed.next)
      ?? tiktokFreezeProblem(await getTikTokJob(env.DB, id), current, parsed.next);
    if (frozen) return fail("Not saved: " + frozen, 409);
    const saved = await saveEditorDraft(env.DB, id, version, parsed.next, parsed.bluesky ?? null, parsed.instagram ?? null, parsed.threads ?? null);
    if (!saved) return fail("This draft changed while saving. Your edits were not saved. Reload and edit again.", 409);
    await audit(env.DB, session.login, current.status === "rejected" ? "revised-rejected" : "edited", id, auto ? "web editor autosave" : "web editor")
      .catch(() => undefined);
    if (auto) return Response.json({ ok: true, updated_at: saved }, { headers: { "Cache-Control": "no-store" } });
    return postPage(env, session, id, { notice: "Saved. Nothing was published." });
  }
  if (action === "return-to-drafts") {
    const current = await getPost(env.DB, id);
    const version = String(form.get("expected_updated_at") ?? "");
    if (!current || current.status !== "rejected" || current.approved_at || current.updated_at !== version)
      return postPage(env,session,id,{error:"This is no longer an unapproved rejected draft. Reload before changing its status."},409);
    const restored = await backToDraft(env,id,session.login,false,version);
    return restored ? redirect(`/post/${id}`) :
      postPage(env,session,id,{error:"Cannot safely return this post to drafts. Reload and check for a previously approved target."},409);
  }
  if (action === "reject") {
    const ok = await rejectPost(env, id, String(form.get("reason") || "").slice(0, 500), session.login);
    if (ok) return redirect(`/post/${id}`);
    return postPage(env, session, id, { error: instagramPending(await getInstagramJob(env.DB, id))
      ? "This post is approved for Instagram and may still publish, so it cannot be rejected. Cancel Instagram with your PIN in the Instagram card first."
      : threadsPending(await getThreadsJob(env.DB, id))
      ? "This post is approved for Threads and may still publish, so it cannot be rejected. Cancel Threads with your PIN in the Threads card first."
      : tiktokJobPending(await getTikTokJob(env.DB, id))
      ? "This post is approved for TikTok Direct Post and may still publish, so it cannot be rejected. Cancel TikTok with your PIN in the TikTok card first."
      : "Only drafts can be rejected." }, 409);
  }
  // All publication, cancellation and failed-target recovery require the PIN
  const whenRaw = String(form.get("when") ?? "").trim();
  // Recovery steps that send nothing need no PIN (Gus's decision, 1 Nov 2026).
  // "Mark as failed" only moves an aged, stuck `publishing` record to `failed`;
  // "Move back to drafts" makes an unapproved draft that still needs a fresh
  // PIN approval. Session, same-origin, CSRF, the "I checked Facebook"
  // confirmation and the version fence still apply.
  // Deleting an unapproved draft or rejected post sends nothing and needs no PIN
  // (Gus's decision, 19 Dec 2026; recorded in CLAUDE.md). deletePost re-checks
  // every guard atomically in the DELETE: still draft/rejected, approved_at
  // NULL, exact version, no live Instagram/Threads job and no TikTok transfer
  // that may have reached TikTok — so the PIN-gated cancel/clear paths stay
  // the only way to release those. Session, same-origin and CSRF above still
  // apply, and the explicit confirmation guards against deleting the wrong copy.
  if (action === "delete-draft") {
    if (form.get("confirmed_delete") !== "1") {
      return postPage(env, session, id, { error: "Tick the box to confirm you want to delete this draft. It cannot be undone." }, 400);
    }
    const current = await getPost(env.DB, id);
    if (!current) return postPage(env, session, id, { error: "This post no longer exists." }, 404);
    if (current.updated_at !== String(form.get("expected_updated_at") || "")) {
      return postPage(env, session, id, { error: "This post changed since you opened it. Reload and check before deleting." }, 409);
    }
    const deleted = await deletePost(env.DB, id, ["draft", "rejected"], current.updated_at);
    if (!deleted) {
      return postPage(env, session, id, { error: "Not deleted: the post is no longer an unapproved draft or rejected post, an Instagram or Threads job is still active, or a TikTok transfer for it may already have reached TikTok. Reload and check the TikTok, Instagram and Threads cards." }, 409);
    }
    await audit(env.DB, session.login, "deleted", id, "web").catch(() => undefined);
    return redirect("/");
  }
  if (action === "reconcile-stuck" || action === "redraft") {
    if (form.get("confirmed_no_facebook") !== "1") {
      return postPage(env, session, id, { error: "Confirm you checked Facebook for an existing post before recovering." }, 400);
    }
    const version = String(form.get("expected_updated_at") || "");
    if (action === "reconcile-stuck") {
      const reconciled = await reconcileStuckPublishing(env, id, version, session.login);
      return reconciled
        ? postPage(env, session, id, { notice: "Marked as failed. Nothing was sent. Move it back to drafts to edit and approve it again." })
        : postPage(env, session, id, { error: "This post is not eligible: it changed, is too recent, already has a Facebook result or has a queue job. Reload." }, 409);
    }
    const restored = await backToDraft(env, id, session.login, true, version);
    return restored ? redirect(`/post/${id}`) :
      postPage(env, session, id, { error: instagramPending(await getInstagramJob(env.DB, id))
        ? "This post still has a PIN-approved Instagram job. Check the Instagram card and stop or reconcile that job with your PIN before moving the Facebook failure back to drafts. Nothing has been cancelled automatically."
        : "Cannot move this back to drafts: it changed since you opened it, has a Facebook result, or has an active or published Bluesky post. Reload and check." }, 409);
  }
  if (!env.APPROVE_PIN) return postPage(env, session, id, { error: "APPROVE_PIN is not set, so nothing can be approved yet." }, 503);
  if (await pinLocked(env.DB)) return postPage(env, session, id, { error: "Too many wrong PINs. Approvals are locked for up to an hour." }, 429);
  if (!safeEqual(String(form.get("pin") || ""), env.APPROVE_PIN)) {
    await recordPinFailure(env.DB);
    await audit(env.DB, session.login, "wrong-pin", id);
    return postPage(env, session, id, { error: "Wrong PIN." }, 403);
  }

  try {
    // Instagram job controls: each needs the PIN checked above. None sends anything.
    if (action === "instagram-cancel") {
      return await cancelInstagramJob(env, id, session.login)
        ? postPage(env, session, id, { notice: "Instagram stopped. Nothing was sent to Instagram." })
        : postPage(env, session, id, { error: "Instagram could not be stopped: it is publishing now, already finished, or its result is unclear. Reload." }, 409);
    }
    if (action === "instagram-retry") {
      return await retryInstagramJob(env, id, session.login)
        ? postPage(env, session, id, { notice: "Instagram will try again within a few minutes." })
        : postPage(env, session, id, { error: "Only an Instagram attempt that failed before its final send can be retried." }, 409);
    }
    if (action === "instagram-close") {
      if (form.get("confirmed_not_on_instagram") !== "1")
        return postPage(env, session, id, { error: "Confirm you checked Instagram and the post is not there." }, 400);
      return await closeAmbiguousInstagramJob(env, id, session.login)
        ? postPage(env, session, id, { notice: "Instagram job closed. Nothing was sent. You can approve the draft for Instagram again." })
        : postPage(env, session, id, { error: "This Instagram job has no unclear result to close. Reload." }, 409);
    }
    if (action === "threads-cancel") {
      return await cancelThreadsJob(env, id, session.login)
        ? postPage(env, session, id, { notice: "Threads stopped. Nothing was sent to Threads." })
        : postPage(env, session, id, { error: "Threads could not be stopped: it is publishing now, already finished, or its result is unclear. Reload." }, 409);
    }
    if (action === "threads-retry") {
      return await retryThreadsJob(env, id, session.login)
        ? postPage(env, session, id, { notice: "Threads will try again within a few minutes." })
        : postPage(env, session, id, { error: "Only a Threads attempt that failed before its final send can be retried." }, 409);
    }
    if (action === "threads-close") {
      if (form.get("confirmed_not_on_threads") !== "1")
        return postPage(env, session, id, { error: "Confirm you checked Threads and the post is not there." }, 400);
      return await closeAmbiguousThreadsJob(env, id, session.login)
        ? postPage(env, session, id, { notice: "Threads job closed. Nothing was sent. You can approve the draft for Threads again." })
        : postPage(env, session, id, { error: "This Threads job has no unclear result to close. Reload." }, 409);
    }
    if (action === "tiktok-direct-cancel") {
      return await cancelTikTokJob(env, id, session.login)
        ? postPage(env, session, id, { notice: "TikTok Direct Post stopped. Nothing was sent to TikTok." })
        : postPage(env, session, id, { error: "TikTok Direct Post could not be stopped: it is posting now, already finished, or its result is unclear. Reload." }, 409);
    }
    if (action === "tiktok-direct-retry") {
      return await retryTikTokJob(env, id, session.login)
        ? postPage(env, session, id, { notice: "TikTok Direct Post will try again within a few minutes." })
        : postPage(env, session, id, { error: "Only a TikTok Direct Post that definitely sent nothing can be retried. Check the TikTok card." }, 409);
    }
    if (action === "tiktok-direct-close") {
      if (form.get("confirmed_not_on_tiktok") !== "1")
        return postPage(env, session, id, { error: "Confirm you checked TikTok and the post is not there." }, 400);
      return await closeAmbiguousTikTokJob(env, id, session.login)
        ? postPage(env, session, id, { notice: "TikTok Direct Post attempt closed. Nothing new was sent. You can approve the draft again." })
        : postPage(env, session, id, { error: "This TikTok Direct Post has no unclear result to close. Reload." }, 409);
    }
    if (action === "tiktok-send") {
      if(form.get("confirm_tiktok")!=="1")
        return postPage(env,session,id,{error:"Confirm TikTok transfer consent."},400);
      const mode=String(form.get("post_mode")||"");
      const mediaType=String(form.get("media_type")||"");
      if(mode==="DIRECT_POST"&&!TIKTOK_DIRECT_POST_VISIBLE)
        return postPage(env,session,id,{error:"Direct Post is switched off. Use Send to TikTok inbox."},400);
      if(mode==="DIRECT_POST"&&form.get("confirm_direct")!=="1")
        return postPage(env,session,id,{error:"Direct publication requires separate explicit consent."},400);
      if(mode!=="MEDIA_UPLOAD"&&mode!=="DIRECT_POST"||
         mediaType!=="PHOTO"&&mediaType!=="VIDEO")
        return postPage(env,session,id,{error:"Invalid TikTok publishing option."},400);
      if(mode==="DIRECT_POST"&&form.get("commercial_disclosure")==="1"&&
         form.get("brand_organic")!=="1"&&form.get("brand_content")!=="1")
        return postPage(env,session,id,{error:"You turned on commercial content disclosure, so tick Your brand, Paid partnership, or both. Or turn disclosure off."},400);
      if(mode==="DIRECT_POST"&&form.get("commercial_disclosure")!=="1"&&
         (form.get("brand_organic")==="1"||form.get("brand_content")==="1"))
        return postPage(env,session,id,{error:"Turn on commercial content disclosure before choosing Your brand or Paid partnership."},400);
      const options:TikTokPostOptions={
        mode,mediaType,caption:String(form.get("tiktok_caption")||""),
        title:String(form.get("tiktok_title")||""),
        privacy:String(form.get("privacy_level")||""),
        // Interaction toggles start off; ticking allows. Account settings win
        // in startTikTokContentTransfer's fresh creator-info check.
        disableComment:form.get("allow_comment")!=="1",
        disableDuet:form.get("allow_duet")!=="1",
        disableStitch:form.get("allow_stitch")!=="1",
        autoMusic:mediaType==="PHOTO"&&form.get("auto_music")==="1",
        brandOrganic:form.get("brand_organic")==="1",
        brandContent:form.get("brand_content")==="1",
        aiGenerated:form.get("is_aigc")==="1",
      };
      const version=String(form.get("expected_updated_at")||"");
      let result;
      try {
        result=mode==="MEDIA_UPLOAD"&&mediaType==="VIDEO"
          ? await startTikTokInboxTransfer(env,id,version,session.login)
          : await startTikTokContentTransfer(env,id,version,session.login,options);
      } catch (error) {
        // An uncertain provider response may already have caused an inbox
        // transfer. Preserve its owner-approved state and never auto-retry.
        await markTikTokInboxApproved(env.DB,id,version).catch(() => false);
        throw error;
      }
      await markTikTokInboxApproved(env.DB,id,version);
      return postPage(env,session,id,{notice:
        "TikTok "+result.media_type+" transfer started. "+
        (mode==="DIRECT_POST"?"This private post is processing.":"Complete publication in the TikTok app.")});
    }
    if (action === "tiktok-upload") {
      if (form.get("confirm_tiktok") !== "1")
        return postPage(env,session,id,{error:"Confirm that TikTok publication is manual."},400);
      const version=String(form.get("expected_updated_at")||"");
      try { await startTikTokInboxTransfer(env,id,version,session.login); }
      catch(error) {
        await markTikTokInboxApproved(env.DB,id,version).catch(()=>false);
        throw error;
      }
      await markTikTokInboxApproved(env.DB,id,version);
      return postPage(env,session,id,{notice:"Video transferred to TikTok. Open your TikTok inbox to complete publication."});
    }
    if (action === "tiktok-clear") {
      if (form.get("confirmed_not_on_tiktok") !== "1")
        return postPage(env,session,id,{error:"Confirm you checked TikTok before clearing the attempt."},400);
      const cleared=await clearUnconfirmedTikTokTransfer(env.DB,id,session.login);
      return cleared
        ? postPage(env,session,id,{notice:"TikTok attempt cleared on your confirmation. GS Poster sent nothing new. You can send it to TikTok again."})
        : postPage(env,session,id,{error:"This TikTok attempt cannot be cleared: it has a TikTok publish ID or is not awaiting review."},409);
    }
    if (action === "tiktok-redraft") {
      const restored = await reopenTikTokInboxDraft(env.DB, id, String(form.get("expected_updated_at") ?? ""));
      if (!restored)
        return postPage(env, session, id, { error: "Only a TikTok-only inbox post with a finished or cleared failed attempt can return to drafts. Reload and check the transfer status." }, 409);
      await audit(env.DB, session.login, "tiktok-inbox-redrafted", id).catch(() => undefined);
      return postPage(env, session, id, { notice: "Moved back to drafts. A new approval is needed to send it again." });
    }
    if (action === "tiktok-status") {
      const checked=await refreshTikTokInboxTransfer(env,id,session.login);
      if (checked.status === "published_by_creator") {
        await reconcileOldTikTokInboxDrafts(env.DB);
        await markTikTokCreatorPublished(env.DB,id);
      }
      return postPage(env,session,id,{notice:"TikTok transfer: "+checked.status.replaceAll("_"," ")+
        (checked.post_mode==="DIRECT_POST"?". TikTok is processing your direct post.":". Complete publication inside TikTok if it is an inbox upload.")});
    }
    if (action === "restore-cancelled") {
      if (form.get("confirmed_cancelled") !== "1") {
        return postPage(env,session,id,{error:"Confirm both targets are cancelled before reopening."},400);
      }
      const version=String(form.get("expected_updated_at") || "");
      const restored=await restoreCancelledPost(env,id,version,session.login);
      return restored
        ? redirect("/post/"+id)
        : postPage(env,session,id,{error:instagramPending(await getInstagramJob(env.DB,id))
          ? "Instagram still has an approved job for this post. Reconcile or cancel it with your PIN from the Instagram card before restoring the cancelled Facebook post. Nothing was changed."
          : "The post changed, or it still has an active publishing target. Reload before trying again."},409);
    }
    if (action === "resume-facebook") {
      const resumed = await resumeFailedFacebookUploads(env, id, session.login);
      return postPage(env, session, id, {
        notice: resumed ? "Remaining Facebook photos have been queued." :
          "Cannot safely resume this queue. Reconcile the Facebook post instead.",
      });
    }
    if (action === "abandon-facebook") {
      const abandoned = await abandonFacebookUpload(env, id, session.login);
      return postPage(env, session, id, {
        notice: abandoned ? "Queue abandoned. No more Facebook sends will be attempted." :
          "Queue was not eligible for abandonment.",
      });
    }
    if (action === "reconcile-facebook") {
      const facebookId = String(form.get("facebook_post_id") ?? "").trim();
      const confirmed = await markFacebookUploadPosted(env, id, facebookId, session.login);
      return postPage(env, session, id, {
        notice: confirmed ? "Verified Facebook post was recorded; no new post was sent." :
          "The Facebook post could not be reconciled.",
      });
    }
    if (action === "retry-facebook") {
      if (form.get("confirmed_no_facebook") !== "1") {
        return postPage(env, session, id, { error: "Confirm you checked Facebook for an existing post before recovering." }, 400);
      }
      const retried = await retryFailedFacebook(env, id, session.login);
      return postPage(env, session, id, {
        notice: retried ? "Facebook-only retry completed." : "Facebook retry failed. Check Facebook before another attempt.",
      });
    }
    if (action === "edit-caption") {
      const current = await getPost(env.DB, id);
      if (!current || current.updated_at !== String(form.get("expected_updated_at") || "")) {
        return postPage(env, session, id, { error: "The post changed. Reload before editing." }, 409);
      }
      const nextMessage = String(form.get("message") ?? "");
      const nextBluesky = current.bluesky ? String(form.get("bs_caption") ?? "") : null;
      const nextTikTok = current.tiktok_enabled ? (String(form.get("tiktok_caption")??"").trim()||null) : null;
      if (current.facebook_enabled && !nextMessage.trim() && !current.images.length) {
        return postPage(env, session, id, { error: "Facebook requires a caption or image." }, 400);
      }
      if (current.bluesky) {
        const issues = checkBluesky({ ...current.bluesky, caption: nextBluesky! });
        if (issues.length) return postPage(env, session, id, { error: issues.join(" ") }, 400);
      }
      await editPendingCaptions(env, id, current.updated_at, nextMessage, nextBluesky, session.login,nextTikTok);
      return postPage(env, session, id, { notice: "Pending captions updated. No post was published." });
    }
    if (action === "reschedule") {
      const current = await getPost(env.DB, id);
      if (!current || current.updated_at !== String(form.get("expected_updated_at") || "")) {
        return postPage(env, session, id, { error: "This post changed. Reload and choose the time again." }, 409);
      }
      if (!whenRaw) return postPage(env, session, id, { error: "Select a new release time." }, 400);
      let next: Date;
      try { next = localToUtc(whenRaw, env.TIMEZONE); }
      catch { return postPage(env, session, id, { error: "Invalid date or time." }, 400); }
      const lead = { facebook: current.facebook_enabled, photos: current.images.length };
      const error = checkWhen(next, new Date(), minLeadFor(lead), lead);
      if (error) return postPage(env, session, id, { error }, 400);
      await reschedulePost(env, id, next, current.updated_at, session.login);
      const returnTo = String(form.get("return_to") || "");
      return redirect(calendarReturnAfterMove(returnTo,id));
    }
    if (action === "cancel") {
      await cancelScheduled(env, id, session.login);
      return postPage(env, session, id, { notice: "Scheduled targets cancelled." });
    }
    if (action === "retry-bluesky") {
      const succeeded = await retryFailedBluesky(env, id, session.login);
      return postPage(env, session, id, { notice: succeeded ? "Bluesky published." : "Bluesky retry failed. Review the error." });
    }
    // approve: release exactly the SAVED draft. The form carries only targets,
    // confirmations, the PIN and the version; captions, media and time come
    // from the database and are fenced by expected_updated_at in claimForPublish.
    const current = await getPost(env.DB, id);
    if (!current || current.status !== "draft") return postPage(env, session, id, { error: "Only drafts can be approved." }, 409);
    if (String(form.get("expected_updated_at") ?? "") !== current.updated_at) {
      return postPage(env, session, id, { error: "The draft changed since you opened this page. Reload and review the current version before approving." }, 409);
    }
    const facebook = current.facebook_enabled && form.get("target_facebook") === "1";
    const blueskySelected = !!current.bluesky && form.get("target_bluesky") === "1";
    // TikTok in the same approval (#61 point 5, mode choice #149): inbox is
    // one transfer sent now; Direct Post only queues a frozen job for cron
    // at the approved time. Checked here, before anything is sent.
    const tiktokSelected = !!current.tiktok_enabled && form.get("target_tiktok") === "1";
    const ttPlan = tiktokSelected
      ? tiktokReleasePlan(current, await tiktokConnection(env.DB),
          await getTikTokInboxTransfer(env.DB, id), await getTikTokJob(env.DB, id)) : null;
    if (ttPlan && !ttPlan.ok) return postPage(env, session, id, { error: "TikTok: " + ttPlan.reason }, 400);
    if (tiktokSelected && form.get("confirm_tiktok") !== "1")
      return postPage(env, session, id, { error: ttPlan?.ok && ttPlan.mode === "direct"
        ? "Confirm that GS Poster may Direct Post this privately to TikTok and that you have the rights to it."
        : "Confirm that TikTok gets the media now, in your inbox, and that you have the rights to it." }, 400);
    const ttDirectChoices: TikTokDirectChoices | null = ttPlan?.ok && ttPlan.mode === "direct" ? {
      privacy: String(form.get("tiktok_privacy") || ""),
      allowComment: form.get("tiktok_allow_comment") === "1",
      allowDuet: form.get("tiktok_allow_duet") === "1",
      allowStitch: form.get("tiktok_allow_stitch") === "1",
      commercialDisclosure: form.get("tiktok_commercial") === "1",
      brandOrganic: form.get("tiktok_brand_organic") === "1",
      brandContent: form.get("tiktok_brand_content") === "1",
      autoMusic: form.get("tiktok_auto_music_release") === "1",
      aiGenerated: form.get("is_aigc") === "1",
    } : null;
    const instagramSelected = !!current.instagram && form.get("target_instagram") === "1";
    if (instagramSelected) {
      const igPlan = instagramReleasePlan(env, current, await getInstagramJob(env.DB, id));
      if (!igPlan.ok) return postPage(env, session, id, { error: "Instagram: " + igPlan.reason }, 400);
      if (form.get("confirm_instagram") !== "1")
        return postPage(env, session, id, { error: "Confirm that this Instagram post may be published automatically." }, 400);
    }
    const threadsSelected = !!current.threads && form.get("target_threads") === "1";
    const expectedThreadsAccount = String(form.get("expected_threads_account") ?? "");
    if (threadsSelected) {
      const thPlan = await threadsReleasePlan(env, current, await getThreadsJob(env.DB, id));
      if (!thPlan.ok) return postPage(env, session, id, { error: "Threads: " + thPlan.reason }, 400);
      if (thPlan.accountId !== expectedThreadsAccount)
        return postPage(env, session, id, { error: "The Threads account changed. Reload and review the connected account before approving." }, 409);
      if (form.get("confirm_threads") !== "1")
        return postPage(env, session, id, { error: "Confirm that this Threads post may be published automatically." }, 400);
    }
    if (!facebook && !blueskySelected && !tiktokSelected && !instagramSelected && !threadsSelected) return postPage(env, session, id, { error: "Choose at least one target." }, 400);
    if (facebook && !current.images.length && !current.video && mediaLooksPending(current.label, current.release) &&
        form.get("publish_without_media") !== "1") {
      return postPage(env, session, id, { error: "This post's name says media is pending, but Facebook has no images or video. Attach the media, or tick \"Publish without media anyway\"." }, 400);
    }
    if (facebook && current.images.length > 12 && form.get("reviewed_all_images") !== "1") {
      return postPage(env, session, id, { error: "Review every photo before approving this large Facebook post." }, 400);
    }
    if (facebook && !current.message.trim() && !current.images.length && !current.video) {
      return postPage(env, session, id, { error: "The Facebook post needs a caption or image." }, 400);
    }
    const bluesky: BlueskyDraft | null = blueskySelected ? current.bluesky : null;
    if (bluesky) {
      const problems = checkBluesky(bluesky);
      if (problems.length) return postPage(env, session, id, { error: "Fix in the editor and save first: " + problems.join(" ") }, 400);
    }
    const message = current.message;
    // A null time is "post now" and stays null. A too-close time is moved only
    // when the owner ticked the opt-in rollover box on THIS approval (#61); the
    // moved time is written by the same version-fenced claim below.
    // TikTok inbox alone ignores the calendar time: the transfer is immediate.
    // TikTok Direct Post follows the calendar time through its cron job.
    const ttDirect = !!(ttPlan?.ok && ttPlan.mode === "direct");
    const saved: Date | null = current.scheduled_at && (facebook || blueskySelected || instagramSelected || threadsSelected || ttDirect) ? new Date(current.scheduled_at) : null;
    const lead = { facebook, photos: current.images.length };
    const decision = decideReleaseTime(saved, new Date(), lead, form.get("auto_rollover") === "1");
    if (!decision.ok) return postPage(env, session, id, {
      error: decision.error + (decision.suggestion
        ? ` The earliest valid time now is ${formatLocal(decision.suggestion, env.TIMEZONE)}. Change the time in the editor, or tick "Automatically move to the next valid time if necessary".`
        : " Change the time in the editor."),
    }, 400);
    const when = decision.when;

    if (facebook && current.video) {
      if (current.images.length) return postPage(env,session,id,
        {error:"Facebook video cannot be combined with image gallery."},400);
      try {
        const bytes=await fetchVideo(env,current.video);
        assertFacebookVideoSize(bytes.byteLength);
      } catch(error) { return postPage(env,session,id,{error:"Facebook video cannot be approved: "+
        (error instanceof Error ? error.message : String(error))},400); }
    }
    // Human review only authorizes media that is actually readable now.
    if (instagramSelected) {
      try {
        if (current.instagram!.video) await fetchVideo(env, current.instagram!.video);
        else for (const item of current.instagram!.items) await fetchImage(env, item.url);
      } catch (error) {
        return postPage(env, session, id, { error: "Instagram media could not be loaded: " +
          (error instanceof Error ? error.message : String(error)) }, 400);
      }
    }
    const threadsPhotoDigests: string[] = [];
    if (threadsSelected) {
      try {
        for (const item of threadsItems(current, current.threads!.media).items) {
          const image = await fetchImage(env, item.url);
          threadsPhotoDigests.push(await threadsPhotoDigest(image.bytes));
        }
      } catch (error) {
        return postPage(env, session, id, { error: "Threads photo could not be loaded: " +
          (error instanceof Error ? error.message : String(error)) }, 400);
      }
    }
    if (bluesky) {
      for (const image of bluesky.images) {
        try { await fetchImage(env, image.url); }
        catch (error) {
          return postPage(env, session, id, {
            error: "Bluesky image could not be loaded: " +
              (error instanceof Error ? error.message : String(error)),
          }, 400);
        }
      }
      if (bluesky.video) {
        try { await fetchVideo(env, bluesky.video.url); }
        catch (error) {
          return postPage(env, session, id, {
            error: "Bluesky video could not be loaded: " +
              (error instanceof Error ? error.message : String(error)),
          }, 400);
        }
      }
    }
    // Direct Post choices are validated before anything is sent or queued,
    // so a TikTok validation failure cannot leave a partial mixed approval
    // that can no longer be re-approved as a draft.
    if (ttPlan?.ok && ttDirectChoices) {
      try { await validateTikTokDirectApproval(env, current, ttDirectChoices); }
      catch (error) {
        return postPage(env, session, id,
          { error: "TikTok: " + (error instanceof Error ? error.message : String(error)) +
            " Nothing was approved for any platform. Fix this and approve again." }, 400);
      }
    }
    // Every check has passed. Send TikTok first, fenced on the same saved
    // version the Facebook/Bluesky claim uses; the transfer row does not change
    // that version. Each platform's outcome is reported on its own and nothing
    // is retried: a second click cannot resend TikTok (claimed row) or
    // re-approve Facebook (no longer a draft).
    const outcomes: { ok: boolean; text: string }[] = [];
    if (ttPlan?.ok && ttPlan.mode === "inbox") {
      try {
        await sendTikTokOnApproval(env, ttPlan, id, current.updated_at, session.login, form.get("is_aigc") === "1");
        outcomes.push({ ok: true, text: `TikTok: ${ttPlan.type === "VIDEO" ? "video" : ttPlan.count + "-photo carousel"} sent to your TikTok inbox now. Finish and publish it in the TikTok app.` });
      } catch (error) {
        outcomes.push({ ok: false, text: "TikTok: " + (error instanceof Error ? error.message : String(error)) + " See the TikTok card for the safe next step." });
      }
    }
    // Direct Post is queued, not sent: cron publishes it privately at the
    // approved time. Queued before the Facebook/Bluesky claim, fenced on
    // the same saved version, like Instagram and Threads.
    if (ttPlan?.ok && ttDirectChoices) {
      try {
        const job = await queueTikTokDirectOnApproval(env, id, current.updated_at,
          when ?? new Date(), session.login, ttDirectChoices);
        outcomes.push({ ok: true, text: `TikTok: approved for Direct Post ${when ? "at " + formatLocal(new Date(job.due_at), env.TIMEZONE) : "within a few minutes"}. It lands as a private Only me post; your TikTok account must be private when it posts, then change it to Everyone in TikTok. Progress shows in the TikTok card.` });
      } catch (error) {
        // Queueing happens before every sibling, so aborting here leaves no
        // partial approval and the draft can be approved again.
        return postPage(env, session, id,
          { error: "TikTok: " + (error instanceof Error ? error.message : String(error)) +
            " Nothing was approved for any platform." }, 409);
      }
    }
    // A standalone TikTok inbox record can leave Drafts after the transfer
    // result is recorded. Enabled siblings keep their own approval state
    // even when the owner chose to send only to TikTok on this submission.
    if (ttPlan?.ok && ttPlan.mode === "inbox" && !facebook && !blueskySelected && !instagramSelected && !threadsSelected)
      await markTikTokInboxApproved(env.DB, id, current.updated_at);
    // Instagram is queued, not sent: cron publishes it at the approved time.
    // Queued before the Facebook/Bluesky claim, fenced on the same saved version.
    if (instagramSelected) {
      try {
        const job = await queueInstagramOnApproval(env, id, current.updated_at, when ?? new Date(), session.login);
        outcomes.push({ ok: true, text: `Instagram: approved, posts ${when ? "at " + formatLocal(new Date(job.due_at), env.TIMEZONE) : "within a few minutes"}. Its progress shows in the Instagram card.` });
      } catch (error) {
        outcomes.push({ ok: false, text: "Instagram: " + (error instanceof Error ? error.message : String(error)) });
      }
    }
    if (threadsSelected) {
      try {
        const job = await queueThreadsOnApproval(env, id, current.updated_at, when ?? new Date(), session.login, expectedThreadsAccount, threadsPhotoDigests);
        outcomes.push({ ok: true, text: `Threads: approved, posts ${when ? "at " + formatLocal(new Date(job.due_at), env.TIMEZONE) : "within a few minutes"}. Its progress shows in the Threads card.` });
      } catch (error) {
        outcomes.push({ ok: false, text: "Threads: " + (error instanceof Error ? error.message : String(error)) });
      }
    }
    if (facebook || bluesky) {
      try {
        const result = await approveAndPublish(env, id, {
          message, scheduledAt: when, actor: session.login,
          facebookEnabled: facebook, bluesky, expectedUpdatedAt: current.updated_at,
        });
        const moved = decision.movedFrom && when
          ? ` Moved from ${formatLocal(decision.movedFrom, env.TIMEZONE)} because that time was too close, as you allowed.` : "";
        if (moved) await audit(env.DB, session.login, "schedule-rolled-over", id,
          `${decision.movedFrom!.toISOString()} -> ${when!.toISOString()}`).catch(() => undefined);
        const names = [facebook ? "Facebook" : "", bluesky ? "Bluesky" : ""].filter(Boolean).join(" and ");
        outcomes.push(result.status === "failed"
          ? { ok: false, text: `${names}: a selected target failed. Review the target-specific error below.${moved}` }
          : { ok: true, text: (result.status === "scheduled" ? `${names}: scheduled for ${whenText(env, result)}.` : `${names}: approved. Review each target status below.`) + moved });
      } catch (error) {
        outcomes.push({ ok: false, text: (facebook ? "Facebook" : "Bluesky") + ": " + (error instanceof Error ? error.message : String(error)) });
      }
    }
    const text = outcomes.map((o) => o.text).join(" ");
    if (outcomes.every((o) => o.ok)) return postPage(env, session, id, { notice: text });
    return postPage(env, session, id, { error: text }, outcomes.some((o) => o.ok) ? 200 : 502);
  } catch (e) {
    return postPage(env, session, id, { error: e instanceof Error ? e.message : String(e) }, 409);
  }
}

/** Signed-in video preview with HTTP byte ranges for native playback. */
async function videoProxy(req: Request, env: Env, id: string, target: string): Promise<Response> {
  const p = await getPost(env.DB,id);
  const reference = target === "facebook" ? p?.video : target==="tiktok" ? (p?tiktokMedia(p).video:null) : target==="instagram" ? p?.instagram?.video : (p?.bluesky ?? p?.bluesky_paused)?.video?.url;
  if (!reference) return new Response("Not found",{status:404});
  try {
    const bytes = await fetchVideo(env,reference);
    const range = req.headers.get("range");
    const headers = new Headers({"Content-Type":"video/mp4","Accept-Ranges":"bytes",
      "Cache-Control":"private, max-age=300","X-Content-Type-Options":"nosniff"});
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!match) return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+bytes.length}});
      const start=Number(match[1]), end=match[2]?Math.min(Number(match[2]),bytes.length-1):bytes.length-1;
      if (start>=bytes.length || end<start)
        return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+bytes.length}});
      headers.set("Content-Range","bytes "+start+"-"+end+"/"+bytes.length);
      headers.set("Content-Length",String(end-start+1));
      return new Response(bytes.slice(start,end+1),{status:206,headers});
    }
    headers.set("Content-Length",String(bytes.length));
    return new Response(bytes,{headers});
  } catch(error) {
    return new Response(error instanceof Error ? error.message : "Could not load video",{status:502});
  }
}

/** Private download of the original MP4 for manual Instagram Reels.
 * No transcoding or posting. The user must verify actual codec, dimensions and duration.
 */
async function instagramVideo(env: Env,id:string):Promise<Response> {
  const p=await getPost(env.DB,id);
  if(!p?.instagram?.video)return new Response("Not found",{status:404});
  try {
    const bytes=await fetchVideo(env,p.instagram.video);
    return new Response(bytes,{headers:{"Content-Type":"video/mp4",
      "Content-Length":String(bytes.byteLength),
      "Content-Disposition":'attachment; filename="instagram-'+id+'-reel.mp4"',
      "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
  }catch(error){
    return new Response(error instanceof Error?error.message:"Could not prepare Instagram video",
      {status:502,headers:{"Cache-Control":"no-store"}});
  }
}

/** The finished Instagram JPEG for one saved photo, rendered on the server
 * from the saved frame and crop/pad settings. Signed-in editors only.
 * Sends nothing to Instagram. */
async function instagramPhoto(env: Env, id: string, n: number): Promise<Response> {
  const p = await getPost(env.DB, id);
  const item = p?.instagram?.items[n];
  if (!p?.instagram || !item) return new Response("Not found", { status: 404 });
  if (!env.IMAGES) return new Response("Image renderer unavailable", { status: 503 });
  try {
    const img = await fetchImage(env, item.url);
    const jpeg = await renderInstagram(env.IMAGES, new Uint8Array(img.bytes), p.instagram.frame, item);
    return new Response(jpeg, { headers: {
      "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `inline; filename="instagram-${id}-${n + 1}.jpg"`,
    } });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Could not render the photo", { status: 502 });
  }
}

async function mediaProxy(
  env: Env, id: string, n: number, thumbnail: boolean, platform: string | null, version: string | null,
): Promise<Response> {
  const p = await getPost(env.DB, id);
  const url = platform==="pool"?(p?postPhotos(p)[n]:null):
    platform==="instagram"?p?.instagram?.items[n]?.url:
    platform==="tiktok"?(p?tiktokMedia(p).images[n]:null):
    platform==="bluesky"?(p?.bluesky ?? p?.bluesky_paused)?.images[n]?.url:
    platform==="facebook"?p?.images[n]:
    p?.images[n] ?? p?.bluesky?.images[n]?.url ?? (p?tiktokMedia(p).images[n]:null);
  // A versioned URL only identifies the image currently attached to this slot.
  if (!url || (version !== null && version !== imageVersion(url))) {
    return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const headers = {
    "Cache-Control": "private, no-store",
    "Vary": "Cookie",
    "X-Content-Type-Options": "nosniff",
  };
  const original = () => redirect(imagePreviewUrl(id, n, url, platform));
  if (thumbnail && !env.IMAGES) return original();
  try {
    const img = await openImageStream(env, url);
    if (thumbnail && env.IMAGES) {
      try {
        const reduced = await env.IMAGES.input(img.body)
          .transform({ width: 112, height: 112, fit: "scale-down" })
          .output({ format: "image/webp", quality: 58, anim: false });
        const response = await reduced.response();
        if (response.ok && response.body) {
          return new Response(response.body, { headers: { ...headers, "Content-Type": "image/webp" } });
        }
        await response.body?.cancel().catch(() => undefined);
      } catch {
        // On transform exhaustion or failure, serve the original through the
        // same authenticated route. Do not cache the redirect as a thumbnail.
      }
      await img.body.cancel().catch(() => undefined);
      return original();
    }
    return new Response(img.body, { headers: { ...headers, "Content-Type": img.type } });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Could not load image", { status: 502, headers });
  }
}
