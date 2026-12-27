# Apply manual media download handoff (#137)

Runtime change is specified in the PR body and in `docs/x-share-with-media-downloads.ts.txt` (complete intended `src/x-share.ts`). After restoring any accidental placeholder, replace `src/x-share.ts` with that file, update tests as described in the PR, then run `npm run check` and Wrangler dry-run.

## What the change does

- Adds `xMediaHandoff(post)` returning labelled download groups (Facebook / Bluesky / TikTok / Instagram photos or video).
- Renders download links in the X card beside Open in X.
- Keeps the Web Intent free of media parameters.
- Shows the X card when media exists even if caption text is empty.
- Client script keeps the card visible when `[data-x-downloads]` is present.

## Security boundary

- Reuses existing signed-in same-origin `/media/` and `/video/` routes only.
- Never places private media references in the X composer URL.
- No X account integration, OAuth, or API calls.

## Native transfer (separate PR)

See `docs/x-native-media-transfer-plan.md` — OAuth + chunked media upload + POST /2/tweets. Not this PR.
