# Handoff, 1 December 2026: Instagram follow-ups (owner answers)

**Session:** Claude-1 | Implementer. **Review depth: Full review.** The hashtag cap is enforced when a draft is saved and when Instagram is approved, so a reviewer must look at both paths, not only the constant.
**Branch:** `claude/funny-brahmagupta-sa745k`, based on `main` at `5a02d1f`.

## Owner answers (Gus, 1 December 2026)
- #61: autosave works, Earliest valid time is fine, the TikTok inbox send worked.
- Wanted: autosave on the **New draft** page too (not done, see below).
- #46: drop and close. Closed as not planned.
- Instagram: **at most 5 hashtags**. README and Release Schedule skill updated.

## Changes in this branch
1. `INSTAGRAM_HASHTAG_MAX` is now 5 (`src/instagram.ts`). It applies to the editor save, the MCP `draft_post` and `update_draft` tools, the per-platform rules registry and the approval-time release plan. Meta's own limit of 30 is only a comment.
   - Existing drafts with 6 to 30 hashtags cannot be saved or approved for Instagram until trimmed. Instagram jobs that are already approved and queued are frozen and unaffected.
2. The editor's "photos are enlarged to fit and may look soft" warning now triggers above a 1.25 times enlargement, not 1.05. A 1024 px wide image in the 1080 px frame is 1.06 times, so every ChatGPT-sized photo kept a red line that could not be cleared. Test added.
3. README: new section 5b (Instagram setup, limits, release flow, failures) and the `IG_USER_ID` secret.
4. Tests: hashtag limit tests moved to 5.

## Finding: "Add all, in this order"
Reproduced in headless Chromium with a draft shaped like `p_mx272k9he8a5c0cdce` (7 photos on Facebook and TikTok, an empty Instagram card): Add all adds all 7, autosaves and clears "Instagram needs photos". The line that stayed was the soft-photo warning in item 2. At the time of the read the live draft still had `instagram.items = []`, so the click may also not have been saved; check after the next deploy.

## Not done (needs Full review or owner decision)
- **Instagram as a photo target in the uploader.** `attach-image` only offers Facebook, Bluesky and TikTok, so an Instagram-only draft has nowhere to put photos. Video already has an Instagram target. Touches upload and storage code, so Full review.
- **Autosave on the New draft page.** It creates the post on first save and needs a design for a draft that does not exist yet (duplicates on double click).
- **Bulk upload of 7.** Not reproduced. Candidates: Bluesky alt text is required per checked image, and the first failure stops the batch. Needs the exact on-screen error.
- **#32 native ChatGPT attachment transfer:** the ChatGPT host blocks the file reference. Not fixable from this repository.
- #99 (bind approved Instagram jobs to the account) is still unmerged while `IG_USER_ID` is live.
- The updated Release Schedule skill is outside this repository and has to be installed by Gus.

## Checks
`npm run check` (467 tests) passes.
