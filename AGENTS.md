# GS Poster: shared agent entry point

Read [CLAUDE.md](CLAUDE.md) first for GS Poster's existing hard rules and merge/deployment restrictions. These remain authoritative. For any code change or review, also consult the cross-project [GS Tools Hub review-depth playbook](https://github.com/GSGrimoire/gs-tools-hub/blob/main/docs/REVIEW_PLAYBOOK.md) and its [risk-based agent rules](https://github.com/GSGrimoire/gs-tools-hub/blob/main/AGENTS.md) when access is available. The Hub is private; inability to open the playbook is not permission to bypass GS Poster's own security rules.

## Choosing review depth

State **Mini review** or **Full review** before implementation, in the issue or pull request.

- **Mini review:** only clearly bounded routine changes without authentication, private data, external file transfers, persistence uncertainty, publication/approval, secrets, or other security/privilege effects. Requires a documented creator diff inspection and relevant checks. A second session is not automatically needed unless existing GS Poster rules require it.
- **Full review:** required for changes involving OAuth/editor access or revocation, all Model Context Protocol tool permissions, private R2 objects and `upload://` ownership, download URL/redirect handling, uploaded-file integrity, uncertain database/storage commits, audits, publication PIN/approval or other privileged boundaries. A reviewer must examine the **whole affected security path**, including unchanged callers, siblings, state transitions, failures and recovery, not only the function edited. Successful automated tests are not security approval.

The Full review begins with an entry-point inventory, trust/threat model, invariants, state and failure-mode matrix, adversarial tests, and exact pinned commit. Require a separate reviewer session or qualified human before merger or deployment. Keep live ChatGPT attachment-transfer and real original-file hash acceptance distinct from source security approval.

## Naming same-model sessions

When multiple ChatGPT sessions collaborate on one change, name them **ChatGPT-1 | Implementer** and **ChatGPT-2 | Independent Reviewer**, or assign unique higher numbered names with clear roles. Put these labels in the first pull-request comment, relevant review, and handoff, alongside the actual GitHub account and exact commit. The implementation session must not independently approve its own changes. Two sessions with the same GitHub identity cannot produce a formal approving review of that account's own pull request. Named sessions are traceability labels, not proof of independent human review.

Keep the GS Poster approval and publishing protections in [CLAUDE.md](CLAUDE.md) unchanged.

## Reviewer status and pause

- **Status (set by Gus, 2026-12-07):** ChatGPT reviewer paused until Thursday 2026-12-10, a planned end and not an automatic one. Claude may review under the pause. Merging and the fallback follow the central rules in GSGrimoire/gs-orchestrator (`AGENTS.md`, Merging and Handoff silence).
- **Resume:** the pause ends only when ChatGPT posts a comment whose first line is `<!-- reviewer:resume -->` and says its reviewer is running again, as a comment on any open pull request in this repository, or when Gus edits this section. Other ChatGPT comments, labels, commits and status notes do not end it.
- If the pause ends during a review, Claude hands that review back to ChatGPT under the normal rule.

## Code Review Rules

Check every change against the CLAUDE.md hard rules and its review checklist; a weakened guard is always P0. The P0 and P1 criteria below are the GS Poster specific severities. They do not limit what else a reviewer may report.

- P0: any path that could publish or schedule without the signed-in, PIN-gated approval, expose a publishing tool to a Model Context Protocol client, or resend a possibly successful final Facebook, Instagram, Threads or Bluesky send.
- P0: weaker allowed-login, PIN, lockout, CSRF, same-origin, version-fence or `claimForPublish` checks; secrets, tokens or `.dev.vars` in the diff; private R2 objects reachable without the Worker.
- P1: Full review areas from this file (OAuth/editor access, MCP tool permissions, `upload://` ownership, download and redirect handling, file integrity, uncertain storage commits, approval and publishing) where an unchanged caller, sibling route or failure path is not covered.
- P1: changed behaviour without a matching test, or `UPLOAD_RETENTION_DAYS` out of step between `src/upload.ts` and `scripts/prepare-deploy.mjs`.
