// Regression tests for .github/workflows/agent-review-loop.yml.
// The workflow script is extracted from the YAML and run against an in-memory GitHub mock.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const yaml = readFileSync(new URL('../.github/workflows/agent-review-loop.yml', import.meta.url), 'utf8');
const marker = 'script: |\n';
const start = yaml.indexOf(marker) + marker.length;
const SCRIPT = yaml
  .slice(start)
  .split('\n')
  .map((l) => l.replace(/^ {12}/, ''))
  .join('\n');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const run = new AsyncFunction('github', 'context', 'core', SCRIPT);

const CODEX = 'chatgpt-codex-connector[bot]';

type Review = { id: number; user: { login: string }; commit_id: string; state: string; body: string; inline: { body: string }[] };

function makeWorld(opts: { head?: string; labels?: string[]; files?: string[]; comments?: string[]; reviews?: Review[] } = {}) {
  const w = {
    head: opts.head ?? 'a'.repeat(40),
    labels: new Set<string>(opts.labels ?? []),
    files: opts.files ?? ['src/html.ts'],
    comments: (opts.comments ?? []).map((body, i) => ({ id: i + 1, body })),
    reviews: opts.reviews ?? ([] as Review[]),
    posted: [] as string[],
  };
  const rest = {
    issues: {
      getLabel: async () => ({}),
      createLabel: async () => ({}),
      addLabels: async ({ labels }: { labels: string[] }) => labels.forEach((l) => w.labels.add(l)),
      removeLabel: async ({ name }: { name: string }) => {
        w.labels.delete(name);
      },
      createComment: async ({ body }: { body: string }) => {
        w.comments.push({ id: w.comments.length + 1, body });
        w.posted.push(body);
      },
      listComments: 'listComments',
    },
    pulls: {
      get: async () => ({ data: { head: { sha: w.head }, labels: [...w.labels].map((name) => ({ name })) } }),
      listFiles: 'listFiles',
      listReviews: 'listReviews',
      listCommentsForReview: 'listCommentsForReview',
    },
  };
  const github = {
    rest,
    paginate: async (fn: unknown, args: { review_id?: number }) => {
      if (fn === 'listComments') return w.comments;
      if (fn === 'listFiles') return w.files.map((filename) => ({ filename }));
      if (fn === 'listReviews') return w.reviews;
      if (fn === 'listCommentsForReview') return w.reviews.find((r) => r.id === args.review_id)?.inline ?? [];
      throw new Error(`unexpected paginate target ${String(fn)}`);
    },
  };
  const core = { info() {}, warning() {} };
  const prLabels = () => [...w.labels].map((name) => ({ name }));
  async function pullRequest(action: string, head = w.head) {
    w.head = head;
    const context = {
      repo: { owner: 'o', repo: 'r' },
      eventName: 'pull_request',
      payload: { action, pull_request: { number: 7, head: { sha: head }, labels: prLabels() } },
    };
    await run(github, context, core);
  }
  async function review(r: Review) {
    if (!w.reviews.some((x) => x.id === r.id)) w.reviews.push(r);
    const context = {
      repo: { owner: 'o', repo: 'r' },
      eventName: 'pull_request_review',
      payload: { pull_request: { number: 7, head: { sha: w.head }, labels: prLabels() }, review: { id: r.id, user: r.user, commit_id: r.commit_id, body: r.body } },
    };
    await run(github, context, core);
  }
  return { w, pullRequest, review };
}

const rv = (id: number, commit: string, body: string, inline: string[] = []): Review => ({
  id,
  user: { login: CODEX },
  commit_id: commit,
  state: 'COMMENTED',
  body,
  inline: inline.map((b) => ({ body: b })),
});

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const fixRequests = (w: { posted: string[] }) => w.posted.filter((p) => p.includes('@codex fix')).length;

process.env.CODEX_LOGIN = CODEX;
process.env.MAX_ROUNDS = '2';
process.env.AUTO_FIX = 'true';

test('P2 and unclassified inline comments do not trigger a fix round', async () => {
  const { w, review } = makeWorld({ head: A });
  await review(rv(1, A, 'Looks fine.', ['**P2** rename this variable', 'consider a comment here']));
  assert.equal(fixRequests(w), 0);
  assert.ok(w.labels.has('agent:clean'));
  assert.ok(!w.labels.has('agent:fixing'));
});

test('a P1 in an inline comment asks for one fix', async () => {
  const { w, review } = makeWorld({ head: A });
  await review(rv(1, A, 'See comments.', ['![P1 Badge] guard is weaker']));
  assert.equal(fixRequests(w), 1);
  assert.ok(w.labels.has('agent:fixing'));
});

test('a duplicate review of the same head does not spend the fix round', async () => {
  const { w, review } = makeWorld({ head: A });
  await review(rv(1, A, 'P1: broken guard'));
  await review(rv(2, A, 'P1: broken guard'));
  assert.equal(fixRequests(w), 1);
  assert.ok(!w.labels.has('needs-gus'));
  // Re-delivery of the first event is ignored as superseded.
  await review(rv(1, A, 'P1: broken guard'));
  assert.equal(fixRequests(w), 1);
  assert.ok(!w.labels.has('needs-gus'));
});

test('a delayed review of an older commit is ignored', async () => {
  const { w, review } = makeWorld({ head: B });
  await review(rv(1, A, 'P0: old finding'));
  assert.equal(w.posted.length, 0);
  assert.equal(w.labels.size, 0);
});

test('the second distinct head with P1 escalates; the first fix round is used once', async () => {
  const { w, pullRequest, review } = makeWorld({ head: A });
  await review(rv(1, A, 'P1: x'));
  assert.equal(fixRequests(w), 1);
  await pullRequest('synchronize', B);
  assert.ok(w.labels.has('agent:awaiting-review'));
  await review(rv(2, B, 'P1: still there'));
  assert.equal(fixRequests(w), 1);
  assert.ok(w.labels.has('needs-gus'));
});

test('a clean review followed by a blocking review on the same head clears agent:clean', async () => {
  const { w, review } = makeWorld({ head: A });
  await review(rv(1, A, 'No issues.'));
  assert.ok(w.labels.has('agent:clean'));
  await review(rv(2, A, 'P1: found one after all'));
  assert.ok(!w.labels.has('agent:clean'));
  assert.equal(fixRequests(w), 1);
});

test('a clean review of the current head sets agent:clean; a push clears it', async () => {
  const { w, pullRequest, review } = makeWorld({ head: A });
  await review(rv(1, A, 'No issues.'));
  assert.ok(w.labels.has('agent:clean'));
  await pullRequest('synchronize', B);
  assert.ok(!w.labels.has('agent:clean'));
});

test('non-Codex reviews are ignored', async () => {
  const { w, review } = makeWorld({ head: A });
  await review({ ...rv(1, A, 'P0: whatever'), user: { login: 'someone' } });
  assert.equal(w.posted.length, 0);
});

test('governance change escalates once; later pushes to the same files do not ask again', async () => {
  const { w, pullRequest } = makeWorld({ head: A, files: ['.github/workflows/agent-review-loop.yml', 'AGENTS.md'] });
  await pullRequest('opened');
  assert.ok(w.labels.has('needs-gus'));
  const asked = w.posted.filter((p) => p.includes('Needs owner')).length;
  assert.equal(asked, 1);

  // The owner answered and the label was cleared; the fix push must not re-escalate.
  w.labels.delete('needs-gus');
  w.labels.add('gus:answered');
  await pullRequest('synchronize', B);
  assert.ok(!w.labels.has('needs-gus'));
  assert.equal(w.posted.filter((p) => p.includes('Needs owner')).length, 1);
});

test('a newly touched governance file is a new scope and escalates again', async () => {
  const { w, pullRequest } = makeWorld({ head: A, files: ['AGENTS.md'] });
  await pullRequest('opened');
  w.labels.delete('needs-gus');
  w.labels.add('gus:answered');
  w.files = ['AGENTS.md', 'wrangler.jsonc'];
  await pullRequest('synchronize', B);
  assert.ok(w.labels.has('needs-gus'));
  assert.ok(!w.labels.has('gus:answered'));
  assert.equal(w.posted.filter((p) => p.includes('Needs owner')).length, 2);
});

test('an escalation posted before scope markers existed still covers its files', async () => {
  const legacy =
    "Needs owner: this PR changes governance or deployment files (.github/workflows/agent-review-loop.yml, AGENTS.md), which need Gus's explicit go-ahead (CLAUDE.md).\n<!-- needs-gus -->\n\n<!-- agent-loop -->";
  const { w, pullRequest } = makeWorld({ head: B, files: ['.github/workflows/agent-review-loop.yml', 'AGENTS.md', 'test/agent-review-loop.test.ts'], comments: [legacy] });
  await pullRequest('synchronize', B);
  assert.ok(!w.labels.has('needs-gus'));
  assert.equal(w.posted.filter((p) => p.includes('Needs owner')).length, 0);
});
