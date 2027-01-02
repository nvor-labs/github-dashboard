import { expect, test, vi } from "vitest";
import { PROMOTE_WORKFLOW } from "../../../shared/runs.ts";
import type { Auth } from "../auth.ts";
import { project, run } from "../components/testing.ts";
import type { Approval, Job, ReleaseDraft } from "../model.ts";
import type { SigningSettings } from "../signing/settings.ts";
import { sshSignature, tagObjectId } from "../signing/ssh.ts";
import { pretendPasskey } from "../signing/testing.ts";
import { APPROVED_COMMENT, createRunActions, latestBeta, nextTag, REJECTED_COMMENT, stableOf } from "./run_actions.ts";
import { describeAction } from "./writes.ts";

type Sent = { method: string; path: string; body: unknown };

/** 2027-01-01T21:00:00Z, and a little. */
const NOW = 1_798_837_200_456;
const pretend = pretendPasskey();
const UNREACHABLE = "Can't reach the relay to see whether this release has to be signed. Try again.";
/** What the relay says of a setup where nothing is signed, which is every test's unless it says otherwise. */
const unsigned = async (): Promise<SigningSettings> => ({ passkey: pretend.passkey, repos: [] });

/**
 * Run actions on a fake GitHub. `routes` answer by method and path (`GET repos/...`, query left off), with JSON or
 * a function for anything else, which is given the request's body; anything not there is a 404. `sent` are the
 * requests that changed something. `settings` is what the relay says of signing, and `sign` the passkey: the pretend
 * one, which answers at once.
 */
function setUp(routes: Record<string, unknown>, settings: () => Promise<SigningSettings> = unsigned) {
  const sign = vi.fn((passkey: SigningSettings["passkey"] & object, challenge: Uint8Array<ArrayBuffer>) =>
    sshSignature(passkey, challenge, pretend.assert(challenge)),
  );
  const asked: Sent[] = [];
  const auth: Auth = {
    state: () => ({ status: "signedIn" }),
    subscribe: () => () => {},
    start: async () => {},
    signOut: async () => true,
    async github(path, init) {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      asked.push({ method, path, body });
      const route = routes[`${method} ${path.split("?")[0]}`];
      if (route === undefined) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      return typeof route === "function"
        ? await route(body)
        : Response.json(route, { status: method === "GET" ? 200 : 201 });
    },
  };
  const dashboard = { changed: vi.fn() };
  const passkeys = {
    create: async () => {
      throw new Error("No test creates a passkey");
    },
    sign,
  };
  return {
    actions: createRunActions(auth, dashboard, { settings, passkeys }, () => NOW),
    dashboard,
    sign,
    asked,
    sent: () => asked.filter((one) => one.method !== "GET"),
  };
}

const REPO = "octocat/weather-station";
const RUN = `repos/${REPO}/actions/runs/1`;
const FILE = ".github/workflows/release.yml";
const production: Approval = { environmentId: 70, environment: "production", canApprove: true };
const waitingRun = run({ state: "waiting", finishedAt: undefined, approvals: [production] });
const pending = (canApprove = true) => [
  { environment: { id: 70, name: "production" }, current_user_can_approve: canApprove, wait_timer: 0 },
];

test("approving re-checks the run and its pending deployments, then approves that one environment", async () => {
  const { actions, asked, sent, dashboard } = setUp({
    [`GET ${RUN}`]: { id: 1, name: "Release", path: FILE, status: "waiting", conclusion: null },
    [`GET ${RUN}/pending_deployments`]: pending(),
    [`POST ${RUN}/pending_deployments`]: [{ id: 5 }],
  });
  await actions.review(waitingRun, production, "approved");
  expect(asked.map((one) => `${one.method} ${one.path}`)).toEqual([
    `GET ${RUN}`,
    `GET ${RUN}/pending_deployments?per_page=100`,
    `POST ${RUN}/pending_deployments`,
  ]);
  expect(sent()[0]?.body).toEqual({ environment_ids: [70], state: "approved", comment: APPROVED_COMMENT });
  expect(dashboard.changed).toHaveBeenCalledWith({ kind: "deployment_review", repo: REPO, run: 1 });
});

test("rejecting sends the same with state rejected", async () => {
  const { actions, sent } = setUp({
    [`GET ${RUN}`]: { id: 1, name: "Deploy", path: `${FILE}@refs/heads/main`, status: "in_progress", conclusion: null },
    [`GET ${RUN}/pending_deployments`]: pending(),
    [`POST ${RUN}/pending_deployments`]: [],
  });
  await actions.review(waitingRun, production, "rejected");
  expect(sent()[0]?.body).toEqual({ environment_ids: [70], state: "rejected", comment: REJECTED_COMMENT });
});

test.each([
  [
    "the run finished",
    { status: "completed", name: "Release" },
    pending(),
    "This run has finished, so it no longer waits for an approval. Refresh the dashboard.",
  ],
  [
    "the environment no longer waits",
    { status: "waiting", name: "Release" },
    [],
    "This deployment is no longer waiting for approval. Refresh the dashboard.",
  ],
  [
    "the user is no required reviewer",
    { status: "waiting", name: "Release" },
    pending(false),
    "Your GitHub account can't approve this environment. Check its required reviewers on GitHub.",
  ],
])("approving is refused when %s, sending nothing", async (_, now, deployments, message) => {
  const { actions, sent, dashboard } = setUp({
    [`GET ${RUN}`]: { id: 1, conclusion: null, path: FILE, ...now },
    [`GET ${RUN}/pending_deployments`]: deployments,
  });
  await expect(actions.review(waitingRun, production, "approved")).rejects.toThrow(message);
  expect(sent()).toEqual([]);
  expect(dashboard.changed).not.toHaveBeenCalled();
});

const failedRun = run({ state: "failed" });

test("re-running the failed jobs checks that the run finished and failed, then asks GitHub", async () => {
  const { actions, sent, dashboard } = setUp({
    [`GET ${RUN}`]: { id: 1, name: "Release", status: "completed", conclusion: "cancelled" },
    [`POST ${RUN}/rerun-failed-jobs`]: {},
  });
  await actions.rerunFailed(failedRun);
  expect(sent()).toEqual([{ method: "POST", path: `${RUN}/rerun-failed-jobs`, body: {} }]);
  // How the run stands now the relay tells, as for every run.
  expect(dashboard.changed).not.toHaveBeenCalled();
});

test.each([
  [
    { status: "in_progress", conclusion: null },
    "GitHub re-runs failed jobs only once the workflow run has finished. Try again then.",
  ],
  [
    { status: "completed", conclusion: "success" },
    "This workflow run has no failed jobs to re-run. Refresh the dashboard.",
  ],
])("re-running the failed jobs of a run that is %o is refused", async (now, message) => {
  const { actions, sent } = setUp({ [`GET ${RUN}`]: { id: 1, name: "Release", ...now } });
  await expect(actions.rerunFailed(failedRun)).rejects.toThrow(message);
  expect(sent()).toEqual([]);
});

const failedJob: Job = {
  id: 11,
  name: "build",
  state: "failed",
  url: undefined,
  startedAt: undefined,
  finishedAt: undefined,
};
const JOBS = `repos/${REPO}/actions`;

test("re-running a job checks the job and its whole run, then asks GitHub", async () => {
  const { actions, asked, sent, dashboard } = setUp({
    [`GET ${JOBS}/jobs/11`]: { id: 11, run_id: 1, status: "completed", conclusion: "timed_out" },
    [`GET ${RUN}`]: { id: 1, name: "Release", status: "completed", conclusion: "failure" },
    [`POST ${JOBS}/jobs/11/rerun`]: {},
  });
  await actions.rerunJob(failedRun, failedJob);
  expect(asked.map((one) => `${one.method} ${one.path}`)).toEqual([
    `GET ${JOBS}/jobs/11`,
    `GET ${RUN}`,
    `POST ${JOBS}/jobs/11/rerun`,
  ]);
  expect(sent()[0]?.body).toEqual({});
  expect(dashboard.changed).not.toHaveBeenCalled();
});

test.each([
  [
    { status: "completed", conclusion: "success" },
    "completed",
    "Only a failed or cancelled job can be re-run. Refresh the dashboard.",
  ],
  [
    { status: "in_progress", conclusion: null },
    "completed",
    "Only a failed or cancelled job can be re-run. Refresh the dashboard.",
  ],
  [
    { status: "completed", conclusion: "failure" },
    "in_progress",
    "GitHub re-runs a job only once its whole workflow run has finished. Try again then.",
  ],
])("re-running a job that is %o in a run that is %s is refused", async (job, runStatus, message) => {
  const { actions, sent } = setUp({
    [`GET ${JOBS}/jobs/11`]: { id: 11, run_id: 1, ...job },
    [`GET ${RUN}`]: { id: 1, name: "Release", status: runStatus, conclusion: null },
  });
  await expect(actions.rerunJob(failedRun, failedJob)).rejects.toThrow(message);
  expect(sent()).toEqual([]);
});

test.each([
  [[], undefined, "v1.0.0"],
  [["v1.2.3"], "v1.2.3", "v1.3.0"],
  [["1.9.0", "1.10.2", "1.2.0"], "1.10.2", "1.11.0"],
  [["v2.0.0", "v3.0.0-rc.2", "not-a-version"], "v3.0.0-rc.2", "v3.1.0"],
  [["v3.0.0-rc.2", "v3.0.0"], "v3.0.0", "v3.1.0"],
  [["v1.4.0+build.7"], "v1.4.0+build.7", "v1.5.0"],
])("after the releases %j the next is %s → %s", (tags, previous, tag) => {
  expect(nextTag(tags)).toEqual({ previous, tag });
});

test("with releases but none a version, the next one isn't known", () => {
  expect(() => nextTag(["nightly", "latest"])).toThrow("No release has a version tag");
});

const RELEASES = `repos/${REPO}/releases`;
const TAGS = `repos/${REPO}/git/matching-refs/tags/`;
type Released = { tag_name: string; draft: boolean };

/**
 * What GitHub answers about these releases: the list of them, each published one by its tag, and the names of the
 * repository's tags, which are those of the published releases and `unreleased`, tags that have no release.
 */
const github = (releases: Released[], unreleased: string[] = []): Record<string, unknown> => {
  const published = releases.filter((one) => !one.draft);
  return {
    [`GET ${RELEASES}`]: releases,
    ...Object.fromEntries(published.map((one) => [`GET ${RELEASES}/tags/${one.tag_name}`, one])),
    [`GET ${TAGS}`]: [...published.map((one) => one.tag_name), ...unreleased].map((tag) => ({
      ref: `refs/tags/${tag}`,
    })),
  };
};

const releaseRoutes = (more: Record<string, unknown> = {}, unreleased: string[] = []) => ({
  ...github(
    [
      { tag_name: "v1.2.3", draft: false },
      { tag_name: "v1.9.0", draft: true },
      { tag_name: "v1.0.0", draft: false },
    ],
    unreleased,
  ),
  [`POST ${RELEASES}`]: { id: 1, tag_name: "v1.3.0" },
  ...more,
});

const requests = (asked: Sent[]) => asked.map((one) => `${one.method} ${one.path}`);

test("the next release is the next minor of the published ones, unless that tag exists", async () => {
  const { actions, asked } = setUp(releaseRoutes());
  // A draft doesn't count. The tags' names and one release are read, and not every release.
  expect(await actions.nextRelease(project())).toEqual({ tag: "v1.3.0" });
  expect(requests(asked)).toEqual([`GET ${TAGS}?per_page=100`, `GET ${RELEASES}/tags/v1.2.3`]);

  const taken = setUp(releaseRoutes({}, ["v1.3.0"]));
  await expect(taken.actions.nextRelease(project())).rejects.toThrow(
    "Tag v1.3.0 already exists. Resolve it on GitHub before releasing.",
  );
  // The existing tag is seen among the names already read: no request is made for it alone.
  expect(requests(taken.asked)).toEqual([
    `GET ${TAGS}?per_page=100`,
    `GET ${RELEASES}/tags/v1.3.0`,
    `GET ${RELEASES}/tags/v1.2.3`,
  ]);
});

test("a repository with hundreds of releases is asked for its tags' names and its highest release, and no more", async () => {
  // v1.0.0 to v1.399.0, oldest first as GitHub lists tags, which is not by version: v1.99.0 comes after v1.100.0.
  const many = Array.from({ length: 400 }, (_, minor) => ({ tag_name: `v1.${minor}.0`, draft: false }));
  const routes = { ...github(many), [`POST ${RELEASES}`]: { id: 1 } };
  const { actions, asked, sent } = setUp(routes);
  expect(await actions.nextRelease(project())).toEqual({ tag: "v1.400.0" });
  expect(requests(asked)).toEqual([`GET ${TAGS}?per_page=100`, `GET ${RELEASES}/tags/v1.399.0`]);
  // Releasing plans the same way again, and writes what it always wrote.
  await actions.release(project(), { tag: "v1.400.0" });
  expect(requests(asked).filter((one) => one.startsWith(`GET ${RELEASES}?`))).toEqual([]);
  expect(sent()).toEqual([
    {
      method: "POST",
      path: RELEASES,
      body: { tag_name: "v1.400.0", generate_release_notes: true, draft: false, prerelease: false },
    },
  ]);
});

test("tags that have no release don't count for the next one, whatever their version", async () => {
  // Someone pushed v1.5.0 and v7.0.0 without releasing them; `approve/…` and `nightly` are no versions.
  const { actions, asked } = setUp(releaseRoutes({}, ["v7.0.0", "v1.5.0", "approve/1a2b3c4d5e6f", "nightly"]));
  expect(await actions.nextRelease(project())).toEqual({ tag: "v1.3.0" });
  // Asked from the highest version down, until one is a published release.
  expect(requests(asked)).toEqual([
    `GET ${TAGS}?per_page=100`,
    `GET ${RELEASES}/tags/v7.0.0`,
    `GET ${RELEASES}/tags/v1.5.0`,
    `GET ${RELEASES}/tags/v1.2.3`,
  ]);
});

test("a tag whose release is still a draft doesn't count either", async () => {
  const routes = releaseRoutes({ [`GET ${RELEASES}/tags/v1.9.0`]: { tag_name: "v1.9.0", draft: true } }, ["v1.9.0"]);
  expect(await setUp(routes).actions.nextRelease(project())).toEqual({ tag: "v1.3.0" });
});

test("with many tags that were never released, every release is read instead, as it used to be", async () => {
  const unreleased = ["v9.0.0", "v8.0.0", "v7.0.0", "v6.0.0", "v5.0.0", "v4.0.0"];
  const { actions, asked } = setUp(releaseRoutes({}, unreleased));
  expect(await actions.nextRelease(project())).toEqual({ tag: "v1.3.0" });
  expect(requests(asked)).toEqual([
    `GET ${TAGS}?per_page=100`,
    ...unreleased.slice(0, 5).map((tag) => `GET ${RELEASES}/tags/${tag}`),
    `GET ${RELEASES}?per_page=100`,
  ]);
});

test("a repository without a tag gets its first release, and one whose releases are no versions is refused", async () => {
  const none = setUp({
    ...github([]),
    [`GET ${TAGS}`]: () => Response.json({ message: "Not Found" }, { status: 404 }),
  });
  expect(await none.actions.nextRelease(project())).toEqual({ tag: "v1.0.0" });
  expect(requests(none.asked)).toEqual([`GET ${TAGS}?per_page=100`, `GET ${RELEASES}?per_page=100`]);

  const rolling = setUp(github([{ tag_name: "nightly", draft: false }]));
  await expect(rolling.actions.nextRelease(project())).rejects.toThrow(
    "No release has a version tag such as v1.19.0, so the next one isn't known.",
  );
});

test("releasing checks again and publishes in one call, leaving the branch and the notes to GitHub", async () => {
  const { actions, sent, dashboard, sign } = setUp(releaseRoutes());
  await actions.release(project(), { tag: "v1.3.0" });
  expect(sign).not.toHaveBeenCalled();
  expect(sent()).toEqual([
    {
      method: "POST",
      path: RELEASES,
      // No target: GitHub tags the head of the default branch.
      body: { tag_name: "v1.3.0", generate_release_notes: true, draft: false, prerelease: false },
    },
  ]);
  expect(dashboard.changed).toHaveBeenCalledWith({ kind: "release", repo: REPO });
  expect(dashboard.changed).toHaveBeenCalledTimes(1);
});

test("the first release is published the same way", async () => {
  const { actions, sent } = setUp({ ...github([]), [`POST ${RELEASES}`]: { id: 1, tag_name: "v1.0.0" } });
  await actions.release(project(), { tag: "v1.0.0" });
  expect(sent()[0]?.body).toEqual({
    tag_name: "v1.0.0",
    generate_release_notes: true,
    draft: false,
    prerelease: false,
  });
});

test("releasing a tag that is no longer the next one is refused", async () => {
  const { actions, sent } = setUp(releaseRoutes());
  await expect(actions.release(project(), { tag: "v1.2.0" })).rejects.toThrow(
    "The next release is v1.3.0 now, not v1.2.0. Refresh the dashboard.",
  );
  expect(sent()).toEqual([]);
});

test("a release whose publishing failed says it may have gone through", async () => {
  const { actions } = setUp(releaseRoutes({ [`POST ${RELEASES}`]: () => new Response(null, { status: 502 }) }));
  await expect(actions.release(project(), { tag: "v1.3.0" })).rejects.toThrow(
    "GitHub is having trouble (502). It may have gone through: check GitHub before trying again.",
  );
});

const promotable = project({ promoteWorkflow: 31 });
const promoteRoutes = (more: Record<string, unknown> = {}) => ({
  [`GET repos/${REPO}/actions/workflows/31`]: { id: 31, path: PROMOTE_WORKFLOW, state: "active" },
  [`GET ${RELEASES}/tags/v1.2.3`]: { tag_name: "v1.2.3" },
  // The branch the workflow is started on is asked for at that moment.
  [`GET repos/${REPO}`]: { default_branch: "trunk" },
  [`POST repos/${REPO}/actions/workflows/31/dispatches`]: () => new Response(null, { status: 204 }),
  ...more,
});

test("promoting checks the workflow and the release, then starts the workflow with the tag", async () => {
  const { actions, sent, dashboard } = setUp(promoteRoutes());
  await actions.promote(promotable, "v1.2.3");
  expect(sent()).toEqual([
    {
      method: "POST",
      path: `repos/${REPO}/actions/workflows/31/dispatches`,
      body: { ref: "trunk", inputs: { tag: "v1.2.3" } },
    },
  ]);
  expect(dashboard.changed).not.toHaveBeenCalled();
});

test.each([
  [
    "a tag that isn't a plain release",
    promotable,
    "v1.2.3-rc.1",
    {},
    "Only a release tag like v1.2.3 can be promoted.",
  ],
  [
    "a project without the workflow",
    project(),
    "v1.2.3",
    {},
    `This project has no active ${PROMOTE_WORKFLOW}. Refresh the dashboard.`,
  ],
  [
    "a workflow that was turned off",
    promotable,
    "v1.2.3",
    { [`GET repos/${REPO}/actions/workflows/31`]: { id: 31, path: PROMOTE_WORKFLOW, state: "disabled_manually" } },
    `This project has no active ${PROMOTE_WORKFLOW}. Refresh the dashboard.`,
  ],
  [
    "a tag that is no published release",
    promotable,
    "v1.2.4",
    {},
    "v1.2.4 is not a published release. Refresh the dashboard.",
  ],
])("promoting is refused for %s", async (_, which, tag, more, message) => {
  const { actions, sent } = setUp(promoteRoutes(more));
  await expect(actions.promote(which, tag)).rejects.toThrow(message);
  expect(sent()).toEqual([]);
});

const beta = project({ promoteWorkflow: 31, betaReleases: true });
const betaRoutes = (more: Record<string, unknown> = {}) => ({
  ...github([
    { tag_name: "beta", draft: false },
    { tag_name: "v2.93.0-beta", draft: false },
    { tag_name: "v2.92.1", draft: false },
    { tag_name: "v2.92.1-beta", draft: false },
    { tag_name: "v2.91.0", draft: false },
  ]),
  [`POST ${RELEASES}`]: { id: 1, tag_name: "v2.94.0-beta" },
  [`GET repos/${REPO}/actions/workflows/31`]: { id: 31, path: PROMOTE_WORKFLOW, state: "active" },
  [`GET repos/${REPO}`]: { default_branch: "main" },
  [`POST repos/${REPO}/actions/workflows/31/dispatches`]: () => new Response(null, { status: 204 }),
  ...more,
});

test("a project that releases betas creates the next minor as a beta pre-release, never the latest", async () => {
  const { actions, sent, asked } = setUp(betaRoutes());
  // Above every version, betas too; the rolling `beta` release is no version.
  expect(await actions.nextRelease(beta)).toEqual({ tag: "v2.94.0-beta" });
  expect(requests(asked)).toEqual([`GET ${TAGS}?per_page=100`, `GET ${RELEASES}/tags/v2.93.0-beta`]);
  await actions.release(beta, { tag: "v2.94.0-beta" });
  expect(sent()).toEqual([
    {
      method: "POST",
      path: RELEASES,
      body: {
        tag_name: "v2.94.0-beta",
        generate_release_notes: true,
        draft: false,
        prerelease: true,
        make_latest: "false",
      },
    },
  ]);
});

const COMMIT = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
const MOVED = "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c";
const BETA_BODY = {
  tag_name: "v2.94.0-beta",
  generate_release_notes: true,
  draft: false,
  prerelease: true,
  make_latest: "false",
};
const signs = async (): Promise<SigningSettings> => ({ passkey: pretend.passkey, repos: [REPO] });

type TagBody = { tag: string; message: string; object: string; type: string; tagger: Record<string, string> };

/** The hash of the tag GitHub makes of a `git/tags` request, if it writes it as git does and changes nothing. */
function stored(body: TagBody): Promise<string> {
  const seconds = Date.parse(body.tagger.date ?? "") / 1000;
  return tagObjectId(
    `object ${body.object}\ntype ${body.type}\ntag ${body.tag}\n` +
      `tagger ${body.tagger.name} <${body.tagger.email}> ${seconds} +0000\n\n${body.message}`,
  );
}

/** A beta project whose releases are signed: what is read for the tag, and a GitHub that keeps the tag as sent. */
const signedRoutes = (more: Record<string, unknown> = {}): Record<string, unknown> =>
  betaRoutes({
    [`GET repos/${REPO}/commits/main`]: {
      sha: COMMIT,
      commit: { message: "Merge pull request #12 from octocat/rain\n\nCount the rain" },
    },
    "GET user": { id: 1, login: "octocat" },
    [`POST repos/${REPO}/git/tags`]: async (body: TagBody) =>
      Response.json({ sha: await stored(body) }, { status: 201 }),
    [`POST repos/${REPO}/git/refs`]: { ref: "refs/tags/v2.94.0-beta" },
    ...more,
  });

/** The draft of a signed project's next release, checked to be one that is signed. */
async function drafted(actions: ReturnType<typeof setUp>["actions"]): Promise<ReleaseDraft> {
  const draft = await actions.nextRelease(beta);
  expect(draft.signing?.text.commit).toBe(COMMIT);
  return draft;
}

test("a signed project's next release is drafted with everything its signature needs, after the relay was asked", async () => {
  const { actions, asked, sign } = setUp(signedRoutes(), signs);
  const draft = await actions.nextRelease(beta);
  expect(draft).toMatchObject({
    tag: "v2.94.0-beta",
    signing: {
      text: {
        name: "v2.94.0-beta",
        commit: COMMIT,
        tagger: { name: "octocat", email: "1+octocat@users.noreply.github.com" },
        at: 1_798_837_200,
      },
      commitTitle: "Merge pull request #12 from octocat/rain",
      passkey: pretend.passkey,
    },
  });
  // Only read so far: the passkey is asked once the person has agreed.
  expect(asked.every((one) => one.method === "GET")).toBe(true);
  // The commit and the user are asked for while the tag is still being worked out, not after it.
  const order = requests(asked);
  expect([...order].sort()).toEqual(
    [
      `GET ${TAGS}?per_page=100`,
      `GET ${RELEASES}/tags/v2.93.0-beta`,
      `GET repos/${REPO}`,
      `GET repos/${REPO}/commits/main`,
      "GET user",
    ].sort(),
  );
  expect(order.indexOf("GET user")).toBeLessThan(order.indexOf(`GET ${RELEASES}/tags/v2.93.0-beta`));
  expect(order.indexOf(`GET repos/${REPO}`)).toBeLessThan(order.indexOf(`GET ${RELEASES}/tags/v2.93.0-beta`));
  expect(sign).not.toHaveBeenCalled();
});

test("which projects sign goes by the repository's name, however it is capitalised", async () => {
  const { actions } = setUp(signedRoutes(), async () => ({
    passkey: pretend.passkey,
    repos: ["Octocat/Weather-Station"],
  }));
  expect((await actions.nextRelease(beta)).signing).toBeDefined();
});

test("a signed release signs, pushes the tag, then publishes it", async () => {
  const { actions, sent, sign, dashboard } = setUp(signedRoutes(), signs);
  const draft = await drafted(actions);
  await actions.release(beta, draft);
  expect(sign).toHaveBeenCalledExactlyOnceWith(pretend.passkey, draft.signing?.challenge);
  expect(sent().map((one) => one.path)).toEqual([`repos/${REPO}/git/tags`, `repos/${REPO}/git/refs`, RELEASES]);
  const [tag, ref, release] = sent();
  expect(tag?.body).toMatchObject({
    tag: "v2.94.0-beta",
    object: COMMIT,
    type: "commit",
    tagger: { name: "octocat", email: "1+octocat@users.noreply.github.com", date: "2027-01-01T21:00:00Z" },
  });
  expect((tag?.body as TagBody | undefined)?.message).toMatch(
    /^v2\.94\.0-beta\n-----BEGIN SSH SIGNATURE-----\n[A-Za-z0-9+/=\n]+\n-----END SSH SIGNATURE-----$/,
  );
  expect(ref?.body).toEqual({ ref: "refs/tags/v2.94.0-beta", sha: await stored(tag?.body as TagBody) });
  // The same as for an unsigned beta: GitHub uses the tag that exists.
  expect(release?.body).toEqual(BETA_BODY);
  expect(dashboard.changed).toHaveBeenCalledExactlyOnceWith({ kind: "release", repo: REPO });
});

test("the passkey is asked before anything goes to GitHub", async () => {
  const { actions, asked, sign } = setUp(signedRoutes(), signs);
  const draft = await drafted(actions);
  const before = asked.length;
  let answer: (signature: string) => void = () => {};
  sign.mockImplementationOnce(
    (passkey, challenge) =>
      new Promise((resolve) => {
        answer = () => resolve(sshSignature(passkey, challenge, pretend.assert(challenge)));
      }),
  );

  const releasing = actions.release(beta, draft);
  // Within the call itself, which is within the click: Safari only shows the prompt for a click that just happened.
  expect(sign).toHaveBeenCalledOnce();
  await new Promise((resolve) => setTimeout(resolve, 10));
  // While the prompt is open, nothing is asked of GitHub, not even to read.
  expect(asked.length).toBe(before);

  answer("");
  await releasing;
  expect(asked.length).toBeGreaterThan(before);
});

test("a cancelled signature releases nothing", async () => {
  const { actions, asked, sent, sign, dashboard } = setUp(signedRoutes(), signs);
  const draft = await drafted(actions);
  const before = asked.length;
  sign.mockRejectedValueOnce(new Error("Signing was cancelled or ran out of time."));
  await expect(actions.release(beta, draft)).rejects.toThrow(/^Signing was cancelled or ran out of time\.$/);
  expect(sent()).toEqual([]);
  expect(asked.length).toBe(before);
  expect(dashboard.changed).not.toHaveBeenCalled();
});

test("main moving on doesn't change what is released", async () => {
  const routes = signedRoutes();
  const { actions, asked, sent } = setUp(routes, signs);
  const draft = await drafted(actions);
  const before = asked.length;
  routes[`GET repos/${REPO}/commits/main`] = { sha: MOVED, commit: { message: "Something nobody was asked about" } };

  await actions.release(beta, draft);
  expect((sent()[0]?.body as TagBody | undefined)?.object).toBe(COMMIT);
  expect(JSON.stringify(sent())).not.toContain(MOVED);
  // The head isn't even read again, and the release names no branch: GitHub takes the tag, which is of that commit.
  expect(asked.slice(before).map((one) => one.path)).not.toContain(`repos/${REPO}/commits/main`);
  expect(sent()[2]?.body).toEqual(BETA_BODY);
});

test("a tag taken while signing is refused", async () => {
  const routes = signedRoutes();
  const { actions, sent } = setUp(routes, signs);
  const draft = await drafted(actions);
  Object.assign(routes, github([{ tag_name: "v2.94.0-beta", draft: false }]));
  await expect(actions.release(beta, draft)).rejects.toThrow(
    "The next release is v2.95.0-beta now, not v2.94.0-beta. Refresh the dashboard.",
  );
  expect(sent()).toEqual([]);
});

test("a tag of that name pushed while signing, with no release, is refused too", async () => {
  const routes = signedRoutes();
  const { actions, sent } = setUp(routes, signs);
  const draft = await drafted(actions);
  (routes[`GET ${TAGS}`] as { ref: string }[]).push({ ref: "refs/tags/v2.94.0-beta" });
  await expect(actions.release(beta, draft)).rejects.toThrow(
    "Tag v2.94.0-beta already exists. Resolve it on GitHub before releasing.",
  );
  expect(sent()).toEqual([]);
});

test("whether a project signs is the relay's to say, and GitHub is asked nothing for it", async () => {
  const { actions, asked } = setUp(signedRoutes(), signs);
  expect(await actions.signsReleases(beta)).toBe(true);
  // GitHub's names ignore case.
  expect(await actions.signsReleases(project({ repo: REPO.toUpperCase() }))).toBe(true);
  expect(await actions.signsReleases(project({ repo: "octocat/other", name: "other" }))).toBe(false);
  expect(await setUp(releaseRoutes()).actions.signsReleases(project())).toBe(false);
  expect(asked).toEqual([]);
  const unreachable = setUp(signedRoutes(), async () => {
    throw new Error(UNREACHABLE);
  });
  await expect(unreachable.actions.signsReleases(beta)).rejects.toThrow(UNREACHABLE);
  expect(unreachable.asked).toEqual([]);
});

test("a relay that doesn't answer stops the release", async () => {
  const unreachable = async () => {
    throw new Error(UNREACHABLE);
  };
  // Signed or not isn't known, so neither kind of project is released.
  for (const which of [beta, project()]) {
    const { actions, asked, sent } = setUp({ ...signedRoutes(), ...releaseRoutes() }, unreachable);
    await expect(actions.nextRelease(which)).rejects.toThrow(UNREACHABLE);
    // Nor by a caller that skips the draft.
    await expect(actions.release(which, { tag: "v1.3.0" })).rejects.toThrow(UNREACHABLE);
    expect(sent()).toEqual([]);
    expect(asked).toEqual([]);
  }
});

test("a project that signs, with no passkey set", async () => {
  const { actions, sent } = setUp(signedRoutes(), async () => ({ passkey: undefined, repos: [REPO] }));
  await expect(actions.nextRelease(beta)).rejects.toThrow(
    "This project's releases are signed, but the relay has no passkey.",
  );
  expect(sent()).toEqual([]);
});

test("a project that signs is never released without its signature", async () => {
  const { actions, sent, sign } = setUp(signedRoutes(), signs);
  await expect(actions.release(beta, { tag: "v2.94.0-beta" })).rejects.toThrow(
    "This project's releases are signed. Refresh the dashboard and release again.",
  );
  // Nor with a signature made for another tag than the one released.
  const draft = await drafted(actions);
  await expect(actions.release(beta, { ...draft, tag: "v2.95.0-beta" })).rejects.toThrow(
    "The signature is for v2.94.0-beta, not v2.95.0-beta. Refresh the dashboard.",
  );
  expect(sign).not.toHaveBeenCalled();
  expect(sent()).toEqual([]);
});

test("a tag GitHub stored differently is not released", async () => {
  const { actions, sent, dashboard } = setUp(
    signedRoutes({ [`POST repos/${REPO}/git/tags`]: { sha: "0".repeat(40) } }),
    signs,
  );
  await expect(actions.release(beta, await drafted(actions))).rejects.toThrow(
    "GitHub changed the signed tag, so its signature no longer holds. Nothing was released.",
  );
  expect(sent().map((one) => one.path)).toEqual([`repos/${REPO}/git/tags`]);
  expect(dashboard.changed).not.toHaveBeenCalled();
});

test("a signed tag whose release failed says so", async () => {
  const { actions, sent, dashboard } = setUp(
    signedRoutes({ [`POST ${RELEASES}`]: () => Response.json({ message: "Validation Failed" }, { status: 422 }) }),
    signs,
  );
  await expect(actions.release(beta, await drafted(actions))).rejects.toThrow(
    "v2.94.0-beta is signed and pushed, but its release wasn't published: GitHub refused: Validation Failed. " +
      "Publish it from the tag on GitHub.",
  );
  expect(sent().map((one) => one.path)).toEqual([`repos/${REPO}/git/tags`, `repos/${REPO}/git/refs`, RELEASES]);
  // The tag has started the project's workflows, so there is something new to read.
  expect(dashboard.changed).toHaveBeenCalledExactlyOnceWith({ kind: "release", repo: REPO });
});

test("Promote to prod picks the newest beta and starts Promote with it as its beta input", async () => {
  const { actions, sent } = setUp(betaRoutes());
  expect(await actions.nextPromotion(beta)).toBe("v2.93.0-beta");
  await actions.promote(beta, "v2.93.0-beta");
  expect(sent()).toEqual([
    {
      method: "POST",
      path: `repos/${REPO}/actions/workflows/31/dispatches`,
      body: { ref: "main", inputs: { beta: "v2.93.0-beta" } },
    },
  ]);
  await expect(actions.promote(beta, "v2.93.0")).rejects.toThrow(
    "Only a beta release tag like v1.2.3-beta can be promoted.",
  );
});

test("Promote to prod says so when the newest beta is out already, or there is none", async () => {
  const promoted = setUp(
    betaRoutes({
      [`GET ${RELEASES}`]: [
        { tag_name: "v2.92.1", draft: false },
        { tag_name: "v2.92.1-beta", draft: false },
      ],
    }),
  );
  await expect(promoted.actions.nextPromotion(beta)).rejects.toThrow(
    "v2.92.1-beta is out as v2.92.1 already. Create a new beta to promote.",
  );
  const none = setUp(betaRoutes({ [`GET ${RELEASES}`]: [{ tag_name: "v1.0.0", draft: false }] }));
  await expect(none.actions.nextPromotion(beta)).rejects.toThrow(
    "There is no beta release to promote. Create a beta first.",
  );
});

test("the newest beta goes by version, then beta number; its stable release drops the -beta", () => {
  expect(latestBeta(["v1.2.0-beta", "v1.2.0-beta.3", "v1.2.0-beta.2", "v1.10.0", "beta", "v1.1.9-beta.9"])).toBe(
    "v1.2.0-beta.3",
  );
  expect(latestBeta(["v1.2.0", "dev"])).toBeUndefined();
  expect(stableOf("v1.2.0-beta")).toBe("v1.2.0");
  expect(stableOf("v1.2.0-beta.3")).toBe("v1.2.0");
});

test("GitHub's refusals are said in words for the user", async () => {
  const refused = setUp({
    [`GET ${RUN}`]: { id: 1, name: "Release", status: "completed", conclusion: "failure" },
    [`POST ${RUN}/rerun-failed-jobs`]: () => Response.json({ message: "Must have admin rights" }, { status: 403 }),
  });
  await expect(refused.actions.rerunFailed(failedRun)).rejects.toThrow("GitHub refused: Must have admin rights.");

  // Each write says which permission it takes, should the app not have it.
  const notAllowed = setUp({
    [`GET ${RUN}`]: { id: 1, name: "Release", path: FILE, status: "waiting", conclusion: null },
    [`GET ${RUN}/pending_deployments`]: pending(),
    [`POST ${RUN}/pending_deployments`]: () =>
      Response.json({ message: "Resource not accessible by integration" }, { status: 403 }),
  });
  await expect(notAllowed.actions.review(waitingRun, production, "approved")).rejects.toThrow(
    "The GitHub App isn't allowed to do this. It needs Deployments with write access.",
  );

  const forbiddenRead = setUp({ [`GET ${RUN}`]: () => new Response(null, { status: 403 }) });
  await expect(forbiddenRead.actions.rerunFailed(failedRun)).rejects.toThrow(/^GitHub refused \(403\)\.$/);

  const limited = setUp({
    [`GET ${RUN}`]: () => Response.json({}, { status: 429, headers: { "retry-after": "60" } }),
  });
  await expect(limited.actions.rerunFailed(failedRun)).rejects.toThrow("GitHub's rate limit is used up.");

  const unreachable = setUp({
    [`GET ${RUN}`]: { id: 1, name: "Release", status: "completed", conclusion: "failure" },
    [`POST ${RUN}/rerun-failed-jobs`]: () => {
      throw new TypeError("Failed to fetch");
    },
  });
  await expect(unreachable.actions.rerunFailed(failedRun)).rejects.toThrow(
    "GitHub couldn't be reached. It may have gone through: check GitHub before trying again.",
  );

  // A read that fails before anything was sent can't have done anything.
  const down = setUp({ [`GET ${RUN}`]: () => new Response(null, { status: 503 }) });
  await expect(down.actions.rerunFailed(failedRun)).rejects.toThrow(/^GitHub is having trouble \(503\)\.$/);
});

test("anything else is described as the dashboard describes a failed read", () => {
  expect(describeAction(new Error("odd"))).toBe("GitHub couldn't be reached.");
});
