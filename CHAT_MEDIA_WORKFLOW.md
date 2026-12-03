# Send images and videos from Claude or ChatGPT to GS Poster

The GS Poster remote Model Context Protocol (MCP) connection supports private media intake. There is no need to commit social-media images or videos to a GitHub repository.

## What the connector can and cannot see

The connector does **not** automatically receive the binary bytes of every image or video attached to a Claude or ChatGPT conversation. Access depends on which file tools the chat application exposes to the assistant. Never assume that seeing the image in a model conversation means the remote MCP server can read the file.

Use the workflow that matches the client's file access.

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

A failed or ambiguous upload requires a status check before retrying. Request a fresh link if the original has expired or been consumed and the file is unready. Direct upload supports images up to 10 MiB and MP4 up to 50,000,000 bytes.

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
- **One-time owner step (blocking as of 30 Oct):** the Claude GitHub App must be allowed to see this repository. In GitHub: Settings, Applications, the Claude app, Configure, Repository access, add `GSGrimoire-gs-poster-media-staging`. Until then `add_repo` reports "you don't have access".
- **Per release, in a Claude session:**
  1. Attach the staging repository with push access.
  2. The session's proxy refuses GitHub's REST `create_blob` endpoint (HTTP 403, verified 30 Oct), but it allows `git push`. So commit the files to a throwaway branch and push; git's blob SHA is exactly GitHub's blob SHA. In the shell (never type the bytes):

     ```sh
     git init -q staging && cd staging
     cp /path/to/slides/*.png .
     git add . && git commit -q -m "media: <release>"
     git push https://github.com/GSGrimoire/GSGrimoire-gs-poster-media-staging HEAD:refs/heads/media/<release-slug>
     for f in *.png; do echo "$f $(git hash-object "$f") $(sha256sum "$f" | cut -d' ' -f1)"; done
     ```

     Git may print "push negotiation failed; proceeding anyway"; that is harmless. Tested 30 Oct with a 4.4 MB PNG: the blob read back through the GitHub API had the identical SHA-256.
  3. Call `import_github_blob` per file with the filename, blob SHA and `expected_sha256`, in order.
  4. Call `check_uploads` with all references in order; use only `ready: true` files.
  5. `draft_post` or `update_draft`. Never publish; Gus approves.
- **Branch clean-up:** the proxy also refuses branch deletion, so Claude cannot remove `media/...` branches. Gus or ChatGPT deletes them after import; GS Poster keeps its own copy in R2. Deleting and recreating the staging repository purges everything.
- Already-public art (the image library) may still be drafted by its raw URL. Do not put unreleased slides in the public library just to reach GS Poster.

## Composer recommendations for Claude

When creating a GS Grimoire product, image carousel, or reel:

- Decide the media order first, and use the uploaded reference for each individual image. A 4-image Bluesky post needs an alternative description for each image.
- Create a descriptive draft caption consistent with GS Grimoire's house rules.
- For Facebook/Bluesky, use their respective options in `draft_post`.
- For TikTok-only drafts, set `tiktok_enabled: true` and `facebook_enabled: false`. TikTok's Web approval page separately offers inbox upload and restricted Direct Post testing.
- The scheduled time entered in a draft is a planner time for TikTok, **not** a TikTok release instruction. TikTok still requires manual transfer approval with a PIN.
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
