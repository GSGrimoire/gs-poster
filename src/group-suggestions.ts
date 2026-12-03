/**
 * Where Gus could share a post by hand: Facebook Groups and, later, subreddits.
 *
 * Owner decision (Asana "Beslutning: Tilføj feltet group_suggestions i GS
 * Poster", 2 December 2026): the drafting assistant stores its suggestions
 * WITH the draft so they are not lost in a chat. They are notes for Gus only:
 * - never published, sent or copied into any caption or platform request;
 * - not checked against the house rules (they are not post text);
 * - shown on the review page and returned by get_post.
 * Facebook retired group publishing in April 2024, so Gus posts in groups himself.
 */
import { z } from "zod";
import { esc } from "./html.ts";

export const MAX_GROUP_SUGGESTIONS = 4;
export const MAX_SUBREDDIT_SUGGESTIONS = 3;

const FACEBOOK_HOSTS = new Set(["facebook.com", "www.facebook.com", "m.facebook.com", "web.facebook.com"]);

const angle = z.string().trim().min(1).max(300)
  .describe("One sentence: why this post suits this audience, or how to frame it there.");

export const groupSuggestionsSchema = z.object({
  groups: z.array(z.object({
    name: z.string().trim().min(1).max(120).describe("Facebook Group name as it appears on Facebook."),
    url: z.string().trim().max(300).transform((url, ctx) => {
      let parsed: URL | undefined;
      try { parsed = new URL(url); } catch { /* Report the validation error below. */ }
      if (!parsed || parsed.protocol !== "https:" || !FACEBOOK_HOSTS.has(parsed.hostname)
        || parsed.username || parsed.password || parsed.port
        || !/^\/groups\/[a-z0-9][a-z0-9._-]*\/?$/i.test(parsed.pathname)) {
        ctx.addIssue({ code: "custom", message: "Use the HTTPS home link for a Facebook Group." });
        return z.NEVER;
      }
      parsed.search = "";
      parsed.hash = "";
      return parsed.href;
    }).optional()
      .describe("Optional https://www.facebook.com/groups/... link to the group."),
    angle,
  }).strict()).max(MAX_GROUP_SUGGESTIONS).default([])
    .describe(`Facebook Groups to share in by hand, at most ${MAX_GROUP_SUGGESTIONS}.`),
  subreddits: z.array(z.object({
    name: z.string().trim().regex(/^r\/[A-Za-z0-9][A-Za-z0-9_]{1,20}$/, "Subreddit names look like r/DnD.")
      .describe("Subreddit name with r/ prefix, e.g. r/DnDBehindTheScreen."),
    angle,
  }).strict()).max(MAX_SUBREDDIT_SUGGESTIONS).default([])
    .describe(`Subreddits for later Reddit posting, at most ${MAX_SUBREDDIT_SUGGESTIONS}.`),
}).strict();

export type GroupSuggestions = z.infer<typeof groupSuggestionsSchema>;

export const GROUP_SUGGESTIONS_DESCRIPTION =
  "Optional notes for Gus: Facebook Groups (2 to 4) and subreddits (1 to 3) where he could share this post by hand, each with a one-sentence angle. Stored with the draft and shown on the review page. NEVER published or sent anywhere, and not checked against the house rules.";

/** Empty suggestions are stored as null so "nothing suggested" has one form. */
export function normalizeGroupSuggestions(value: GroupSuggestions | null | undefined): GroupSuggestions | null {
  if (!value) return null;
  return value.groups.length || value.subreddits.length ? value : null;
}

/** Ignore malformed optional notes on read so the draft remains accessible. */
export function readGroupSuggestions(raw: string | null | undefined): GroupSuggestions | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = groupSuggestionsSchema.safeParse(value);
  return parsed.success ? normalizeGroupSuggestions(parsed.data) : null;
}

export function writeGroupSuggestions(value: GroupSuggestions | null): string | null {
  const v = normalizeGroupSuggestions(value);
  return v ? JSON.stringify(v) : null;
}

/** Review-page card. Text is escaped; only validated https links become links. */
export function renderGroupSuggestions(value: GroupSuggestions | null | undefined): string {
  const v = normalizeGroupSuggestions(value);
  if (!v) return "";
  const groups = v.groups.map((g) => `<li><strong>${g.url
    ? `<a href="${esc(g.url)}" target="_blank" rel="noopener noreferrer">${esc(g.name)}</a>`
    : esc(g.name)}</strong>: ${esc(g.angle)}</li>`).join("");
  const subs = v.subreddits.map((s) => `<li><strong><a href="https://www.reddit.com/${esc(s.name)}/" target="_blank" rel="noopener noreferrer">${esc(s.name)}</a></strong>: ${esc(s.angle)}</li>`).join("");
  return `<section class="card group-suggestions" aria-labelledby="group-suggestions-h">
    <h3 id="group-suggestions-h">Where to share by hand</h3>
    <p class="hint">Suggestions from the drafting assistant. Never published; GS Poster does not post in groups or on Reddit.</p>
    ${groups ? `<h4>Facebook Groups</h4><ul>${groups}</ul>` : ""}
    ${subs ? `<h4>Subreddits</h4><ul>${subs}</ul>` : ""}
  </section>`;
}
