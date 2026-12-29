import { expect, test } from "vitest";
import { parseRawGitHubImageUrl, parseScreenshotComment } from "./screenshot_comment.ts";

const REPO = "nvor-labs/the-max-mix";
const SHA = "adaa7666ffd0d9542aa4b77d13dfca6a5a6ad9c2";
const RAW = `https://raw.githubusercontent.com/${REPO}`;
const FOLDER = "pr-1086/52382853024-1";
const image = (alt: string, url: string) => `<a href="${url}"><img src="${url}" alt="${alt}" width="300"></a>`;
const table = (title: string, baseline: string, actual: string, diff: string) => `**${title}**

| Baseline | This PR | Difference |
|---|---|---|
| ${baseline} | ${actual} | ${diff} |
`;

// The comment on nvor-labs/the-max-mix#1086, with fewer of its tests listed.
const VISUAL = `${RAW}/gh-pages/${FOLDER}/visual/web/src/components/SettingsPanel.visual.test.tsx`;
const BASELINE = `${RAW}/${SHA}/web/src/components/__screenshots__/SettingsPanel.visual.test.tsx/settings-wifi.png`;
const WIFI = table(
  "settings-wifi (SettingsPanel.visual.test.tsx)",
  image("expected", BASELINE),
  image("actual", `${VISUAL}/settings-wifi-actual.png`),
  image("diff", `${VISUAL}/settings-wifi-diff.png`),
);
const comment = (screenshots: string) => `<!-- playwright-screenshots -->
### Browser tests

The end-to-end tests passed. [Open the full report](https://nvor-labs.github.io/the-max-mix/${FOLDER}/report/) for every test.

#### Tests for this change

| Area | Tests | Report |
|---|---|---|
| Settings | 2 tests, all passed | [@settings](https://nvor-labs.github.io/the-max-mix/${FOLDER}/report/#?q=%40settings) |
| Layout | none yet |  |

**No browser test covers Layout yet.** A change there is checked by the unit tests only.

#### Screenshots

${screenshots}
`;
const failing = (blocks: string) =>
  comment(`#### Screens that don't match their baseline

To commit the new images as the baselines, add the \`accept-screenshots\` label.

${blocks}`);
const parse = (body: string) => parseScreenshotComment(body, REPO, 1086);

test("reads a mismatch, with the run and commit it is of, from the comment CI posts", () => {
  const folder = "web/src/components";
  expect(parse(failing(WIFI))).toEqual({
    reportUrl: `https://nvor-labs.github.io/the-max-mix/${FOLDER}/report/`,
    runId: 52382853024,
    runAttempt: 1,
    headSha: SHA,
    mismatches: [
      {
        id: "0:settings-wifi (SettingsPanel.visual.test.tsx)",
        title: "settings-wifi (SettingsPanel.visual.test.tsx)",
        name: "settings-wifi",
        suite: "SettingsPanel.visual.test.tsx",
        baseline: {
          repo: REPO,
          ref: SHA,
          path: `${folder}/__screenshots__/SettingsPanel.visual.test.tsx/settings-wifi.png`,
        },
        actual: {
          repo: REPO,
          ref: "gh-pages",
          path: `${FOLDER}/visual/${folder}/SettingsPanel.visual.test.tsx/settings-wifi-actual.png`,
        },
        diff: {
          repo: REPO,
          ref: "gh-pages",
          path: `${FOLDER}/visual/${folder}/SettingsPanel.visual.test.tsx/settings-wifi-diff.png`,
        },
        isNew: false,
      },
    ],
  });
});

test("reads several, of either kind of test, also where a name has spaces and folders and a side is missing", () => {
  const shot = `${RAW}/gh-pages/${FOLDER}/shots/setup-a (new) kiosk/wide/first step`;
  const report = parse(
    failing(
      `${table("wide/first step (setup-a (new) kiosk)", "none yet", image("actual", `${shot}-actual.png`), "")}\n${WIFI}`,
    ),
  );
  expect(report?.mismatches.map((one) => one.name)).toEqual(["wide/first step", "settings-wifi"]);
  expect(report?.mismatches[0]).toMatchObject({
    suite: "setup-a (new) kiosk",
    actual: { ref: "gh-pages", path: `${FOLDER}/shots/setup-a (new) kiosk/wide/first step-actual.png` },
    baseline: undefined,
    diff: undefined,
  });
});

// The comment devi's publish-screenshots.yml writes: no report to open, no difference images.
test("reads devi's comment, whose run is told by its images alone", () => {
  const repo = "nvor-labs/devi";
  const raw = `https://raw.githubusercontent.com/${repo}`;
  const folder = "pr-109/52418397128-1";
  const baseline = "app/shared/src/jvmTest/screenshots/devices.png";
  const body = `<!-- playwright-screenshots -->
### Screenshots

Drawn by [this run](https://github.com/${repo}/actions/runs/52418397128).

#### Screens that don't match their baseline

To commit the new images as the baselines, add the \`accept-screenshots\` label.

${table("devices (ScreenshotTest)", image("expected", `${raw}/${SHA}/${baseline}`), image("actual", `${raw}/gh-pages/${folder}/devices_actual.png`), "")}
${table("new-screen (ScreenshotTest)", "none yet", image("actual", `${raw}/gh-pages/${folder}/new-screen_actual.png`), "")}`;
  expect(parseScreenshotComment(body, repo, 109)).toEqual({
    reportUrl: undefined,
    runId: 52418397128,
    runAttempt: 1,
    headSha: SHA,
    mismatches: [
      {
        id: "0:devices (ScreenshotTest)",
        title: "devices (ScreenshotTest)",
        name: "devices",
        suite: "ScreenshotTest",
        baseline: { repo, ref: SHA, path: baseline },
        actual: { repo, ref: "gh-pages", path: `${folder}/devices_actual.png` },
        diff: undefined,
        isNew: false,
      },
      {
        id: "1:new-screen (ScreenshotTest)",
        title: "new-screen (ScreenshotTest)",
        name: "new-screen",
        suite: "ScreenshotTest",
        baseline: undefined,
        actual: { repo, ref: "gh-pages", path: `${folder}/new-screen_actual.png` },
        diff: undefined,
        isNew: true,
      },
    ],
  });
});

test("a screenshot is new where CI says it has no baseline yet, not where its baseline can't be told", () => {
  const reference = image("reference", `${VISUAL}/settings-new-reference.png`);
  const [fresh, unsafe] =
    parse(
      failing(
        `${table("settings-new (a.test.tsx)", "none yet", reference, "")}\n${table("settings-odd (a.test.tsx)", image("expected", "https://example.com/a.png"), reference, "")}`,
      ),
    )?.mismatches ?? [];
  expect(fresh).toMatchObject({ isNew: true, baseline: undefined, diff: undefined });
  expect(fresh?.actual?.path).toMatch(/settings-new-reference\.png$/);
  expect(unsafe).toMatchObject({ isNew: false, baseline: undefined });
});

test("the baselines the pull request already changes are no mismatches", () => {
  const changed = `#### Baselines this PR changes

**SettingsPanel.visual.test.tsx/settings-home.png**

| Before | After |
|---|---|
| ${image("before", BASELINE)} | ${image("after", BASELINE)} |
`;
  expect(parse(failing(`${WIFI}\n${changed}`))?.mismatches.map((one) => one.name)).toEqual(["settings-wifi"]);
  expect(parse(comment(`No screen differs from its baseline.\n\n${changed}`))?.mismatches).toEqual([]);
});

test("a comment without differences still says which run it is of", () => {
  expect(parse(comment("No screen differs from its baseline."))).toMatchObject({
    runId: 52382853024,
    runAttempt: 1,
    headSha: undefined,
    mismatches: [],
  });
});

test("a mismatch whose images can't be read is still told of", () => {
  const [one] = parse(failing("**odd | name (a.test.tsx)**\n\nSomething else."))?.mismatches ?? [];
  expect(one).toMatchObject({ name: "odd | name", suite: "a.test.tsx", isNew: false, actual: undefined });
});

test("a heading without a test's name after it is the name", () => {
  const names = (title: string) =>
    parse(failing(table(title, "", "", "")))?.mismatches.map((one) => [one.name, one.suite]);
  expect(names("settings")).toEqual([["settings", undefined]]);
  expect(names("a) b)")).toEqual([["a) b)", undefined]]);
  expect(names("(all)")).toEqual([["(all)", undefined]]);
});

test("only a comment with the marker is one of CI's", () => {
  expect(parse(failing(WIFI).replace("<!-- playwright-screenshots -->", ""))).toBeUndefined();
  expect(parse(`Look: ${failing(WIFI)}`)).toBeUndefined();
});

test("a run is only told from this pull request's folder", () => {
  expect(parseScreenshotComment(failing(WIFI), REPO, 7)).toMatchObject({ runId: undefined, headSha: SHA });
});

test("takes an image of the repository, at a commit or on gh-pages, whatever the case of its name", () => {
  expect(parseRawGitHubImageUrl(BASELINE.replace("nvor-labs", "NVOR-Labs"), REPO)).toMatchObject({
    repo: REPO,
    ref: SHA,
  });
  expect(parseRawGitHubImageUrl(`${RAW}/gh-pages/pr-1/a%20b/c d.png`, REPO)?.path).toBe("pr-1/a b/c d.png");
});

test.each([
  ["another host", `https://example.com/${REPO}/gh-pages/a.png`],
  ["a host that only starts alike", `https://raw.githubusercontent.com.example.com/${REPO}/gh-pages/a.png`],
  ["a sign-in before the host", `https://raw.githubusercontent.com@example.com/${REPO}/gh-pages/a.png`],
  ["plain http", `http://raw.githubusercontent.com/${REPO}/gh-pages/a.png`],
  ["another repository", "https://raw.githubusercontent.com/nvor-labs/other/gh-pages/a.png"],
  ["another branch", `${RAW}/main/a.png`],
  ["a file that isn't an image", `${RAW}/gh-pages/a.html`],
  ["no file", `${RAW}/gh-pages`],
  ["a way up", `${RAW}/gh-pages/a/../../b.png`],
  ["an encoded way up", `${RAW}/gh-pages/%2e%2e/b.png`],
  ["a way up behind an encoded slash", `${RAW}/gh-pages/..%2F..%2Fb.png`],
  ["a backslash", `${RAW}/gh-pages/..%5Cb.png`],
  ["an empty part", `${RAW}/gh-pages//b.png`],
  ["a broken encoding", `${RAW}/gh-pages/100%/b.png`],
  ["a query", `${RAW}/gh-pages/b.html?x=.png`],
  ["nothing", ""],
])("refuses %s", (_what, url) => {
  expect(parseRawGitHubImageUrl(url, REPO)).toBeUndefined();
});
