# Manual media handoff to X

Priority: medium. Treat the bounded interface change below as Mini only while it reuses existing signed-in media routes and grants no new access.

X's [Post Web Intent](https://docs.x.com/x-for-websites/post-button/guides/web-intent) prefills text and links without an attachment parameter. Keep the existing composer link and add explicit download links for the saved photo gallery or video beside it. Label the source platform. The owner attaches the downloaded files and posts from X.

## Acceptance

- Reuse the existing signed-in same-origin photo and video routes. Never place private media references in the X composer URL or add an X account integration.
- Keep text-only drafts, composer-link encoding, first-open auditing and reopening behavior intact.
- Test the download controls on an authenticated draft and confirm the same media URL is unavailable to a signed-out request. Confirm the composer URL still contains only its supported parameters.
- Writable paths for the runtime follow-up: src/x-share.ts and test/x-share.test.ts. Run the full checks in a working environment before publishing a runtime branch.
