# Native X media transfer (API) — plan only

Priority: medium–high (owner request 2026-12-27). Full review required before any OAuth or publish path. This document authorizes **no** code, credentials, or deployment.

## Why the Web Intent is not enough

X’s [Post Web Intent](https://docs.x.com/x-for-websites/post-button/guides/web-intent) accepts only `text`, `url`, `hashtags`, and `via`. There is **no attachment parameter**. Manual download + attach in X (PR #137 runtime) is the fee-free path that needs no X developer app.

## What “media straight in the X post” requires

Official X API v2 (docs checked 2026-12-27):

1. **OAuth 2.0 user context** for the posting account (GS Poster currently holds **no** X credentials).
2. **Media upload** via chunked endpoints:
   - `POST /2/media/upload/initialize`
   - `POST /2/media/upload/{id}/append` (≤ 8 MB per segment)
   - `POST /2/media/upload/{id}/finalize`
   - poll status when `processing_info` is present  
   Source: [Chunked Media Upload](https://docs.x.com/x-api/media/quickstart/media-upload-chunked).
3. **Create Post** with `media.media_ids` on `POST /2/tweets` (or current create-post path).  
   Source: [Create or Edit Post](https://docs.x.com/x-api/posts/create-post).

Limits (posting **user** entitlement, not API plan): up to 20 photos, or 1 GIF, or 1 video; default video ~20 min / 512 MB; Premium higher.

## Bounded product decisions (must be explicit before coding)

- **Auth:** X OAuth app + per-owner token storage (Worker secrets / D1), refresh, revoke. Mirror TikTok/Threads connect patterns; never put tokens in the browser.
- **Approval:** PIN-gated freeze of text + media list + account; one-way sending barrier; no silent retry on ambiguous results.
- **Scope:** photos and/or video already stored on the draft; no public arbitrary fetch of third-party URLs into X.
- **Fallback:** keep Web Intent + download handoff forever; API path is optional and disabled until credentials exist.
- **Compliance:** X developer terms, rate limits, media category (`tweet_image` / `tweet_video`), and owner account eligibility.
- **Tests:** mock upload+create; signed-out refusal; PIN fence; no media_id leakage in logs; composer intent unchanged.

## Out of scope for the first runtime PR

- Ads / amplify categories
- DMs
- Scheduling on X’s side (GS Poster cron may queue a Worker job at `publish_at` if we add it later)
- GrowFox multi-account productization

## Acceptance for a future implementer

- Green `npm run check` and Wrangler dry-run on the exact head
- Independent Full review (publishing, OAuth, private media)
- Owner genuine test only after deploy; no merge on plan alone

Writable paths (when authorized): new `src/x-api.ts` / `src/x-oauth.ts`, `src/x-publish.ts`, tests, connect UI. Do not weaken existing manual Open in X or download links.
