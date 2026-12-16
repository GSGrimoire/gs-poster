# Missing TikTok inbox videos after PIN approval

Priority: high (owner report, 12 December 2026). Runtime follow-up requires independent Full review. This planning change has no production effect.

## Evidence

Three recent TikTok-enabled video posts had recorded PIN approval, an existing TikTok publish identifier, an unconfirmed initialization result and no recorded provider status. This differs from the older CPU incident in #103, which recorded no transfer row. The persisted message does not establish whether the provider response lacked a usable upload destination or failed another initialization check. The existing publish identifiers must be used for status reconciliation. Do not retry approval or assume another platform's approval confirms TikTok delivery.

The approval handler currently reports a submitted transfer as already in the inbox. The [TikTok upload documentation](https://developers.tiktok.com/docs/en/content-posting-api-get-started-upload-content) describes asynchronous processing and a separate status check.

## Bounded change and acceptance

- Distinguish transfer initiation, confirmed inbox readiness, and uncertain outcomes in the editor and approval response.
- Distinguish missing and refused upload destinations without saving or displaying the signed destination or its token. Preserve the existing destination allowlist, provider identifier, approval guards and no-resend rule.
- Keep existing per-platform outcomes and add a real bundled workerd assertion with a mock provider that returns an unusable upload destination. Verify no video PUT occurs, no destination leaks, and a second approval sends nothing.
- Writable paths for the runtime follow-up: src/draft-editor.ts, src/tiktok-inbox.ts, src/web.ts, and test/one-pin-tiktok.test.ts.
- Run the full repository checks in a working environment and obtain an independent Full review before release. Separately verify an existing affected transfer using Refresh TikTok transfer status and its original identifier. No new send is needed for that check.
