# GS Poster

GS Poster prepares Facebook and Bluesky posts for GS Grimoire. Claude, ChatGPT and other authorized MCP clients can create drafts, but each target still requires approval on the site with GitHub sign-in and the approval PIN before it can go out.

One Cloudflare Worker (free plan) does three jobs:

- **MCP server** at `/mcp`. Claude or ChatGPT connects to it as a custom connector and gets tools to draft, revise, list and delete drafts, and read the Page. **There is no publish tool.**
- **Platform-specific composer and review**. Independent Facebook, TikTok and Bluesky media selections and captions, per-target image counts and side-by-side desktop previews. See [platform composer design](./docs/PLATFORM_SPECIFIC_COMPOSER_2026-10-29.md) for the legacy fallback and current limitations.
- **Chat carousel intake**. The MCP connector also supports `request_uploads` for up to 35 ordered files, `check_uploads` to verify multiple private media references, and a separate TikTok caption for hashtags and platform-specific copy. These tools do not automatically receive ChatGPT attachment bytes.
- **Community expansion research**. Read [BACKLOG.md](./BACKLOG.md), [Reddit publishing](./docs/REDDIT_PUBLISHING_RESEARCH_2026-10-29.md), [Facebook Groups](./docs/FACEBOOK_GROUPS_RESEARCH_2026-10-29.md), and [ChatGPT intake architecture](./docs/CHATGPT_MEDIA_INTAKE_2026-10-29.md). No Reddit or Group automatic publishing is enabled.
- **Private GitHub blob bridge (optional)**. An authenticated chat client can import an uncommitted binary blob from one configured private staging repository into the Worker's private media storage using `import_github_blob`. It validates media type, size and optional SHA-256 before returning an `upload://` reference. This is **not** proof of native ChatGPT attachment-byte transfer, and does not publish. See [private GitHub blob bridge](./docs/GITHUB_BLOB_BRIDGE_2026-10-30.md).
- **Chat media handoff**. The connector creates one-time private media upload pages for Claude and ChatGPT. An editor can open the upload page and select media directly, or an assistant with actual file-byte access can PUT the original image or MP4. Use `check_upload` to confirm storage and `draft_post` to save the content. TikTok-only drafts are supported. **No public GitHub file staging is needed.** See [CHAT_MEDIA_WORKFLOW.md](./CHAT_MEDIA_WORKFLOW.md).
- **Approval site** at `/`. Gus signs in with GitHub, chooses Facebook, Bluesky or both, edits platform captions, image alternative text and publish time, and approves with a PIN. Facebook uses Meta scheduling. Bluesky uses an approved queue served by the Worker's cron trigger.
- **OAuth server**. Connecting an assistant requires Gus's GitHub sign-in plus a consent click.

## Public information and TikTok preparation

GS Poster exposes public product and legal information for external platform review:

- [About](https://gs-poster.goofyspook.workers.dev/about)
- [Terms of Service](https://gs-poster.goofyspook.workers.dev/terms)
- [Privacy Policy](https://gs-poster.goofyspook.workers.dev/privacy)
- Reserved Login Kit callback: `https://gs-poster.goofyspook.workers.dev/tiktok/callback`

TikTok Login Kit and manual inbox uploads are implemented, with optional private-only Direct Post tests for videos and photo carousels. TikTok does not follow GS Poster's calendar automatically. All TikTok transfers require explicit approval PIN and only granted TikTok permissions are used. Photos and direct-post videos require URL-prefix verification for short-lived public media links. See [TIKTOK_SETUP.md](./TIKTOK_SETUP.md) and [TIKTOK_APP_REVIEW.md](./TIKTOK_APP_REVIEW.md) for configuration and app-review limitations.

## Who can do what

| | Connected AI assistant (MCP) | Gus (approval site) |
|---|---|---|
| Draft, revise, delete drafts | yes | edit before approving |
| Read Page posts and the schedule | yes | in Business Suite |
| Publish or schedule | **no** | yes, with PIN |
| Open a post in X's composer | no | yes, no PIN: it sends nothing and Gus presses Post in X |
| Cancel a scheduled post | no | yes, with PIN |
| See Facebook or Bluesky credentials | no | only in the Cloudflare dashboard |

Guards on the approval side: GitHub sign-in limited to `ALLOWED_GITHUB_LOGINS`, a PIN only Gus knows (5 wrong tries lock approvals for an hour), CSRF tokens and same-origin checks, and an atomic draft → publishing step so a double tap cannot post twice. Every action is logged in the Activity list.

Assistant-created drafts must pass the house rules from the release-schedule skill (no em dashes, no prices, no tool names, current tier names). See `src/validate.ts`. On the approval page those rules show as warnings Gus can override.

## Setup

You only do this once. Roughly 20 minutes, plus the Meta part.

### 1. Cloudflare
1. In [dash.cloudflare.com](https://dash.cloudflare.com), open **Workers & Pages** once so the account picks a `workers.dev` subdomain.
2. **My Profile → API Tokens → Create Token**. Use the **Edit Cloudflare Workers** template, then **+ Add more**: *Account · D1 · Edit*. Under Account Resources choose your account. Create it and copy the token.

### 2. GitHub repo (this one)
1. **Settings → Secrets and variables → Actions → New repository secret**: `CLOUDFLARE_API_TOKEN` = the token from step 1.2.
2. **Actions → Deploy → Run workflow**. The run summary shows the site URL, e.g. `https://gs-poster.<you>.workers.dev`.

### 3. GitHub sign-in app
[github.com/settings/developers](https://github.com/settings/developers) → **OAuth Apps → New OAuth App**
- Application name: `GS Poster`
- Homepage URL: the site URL
- Authorization callback URL: the site URL + `/callback`

Create it, then **Generate a new client secret**. Keep the Client ID and the secret for the next step.

### 4. Worker secrets
In [dash.cloudflare.com](https://dash.cloudflare.com): left sidebar **Compute (Workers) → Workers & Pages** → click **gs-poster** → **Settings** tab → **Variables and Secrets** → **+ Add**. Set Type to **Secret**, enter the name exactly, paste the value, then **Deploy**. These go in Cloudflare, not in GitHub's repo secrets (only `CLOUDFLARE_API_TOKEN` lives there).

| Name | Value |
|---|---|
| `GITHUB_CLIENT_ID` | from step 3 |
| `GITHUB_CLIENT_SECRET` | from step 3 |
| `APPROVE_PIN` | a PIN of 6 or more digits that only you know |
| `FB_PAGE_ID` | the GS Grimoire Page ID |
| `FB_PAGE_TOKEN` | a long-lived Page access token (below) |
| `IG_USER_ID` | optional: the numeric Instagram professional-account ID (section 5b). Until it is set, Instagram stays a manual download |
| `FB_APP_SECRET` | optional, recommended: your Meta app's secret, if you turn on "Require app secret" |
| `BSKY_HANDLE` | Bluesky account handle for the account GS Poster should post as |
| `BSKY_APP_PASSWORD` | a Bluesky **app password**, not your main account password, generated in Bluesky settings |
| `GITHUB_READ_TOKEN` | optional: fine-grained token, *Contents: read* only, for images in private repos |
| `GITHUB_STAGING_REPO` | optional: exact dedicated **private** `owner/repo` permitted for `import_github_blob`, e.g. `GSGrimoire/GSGrimoire-gs-poster-media-staging` |

`COOKIE_SECRET` is created automatically on the first deploy. Never put any of these in the repo or in a chat.

### 5. Meta (Facebook)
In your Meta app (Development mode is fine, since only your own Page is used):
- Permissions for the poster's token: `pages_manage_posts`, `pages_read_engagement`, `pages_show_list` (plus the Instagram permissions in 5b).
- Get a long-lived user token, then read `/me/accounts`. The Page token it returns does not expire on a timer. It stops working if you change your Facebook password or lose admin on the Page.
- Keep the analytics dashboard on a **separate, read-only** token.
- Recommended: turn on **Require app secret** in the app's advanced settings and add `FB_APP_SECRET` above. A leaked token alone is then useless.

### 5b. Instagram (feed carousels and Reels)
GS Poster posts to Instagram through the linked Facebook Page. Only a PIN-approved job can publish, and only from the Worker's cron.

1. **Account:** `@gs_grimoire` must be a professional (Creator or Business) account and linked to the Facebook Page (Page settings, Linked accounts, Instagram).
2. **Meta app permissions:** in the GS Poster Meta app, add the Instagram use case with *API setup with Facebook login* and the permissions `instagram_basic` and `instagram_content_publish`. Development mode is enough for your own account. If the Page sits in a business portfolio, also add `business_management` (and `ads_management` and `ads_read` if Meta asks).
3. **New Page token:** in Graph API Explorer, generate a user token with the three Facebook permissions above plus the Instagram ones, tick both the Page and the Instagram account in the pop-up, extend the token, then read `me/accounts` and copy the Page's `access_token`. Replace `FB_PAGE_TOKEN` with it. Read `<page id>?fields=instagram_business_account` for the account ID.
4. **Secret:** add `IG_USER_ID` (the numeric ID, not the username) as a Worker secret. Never paste tokens into chat.
5. **Check:** run **check_setup**. A good result shows `instagram: ok` with `username: gs_grimoire`.

**What it posts:** one photo, a carousel of up to 10 photos (each cropped or padded to one frame: 4:5, 1:1 or 1.91:1) or one Reel (a vertical MP4, 9:16, H.264 with AAC audio, GS Poster does not transcode). Captions are up to 2,200 characters with **at most 5 hashtags** (house rule; Meta allows 30) and 20 @ tags. Links are not clickable.

**How it is released:** the draft's Instagram card is saved without a PIN. Ticking Instagram, ticking the consent box and approving with the PIN freezes the caption and media into one job. Cron claims one job at a time, builds the media containers, waits for Meta to process them, then publishes once. Meta fetches media through hashed links that last six hours and only work while the job is active. A Reel that is still processing after two hours is stopped without posting.

**Failures:** the final publish call sits behind a one-way barrier. If its result is unclear, GS Poster never resends. Check `@gs_grimoire`, then close the job with the PIN and "I checked Instagram". Retry and cancel also need the PIN. If Meta refuses the first post with an authorization message, clear *Page Publishing Authorization* on the Page and retry.

### 6. Bluesky setup

1. Create a Bluesky app password in your Bluesky account settings, then add `BSKY_HANDLE` and `BSKY_APP_PASSWORD` to **Cloudflare Worker Secrets**, not GitHub. Do not enter the app password into draft text, logs or chat.
2. The Worker configuration includes an `IMAGES` binding for Cloudflare Images, which converts each selected GitHub image to WebP, strips its original metadata and reduces it until the upload is below 1,950,000 bytes. The Cloudflare Images Free plan includes a monthly transformation allowance. The binding must be active at deployment.
3. The configuration schedules a Worker cron trigger every minute. Bluesky has no native scheduled-post endpoint: only previously approved and still-scheduled Bluesky targets can be picked up by this trigger. Actual dispatch timing depends on Cloudflare cron execution.
4. Each Bluesky target gets its own caption (up to 300 grapheme characters), up to four image URLs and **explicit alternative text per image**. Draft authors must write the alternative text from the original image descriptions. The current GitHub image repository does not expose separate description metadata, so GS Poster does not automatically invent descriptions from filenames.
5. The optional free Patreon post card needs a Patreon `/posts/` URL, title and description. With no images, the card is on the post itself. With images, Bluesky's embed limitation requires a second, threaded reply carrying the card.

**Publishing safeguards:** Adding a Bluesky target does not add an MCP publishing tool. Only approval with the existing PIN changes a target to publishable. A Bluesky publish failure remains visible on the review page and can be retried there with the PIN; it never causes Facebook to be posted a second time. For a two-post gallery-and-card thread, deterministic Bluesky record keys guard against duplicates if a network response is lost.

### 7. Connect an assistant
1. Open the site URL and sign in with GitHub once.
2. For Claude: claude.ai → **Settings → Connectors → Add custom connector**, URL = site URL + `/mcp`. For ChatGPT: add a custom MCP server using the same URL in ChatGPT's plugin settings. Sign in with GitHub and choose **Allow**. Reconnect existing clients after a server update if you want the newly saved OAuth client name on future draft and audit records.
3. Ask either assistant to run **check_setup**. It reports anything missing and whether the Page token works.

## Day to day
1. After a Release Schedule session, Claude or ChatGPT drafts posts for Facebook, Bluesky or both. GS Poster records the name of the connected OAuth client alongside the authorized GitHub account for newly connected sessions.
2. You open the site (it works on a phone), check each draft, edit if needed, enter the PIN and approve. Or reject it with a note. Claude sees the note and revises.
3. The approval site's planner has **Week** and **Month** views in Copenhagen time. Week shows Sunday through Saturday with a live current-time line on today's column, half-hour scheduling slots and drag-to-reschedule for eligible posts. Hover over posts for details or click to review or edit pending captions. Moving an approved schedule requires the PIN and verifies Facebook's updated time; no post is recreated. Times less than 12 minutes away or in the past are unavailable. Month shows all posts in each displayed date, including photo thumbnails, status and platform icons, without time slots. Busy months use clearly labelled pages of up to 750 posts; a day can continue on a subsequent page rather than silently truncating. In Month, click a post to review it; click a day (or select "Plan this day") to open its Week view for precise time-slot planning. Drag an eligible draft or pending scheduled post to another date, or use the accessible Move button on mobile and keyboard. The existing Copenhagen clock time is preserved, and a dialog lets you adjust it. Unscheduled drafts suggest noon but require explicit time confirmation. Every move requires the approval PIN and an optimistic version check; a drag alone never approves or publishes a post. Unscheduled drafts appear under their creation date and are labelled as such. Facebook publishes at the set time; GS Poster publishes approved Bluesky targets through Cloudflare's scheduled trigger. You can cancel queued targets from the review site.

Images come from GitHub: the image library's `raw.githubusercontent.com` links, or files in a private repo (needs `GITHUB_READ_TOKEN`). JPG, PNG or GIF up to 10 MB each. Facebook drafts may contain up to **80 photos**. Bluesky supports up to four gallery images with reviewed alternative text; Bluesky images are converted and resized under the 2 MB upload cap.

### Facebook large image posts

Facebook posts with **11 to 80 images** use a durable queue instead of uploading everything in one request. Once approved with the existing PIN, GS Poster uploads **up to eight photos per cron invocation**, preserving their original order and saving each uploaded media ID in the database before moving to the next one. This avoids the Cloudflare Free plan's 50 external-request limit, but 80 images can require ten scheduled runs and several minutes. Scheduled bulk posts therefore need **at least 30 minutes of lead time** when approved; all uploads must complete before the final Facebook scheduling call. Posts without a time go out after the batch queue completes, not immediately after approval.

The review page displays how many images were uploaded. If an upload fails before the feed is created, the existing GitHub sign-in and approval PIN can resume the remaining images. **GS Poster will not automatically retry an ambiguous final Facebook feed submission**, because Meta may have already published it despite a lost response. A human must reconcile that situation on Facebook; otherwise a duplicate is possible.

**Important:** 80 images is a configurable application-side target, **not a verified official Meta per-post limit**. If Meta rejects 80 attachments to one feed post, the queue will report an error. In that case the product needs either a lower cap or a supported album-based publishing strategy. The initial library draft check only downloads the first eight URLs; later images are verified as they are uploaded.

### Initial Bluesky video support

**Provider-specific video limits:** private R2 storage, TikTok and Bluesky source handling accept MP4 files up to 50,000,000 bytes. Facebook's existing direct video endpoint has a stricter **20,000,000-byte limit**. GS Poster rejects larger Facebook videos before any PIN approval or mixed-target send, and rejects a failed Facebook retry before reclaiming it. For Facebook, use a smaller file or deselect Facebook. Uploading a 40 MB private video is not a promise that every provider can publish it.

Bluesky supports one video in a post. The service announced support for videos up to 10 minutes and 300 MB in August 2026, but this initial Worker implementation is deliberately narrower: it accepts **one GitHub-hosted or privately uploaded MP4 of up to 50 MB**, with a required accessibility description. The video and an image gallery are mutually exclusive. When a free Patreon card is selected alongside a video, the card is published as a threaded reply.

This first implementation uploads the MP4 directly to the Bluesky personal data server, then posts the video reference; **Bluesky may show the video as unavailable briefly while it processes**. It does not yet provide 300 MB transfers, automatic transcoding, pre-publication video processing, captions/subtitles, or automatic duration validation. Large-video support should use a streaming ingest service and `video.bsky.app` processing jobs with durable status tracking. A verified Bluesky account email is required to post videos.

Do not test with a live social account until the branch is independently reviewed and the service credentials are configured in Cloudflare. No new approval-free publishing tool is added.

## Who reviews changes
Whoever can change this code controls what the server does, so changes go through a second pair of eyes. As in gs-scribe, Gus does not review code: Claude works on a branch and opens a pull request, ChatGPT reviews it against the checklist in `CLAUDE.md` and merges, and merging to `main` deploys. Claude never pushes to `main` or merges its own pull requests.

This is a working agreement between the two assistants. GitHub only enforces review rules on private repos on paid plans, so nothing technically stops a direct push. The approval PIN still guards every post at runtime.

## Development
```
npm ci
npm run check      # typecheck + tests
npm run dev        # local server; put test values in .dev.vars
```
Not built yet: video posts (the Day 1 reveal with music needs Facebook's resumable video upload).
