// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { pull } from "../components/testing.ts";
import { MAX_IMAGE_BYTES } from "./images.ts";
import { createScreenshotService, PUBLISH_GRACE_MS } from "./screenshots.ts";
import { acceptWorkflow, fakeGitHub, type Routes } from "./testing.ts";

const REPO = "octocat/weather-station";
const SHA = "a".repeat(40);
const OLD_SHA = "b".repeat(40);
const COMMENTS = `repos/${REPO}/issues/1/comments`;
const TESTS = `repos/${REPO}/actions/workflows/tests.yml/runs`;
const WORKFLOW_FILE = `repos/${REPO}/contents/.github/workflows/accept-screenshots.yml`;
const PUBLISH = `repos/${REPO}/actions/workflows/publish-screenshots.yml/runs`;
const E2E_PUBLISH = `repos/${REPO}/actions/workflows/e2e-publish.yml/runs`;
const RUN_URL = `https://github.com/${REPO}/actions/runs/7`;
const PULL = pull({ sha: SHA });

const raw = (path: string) => `<img src="https://raw.githubusercontent.com/${REPO}/${path}" alt="">`;
/** CI's comment of a run, with one screenshot that differs unless `differs` is false. */
const said = (run: string, { sha = SHA, differs = true, login = "github-actions[bot]" } = {}) => ({
  user: { login },
  html_url: `https://github.com/${REPO}/pull/1#issuecomment-${run}`,
  body: [
    "<!-- playwright-screenshots -->",
    `[Open the full report](https://octocat.github.io/weather-station/pr-1/${run}/report/)`,
    ...(differs
      ? [
          "#### Screens that don't match their baseline",
          "**legend (Map.visual.test.tsx)**",
          "| Baseline | This PR | Difference |",
          "|---|---|---|",
          `| ${raw(`${sha}/legend.png`)} | ${raw(`gh-pages/pr-1/${run}/visual/legend-actual.png`)} |  |`,
        ]
      : ["No screen differs from its baseline."]),
  ].join("\n"),
});
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
/** The head's latest run of its tests: finished a while ago, unless said otherwise. */
const tests = (fields: Record<string, unknown> = {}) => ({
  workflow_runs: [
    { id: 7, run_attempt: 1, status: "completed", html_url: RUN_URL, updated_at: ago(60 * 60_000), ...fields },
  ],
});
const publish = (...states: string[]) => ({ workflow_runs: states.map((status) => ({ status })) });

function setUp(routes: Routes) {
  const github = fakeGitHub({
    [WORKFLOW_FILE]: acceptWorkflow("tests.yml"),
    [TESTS]: tests(),
    [COMMENTS]: [],
    ...routes,
  });
  return { ...github, service: createScreenshotService(github.auth) };
}

test("the differences are ready when CI's comment is of the head's latest run", async () => {
  const { service, calls } = setUp({ [COMMENTS]: [{ user: null, body: null }, said("7-1")] });
  const result = await service.read(PULL);
  expect(result).toMatchObject({
    status: "ready",
    runUrl: RUN_URL,
    report: { runId: 7, commentUrl: `https://github.com/${REPO}/pull/1#issuecomment-7-1` },
  });
  expect(result.status === "ready" && result.report.mismatches.map((one) => one.name)).toEqual(["legend"]);
  // The same run Accept screenshots takes its images from, and nothing asked that isn't needed.
  expect(calls.sort()).toEqual([
    `${TESTS}?event=pull_request&head_sha=${SHA}&per_page=1`,
    WORKFLOW_FILE,
    `${COMMENTS}?per_page=100`,
  ]);
});

test("the latest run is of the workflow the repository's accept-screenshots workflow names", async () => {
  const { service, calls } = setUp({
    [WORKFLOW_FILE]: acceptWorkflow("ci.yml"),
    [`repos/${REPO}/actions/workflows/ci.yml/runs`]: tests(),
    [COMMENTS]: [said("7-1")],
  });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "ready", report: { runId: 7 } });
  expect(calls.some((call) => call.startsWith(TESTS))).toBe(false);
});

test.each([
  ["doesn't say which workflow", { type: "file" }],
  ["is gone", undefined],
])("where the accept-screenshots workflow %s, the latest run is of tests.yml", async (_why, file) => {
  const { service } = setUp({ [WORKFLOW_FILE]: file, [COMMENTS]: [said("7-1")] });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "ready", report: { runId: 7 } });
});

test("a later run on the same commit that was started by hand doesn't make the comment out of date", async () => {
  const { service } = setUp({
    [TESTS]: tests({ id: 8 }),
    [`${TESTS}?event=pull_request&head_sha=${SHA}&per_page=1`]: tests(),
    [COMMENTS]: [said("7-1")],
  });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "ready", report: { runId: 7 } });
});

test("a comment by anyone but GitHub Actions isn't CI's", async () => {
  const { service } = setUp({ [COMMENTS]: [said("7-1", { login: "mallory" })] });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "unavailable", runUrl: RUN_URL });
});

test("of several, the first is the one CI keeps up to date", async () => {
  const { service } = setUp({ [COMMENTS]: [said("7-1"), said("6-1", { sha: OLD_SHA })] });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "ready", report: { runId: 7 } });
});

test("a comment of the latest run without differences has none to show", async () => {
  const { service } = setUp({ [COMMENTS]: [said("7-1", { differs: false })] });
  await expect(service.read(PULL)).resolves.toEqual({
    status: "unavailable",
    reason: "CI reported no screenshot differences for this commit.",
    runUrl: RUN_URL,
  });
});

test.each(["queued", "in_progress", "pending", "waiting"])(
  "while the publishing workflow is %s, an earlier run's comment isn't shown",
  async (status) => {
    const { service } = setUp({
      [COMMENTS]: [said("6-1", { sha: OLD_SHA })],
      [PUBLISH]: publish("completed", status),
    });
    await expect(service.read(PULL)).resolves.toEqual({ status: "publishing", runUrl: RUN_URL });
  },
);

test("e2e-publish.yml is asked only where there is no publish-screenshots.yml", async () => {
  const e2e = setUp({ [E2E_PUBLISH]: publish("in_progress") });
  await expect(e2e.service.read(PULL)).resolves.toMatchObject({ status: "publishing" });

  const both = setUp({ [PUBLISH]: publish("completed"), [E2E_PUBLISH]: publish("in_progress") });
  await expect(both.service.read(PULL)).resolves.toMatchObject({ status: "unavailable" });
  expect(both.calls.some((call) => call.startsWith(E2E_PUBLISH))).toBe(false);
});

test("a refusal to say what is publishing isn't taken for there being no such workflow", async () => {
  const { service, calls } = setUp({ [PUBLISH]: () => Response.json({}, { status: 403 }) });
  await expect(service.read(PULL)).rejects.toThrow("GitHub refused (403).");
  expect(calls.some((call) => call.startsWith(E2E_PUBLISH))).toBe(false);
});

test("an earlier attempt of the same run on the same commit is out of date too", async () => {
  const { service } = setUp({
    [TESTS]: tests({ run_attempt: 2 }),
    [COMMENTS]: [said("7-1")],
    [PUBLISH]: publish("completed"),
  });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "stale", runUrl: RUN_URL });
});

test("while the head's tests still run, the differences are to come", async () => {
  const { service, calls } = setUp({ [TESTS]: tests({ status: "in_progress" }) });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "publishing" });
  expect(calls.some((call) => call.startsWith(PUBLISH))).toBe(false);
});

test("just after the tests, before the publishing workflow has started, it is waited for", async () => {
  const at = (ms: number) => setUp({ [TESTS]: tests({ updated_at: ago(ms) }), [PUBLISH]: publish("completed") });
  await expect(at(2_000).service.read(PULL)).resolves.toMatchObject({ status: "publishing" });
  await expect(at(PUBLISH_GRACE_MS + 5_000).service.read(PULL)).resolves.toMatchObject({ status: "unavailable" });
});

test("when publishing ended between the two reads, the comment is read again rather than called stale", async () => {
  const answers = [[said("6-1", { sha: OLD_SHA })], [said("7-1")]];
  const { service } = setUp({
    [COMMENTS]: () => Response.json(answers.shift()),
    [PUBLISH]: publish("completed"),
  });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "ready", report: { runId: 7 } });
});

test("an earlier run's differences are stale once nothing is publishing", async () => {
  const { service } = setUp({ [COMMENTS]: [said("6-1", { sha: OLD_SHA })], [PUBLISH]: publish("completed") });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "stale", report: { runId: 6 } });
});

test("a head without a run of its own, such as the commit accepting made, has only stale ones", async () => {
  const { service } = setUp({
    [TESTS]: { workflow_runs: [] },
    [COMMENTS]: [said("6-1", { sha: OLD_SHA })],
    [PUBLISH]: publish("in_progress"),
  });
  await expect(service.read(PULL)).resolves.toMatchObject({ status: "stale", runUrl: undefined });
});

test("a repository that publishes no comment says so, also just after its tests", async () => {
  // No route for either publishing workflow: GitHub answers 404, as for nvor-labs/countdown.
  const { service, calls } = setUp({ [TESTS]: tests({ updated_at: ago(1_000) }) });
  await expect(service.read(PULL)).resolves.toEqual({
    status: "unavailable",
    reason: "CI published no screenshot differences for this commit.",
    runUrl: RUN_URL,
  });
  expect(calls.filter((call) => call.includes("publish"))).toEqual([
    `${PUBLISH}?per_page=5`,
    `${E2E_PUBLISH}?per_page=5`,
  ]);
});

test("a refusal is said in words for the user", async () => {
  const { service } = setUp({ [COMMENTS]: () => Response.json({}, { status: 403 }) });
  await expect(service.read(PULL)).rejects.toThrow("GitHub refused (403).");
});

test("an image is read once from GitHub's API, and one that is gone says that it was replaced", async () => {
  const at = `repos/${REPO}/contents/pr-1/7-1/shots/first%20step-actual.png?ref=gh-pages`;
  const { service, calls } = setUp({ [at]: () => new Response(new Uint8Array([1, 2, 3])) });
  const ref = { repo: REPO, ref: "gh-pages", path: "pr-1/7-1/shots/first step-actual.png" };
  await expect(service.image(ref)).resolves.toEqual({ url: "data:image/png;base64,AQID", bytes: 3 });
  await service.image(ref);
  expect(calls).toEqual([at]);
  await expect(service.image({ ...ref, path: "pr-1/6-1/gone.png" })).rejects.toThrow(
    "CI has replaced or removed this image. Refresh to read the newest ones.",
  );
});

test("an image over the limit says so", async () => {
  const path = "pr-1/7-1/huge.png";
  const { service } = setUp({
    [`repos/${REPO}/contents/${path}?ref=gh-pages`]: () =>
      new Response("", { headers: { "content-length": String(MAX_IMAGE_BYTES + 1) } }),
  });
  await expect(service.image({ repo: REPO, ref: "gh-pages", path })).rejects.toThrow("larger than 10 MB");
});
