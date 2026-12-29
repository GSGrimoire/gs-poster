# Send images and videos from Claude or ChatGPT to GS Poster

The GS Poster remote Model Context Protocol (MCP) connection supports private media intake. There is no need to commit social-media images or videos to a GitHub repository.

## What the connector can and cannot see

The connector does **not** automatically receive the binary bytes of every image or video attached to a Claude or ChatGPT conversation. Access depends on which file tools the chat application exposes to the assistant. Never assume that seeing the image in a model conversation means the remote MCP server can read the file.

Four transfer paths are documented below. Which paths are usable depends on the assistant's access to original file bytes and the selected upload mechanism.

### A. Direct transfer when the assistant has file-system or code-execution access

1. In Codex, Claude Code or another file-capable environment that can send the source file to GS Poster, ask for `request_upload` with the image or video filename. For multiple files, call `request_uploads` once with filenames in the intended order.
2. The tool returns a short-lived `upload_url`, one-time `upload://` reference and a suggested `curl -T` command.
3. Use the environment's file tool to upload the actual bytes, not a text transcript or a rendered description. Example:

   ```sh
   curl --fail-with-body --silent --show-error --upload-file "/path/to/my-image.png" "<one-time upload_url>"
   ```

4. Call `check_upload` using the private reference, or `check_uploads` with the ordered batch. Each file must return `ready: true` before you use it in a post.
5. Use the ready references with `draft_post` or `update_draft`, along with the intended platforms and caption. TikTok-only drafts use `facebook_enabled: false` and `tiktok_enabled: true`.
6. Return the draft's `review_url` for inspection. **Never automatically publish.** TikTok transfers require a separate editor action on the GS Poster review page.

A failed or ambiguous upload must not be assumed complete. Check the status first and request a fresh link if the original has been consumed. For this direct one-time upload mechanism, the current limits in `src/upload.ts` are 10 MiB per image and 50,000,000 bytes per MP4 video. The separate GitHub staging importer in path D has a lower MP4 limit of 20,000,000 bytes (`src/github-staging.ts`). Neither limit overrides a destination platform's own delivery restrictions.

### B. Browser handoff when the chat client cannot read the attachment bytes

**Prefer the existing draft editor if a draft already exists.** Open its GS Poster review page and use **Add video** or **Add photos**. Choose the actual file from the browser, select destinations, then **Upload and attach**. This keeps the transfer and draft attachment in one signed-in page, so there is no need to create separate expiring chat upload links, copy private references, or return to the chat for a second action. The draft remains unapproved. If the media is over the platform's delivery limit, use a compliant smaller social teaser and reserve the full music video for YouTube Studio.

The separate one-time upload pages below are for assistants that need to transfer files before any draft exists, or when the signed-in draft editor is not available. Do not default to them for an existing draft.

This works in Claude's web chat, ChatGPT, and on mobile without depending on model file tooling:

1. Ask your assistant to call `request_upload` for the file.
2. The response contains `upload_page_url`. Open it before its 10-minute expiry.
3. Select the file (or drag and drop) and choose **Upload privately**.
4. The page confirms upload and shows the private `upload://` reference. Return to the chat and say: *"I've uploaded that file. Check it and use it in my GS Poster draft."*
5. The assistant calls `check_upload` and then `draft_post` or `update_draft`.

This involves an explicit file selection in your browser, but requires **no GitHub staging, no command line, and no public media URL**.

### C. ChatGPT attachments (native)

In ChatGPT, attach the files and ask for `import_chatgpt_files`. On clients that support file transfer, ChatGPT provides temporary file inputs and GS Poster copies the bytes to private R2. Native import supports images up to 10 MiB and MP4 up to 20,000,000 bytes. Live acceptance is tracked in [issue #32](https://github.com/GSGrimoire/gs-poster/issues/32).

If the import stops, retain completed references and check any recoverable reference before retrying. Report the `stopped_code` and `stopped_at_index` when available. They identify the failure stage and the file's position in the batch. Keep temporary download URLs and file IDs out of reports. If ChatGPT blocks file sharing or the client cannot provide the bytes, use the signed-in flow in path B. Use path A for files created in or explicitly supplied to a coding environment for direct transfer.

### D. Claude cloud sessions (claude.ai with code tools)

**Why path A does not work here:** a Claude cloud session cannot reach `gs-poster.goofyspook.workers.dev`; its network allowlist refuses the connection (verified 30 October 2026). It can, however, call the GitHub API for repositories attached to the session. So Claude uses the private staging repository and `import_github_blob`, with the real file bytes read from disk by the shell.

- **Staging repository:** `GSGrimoire/GSGrimoire-gs-poster-media-staging` (private). This is the same repository named in the Worker secret `GITHUB_STAGING_REPO`; `check_setup` reports it reachable and private.
- **Access prerequisite:** the 30 October report that Claude's GitHub App could not access the staging repository is historical. On 17 November, the owner recorded in the existing Asana media-intake task that the Claude GitHub App could see and write to this private repository. Recheck repository access in the actual Claude session before using this path; do not request permission changes solely on the basis of the older report. No live seven-image carousel plus MP4 acceptance has yet been recorded for issue #50.
- **Import limits:** `src/github-staging.ts` currently accepts at most 10 MiB per image and 20,000,000 bytes per MP4. For a larger video, use the supported direct/browser upload path if available and within its separate limit, or prepare a compliant smaller file. Do not assume the staging importer shares the 50,000,000-byte direct-upload limit.
- **Per release, in a Claude session:**
  1. Attach the staging repository with push access.
  2. The session's proxy refuses GitHub's REST `create_blob` endpoint (HTTP 403, verified 30 Oct), but it allows `git push`. So commit the files to a throwaway branch and push; git's blob SHA is exactly GitHub's blob SHA. In the shell (never type the bytes):

     ```sh
     git init -q staging && cd staging
     # Copy the actual original media for this release; uncomment only files that exist:
     # cp /path/to/slides/*.png .
     # cp "/path/to/reel.mp4" .
     staged=0
     for f in ./*.png ./*.mp4; do
       [ -f "$f" ] || continue
       git add -- "$f"
       staged=1
     done
     if [ "$staged" -eq 0 ]; then
       printf '%s\n' 'No PNG or MP4 files to stage; stop before commit.' >&2
       exit 1
     fi
     if git diff --cached --quiet; then
       printf '%s\n' 'No changed media files staged; stop before commit.' >&2
       exit 1
     fi
     git commit -q -m "media: <release>"
     git push https://github.com/GSGrimoire/GSGrimoire-gs-poster-media-staging HEAD:refs/heads/media/<release-slug>
     for f in *.png *.mp4; do
       [ -f "$f" ] || continue
       printf '%s ' "$f"
       git hash-object "$f"
       sha256sum "$f"
     done
     ```

     Some historical Claude proxy runs printed "push negotiation failed; proceeding anyway" even when a push later succeeded. **Do not assume this warning is harmless or proof of success.** Verify the remote branch contains the expected commit, filenames and blob SHAs before import. When the Claude session can download a blob independently, compare the downloaded bytes with the original local SHA-256 as additional evidence; do not assume the proxy makes this readback available. A 4.4 MB PNG was tested on 30 October with matching original/readback SHA-256; this does not establish acceptance for a new release, a carousel, or an MP4.
  3. Record the SHA-256 of every original local PNG and MP4 and verify the pushed commit, filename and Git blob SHA. Downloading and hashing the remote blob separately is useful additional evidence when permitted, **not a prerequisite**: `import_github_blob` downloads the selected blob and the Worker compares its SHA-256 to the supplied original `expected_sha256`, refusing a mismatch. Always supply the original local digest, never one calculated solely from a downloaded copy. If the original digest or the remote commit/blob identity cannot be checked, or the importer rejects the file, stop and report the transfer as unverified.
  4. Call `import_github_blob` per file with the exact filename, remote blob SHA and independently recorded original `expected_sha256`, in order. Include a reel MP4 only when the staging-import size limit permits it.
  5. Call `check_uploads` with all references in order; use only `ready: true` files. Verify attached draft media count and order against the source manifest, with the video separately accounted for.
  6. `draft_post` or `update_draft` and return the unapproved review page. Never publish; Gus approves.
- **Branch clean-up and retention:** the historical Claude proxy also refused branch deletion. After `check_uploads` verifies readiness and the draft attachments have been checked, an authorized repository maintainer may delete the temporary `media/...` branch using an approved route. This removes a branch reference, not necessarily every retained copy or historical Git object. Deleting or recreating a staging repository is destructive and does **not** establish complete erasure of cached, backed-up or otherwise retained data. Apply the relevant GitHub and Cloudflare storage-retention policies; never treat cleanup as proof of privacy or original-file hash acceptance.
- Already-public art (the image library) may still be drafted by its raw URL. Do not put unreleased slides in the public library just to reach GS Poster.

## Composer recommendations for Claude

When creating a GS Grimoire product, image carousel, or reel:

- Decide the media order first, and use the uploaded reference for each individual image. A 4-image Bluesky post needs an alternative description for each image.
- Create a descriptive draft caption consistent with GS Grimoire's house rules.
- For Facebook/Bluesky, use their respective options in `draft_post`.
- For TikTok-only drafts, set `tiktok_enabled: true` and `facebook_enabled: false`. Set tiktok_mode inbox (default, sent on PIN approval, finished in the app) or direct (PIN approval queues a private Direct Post for publish_at, flipped to Everyone in TikTok afterwards because the app is unaudited).
- The scheduled time is the Direct Post release time when tiktok_mode is direct, after PIN approval queues it. In inbox mode the time is only a planner time: the transfer sends on PIN approval and publication is finished in the TikTok app.
- If the assistant lacks file byte access, report that limitation and provide the short-lived upload page instead of promising an automatic transfer.
- Media URLs and references may contain sensitive, temporary credentials. Do not display, log or forward the one-time `upload_url` beyond the editor's private conversation.

## Useful prompt for Claude

> Prepare a GS Poster draft for this GS Grimoire release with the attached images in order. Use the GS Poster connection. If your coding or file tools can access the files, request upload links and transfer the original files to private GS Poster storage, then verify each upload. Otherwise, give me the secure upload pages so I can transfer them directly without GitHub. Once the files are stored, create the draft for my selected platforms and return the review link. Never publish without my approval.

## Security

- OAuth authentication is required to create and check upload links. Only the editor's original account can check readiness.
- The browser upload link contains a high-entropy bearer credential. It expires after 10 minutes and is consumed by one successful upload. Do not share it publicly.
- A secure Content Security Policy limits the browser handoff to same-origin scripts. Responses use `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
- Bytes are checked for accepted signatures, maximum size, quota and expiration, then written to private Cloudflare R2.
- Uploaded media is retained under the existing 45-day lifecycle; it is not automatically published.
- GS Poster deliberately does not expose a Model Context Protocol tool that directly publishes content.

## After deployment

The remote MCP connector may require a refresh or reconnection in Claude or ChatGPT to discover the new `check_upload` tool, the `upload_page_url` result and the TikTok draft option.
