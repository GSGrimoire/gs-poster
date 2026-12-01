# Handoff, 1 December 2026: pre-publish check test coverage (issue #48)

**Session:** Claude-1 | Implementer. **Review depth: Mini review.** The change adds tests only. It touches no source, sign-in, PIN, CSRF, approval, publishing, upload, storage or MCP code.
**Branch:** `claude/funny-brahmagupta-sa745k`, based on `main` at `5a02d1f`.

## Triage of the open queue (all checked against live issues and pull requests)
- #13, #72, #88, #86, #98, #99, #101, #103, #112 and #94 already have open pull requests. They were not duplicated.
- #5 is deferred by the owner. #61, #32 and #46 are marked `needs-gus`.
- #107 to #111 are proposals, not authorisation to build.
- #48 is the only bounded, unclaimed item. Its comment says the panel is merged and only acceptance and adversarial coverage remain.

## What changed
`test/preflight.test.ts` gained seven tests for `src/preflight.ts`:
- a clean caption raises no warnings
- the TikTok 2 to 4 hashtag boundary (0, 1, 5 warn; 2, 3, 4 do not)
- URL fragments and HTML entities are not counted as hashtags
- the TikTok search phrase check is case-insensitive and uses the opening excerpt only
- prohibited hashtags match case-insensitively and not as substrings
- an empty caption is a note with a placeholder
- the ellipsis appears only when the caption is longer than the excerpt

## Not done (needs Full review or Gus)
- Bluesky-only pending-media approval guard (approval path)
- YouTube checks, deferred under #108
- Signed-in QA and real platform cut-off verification

## Checks
`npm run check` and the Wrangler dry-run results are in the pull request.
