// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/preact";
import { useState } from "preact/hooks";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  PullRequest,
  RepoImageRef,
  ScreenshotDiffResult,
  ScreenshotMismatch,
  ScreenshotReport,
  ScreenshotsState,
} from "../model.ts";
import { ACCEPTING_POLL_MS, ActionsContext, useAction, useScreenshots } from "./actions.tsx";
import { PUBLISH_POLL_LIMIT, PUBLISH_POLL_MS, ScreenshotReview } from "./ScreenshotReview.tsx";
import { pull } from "./testing.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const at = (path: string): RepoImageRef => ({ repo: "octocat/weather-station", ref: "gh-pages", path });
const mismatch = (name: string, fields: Partial<ScreenshotMismatch> = {}): ScreenshotMismatch => ({
  id: name,
  title: `${name} (Map.visual.test.tsx)`,
  name,
  suite: "Map.visual.test.tsx",
  baseline: at(`${name}.png`),
  actual: at(`${name}-actual.png`),
  diff: at(`${name}-diff.png`),
  isNew: false,
  ...fields,
});
const fresh = mismatch("compass", { baseline: undefined, diff: undefined, isNew: true });
const report = (...mismatches: ScreenshotMismatch[]): ScreenshotReport => ({
  commentUrl: "https://github.com/octocat/weather-station/pull/1#issuecomment-1",
  reportUrl: "https://octocat.github.io/weather-station/pr-1/7-1/report/",
  mismatches,
});
const ready = (...mismatches: ScreenshotMismatch[]): ScreenshotDiffResult => ({
  status: "ready",
  report: report(...mismatches),
});
const HEAD = "abc1234def";
const failing = (sha = HEAD) => pull({ sha, checks: [{ name: "visual", state: "failed", url: undefined }] });

/**
 * The dialog as its hosts open it, on a pull request whose differences and state the test steers. With `closes`, the
 * host takes it away when it asks to close, says what the action it keeps went through, and can open it again.
 */
function setUp(first: ScreenshotDiffResult | Error, state: ScreenshotsState = "new", closes = false) {
  const now = { result: first, state };
  const service = {
    read: vi.fn(async (_pull: PullRequest) => {
      if (now.result instanceof Error) throw now.result;
      return now.result;
    }),
    image: vi.fn(async (ref: RepoImageRef) => ({ url: `data:image/png;base64,${ref.path}`, bytes: 2048 })),
  };
  const pulls = {
    setAutoMerge: vi.fn(),
    merge: vi.fn(),
    updateBranch: vi.fn(),
    requestRebase: vi.fn(),
    screenshots: vi.fn(async () => now.state),
    acceptScreenshots: vi.fn(async (_pull: PullRequest) => {}),
    screenshotsEnded: vi.fn(async (): Promise<string | undefined> => undefined),
  };
  const onClose = vi.fn();
  const actions = { pulls, screenshots: service };
  function Host({ shown }: { shown: PullRequest }) {
    const screenshots = useScreenshots(shown, pulls);
    const action = useAction();
    const [open, setOpen] = useState(true);
    if (!closes) return <ScreenshotReview pull={shown} screenshots={screenshots} action={action} onClose={onClose} />;
    return open ? (
      <ScreenshotReview
        pull={shown}
        screenshots={screenshots}
        action={action}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
      />
    ) : (
      <>
        {action.problem && <p role="alert">{action.problem}</p>}
        <button type="button" disabled={action.busy !== undefined} onClick={() => setOpen(true)}>
          {action.busy ? "Accepting…" : "Review screenshots"}
        </button>
      </>
    );
  }
  const page = (shown: PullRequest) => (
    <ActionsContext.Provider value={actions}>
      <Host shown={shown} />
    </ActionsContext.Provider>
  );
  const view = render(page(failing()));
  return {
    now,
    service,
    pulls,
    onClose,
    show: async (shown: PullRequest) => {
      view.rerender(page(shown));
      await settle();
    },
  };
}
/** Lets `ms` pass, and what then follows from it: an answer is drawn, which asks for the images, which are drawn. */
async function settle(ms = 0) {
  for (const wait of [ms, 0, 0, 0]) await act(async () => void (await vi.advanceTimersByTimeAsync(wait)));
}
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const accept = () => screen.queryByRole("button", { name: "Accept screenshots" }) as HTMLButtonElement | null;
const images = () => screen.queryAllByRole("img").map((image) => image.getAttribute("alt"));
const loaded = (alt: string, width: number, height: number) => {
  const image = screen.getByAltText(alt);
  Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
  fireEvent.load(image);
};

test("shows a screenshot's baseline, this pull request's and the difference side by side", async () => {
  const { service } = setUp(ready(mismatch("legend")));
  expect(screen.getByText("Reading CI's screenshots…")).toBeTruthy();
  await settle();
  expect(images()).toEqual(["legend, baseline", "legend, this PR", "legend, difference"]);
  expect(screen.getByRole("link", { name: /Playwright report/ }).getAttribute("href")).toContain("/pr-1/7-1/report/");
  expect(screen.getByRole("link", { name: /Open on GitHub/ }).getAttribute("href")).toContain("#issuecomment-1");
  // One screenshot needs no list, and only its own images are read.
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(service.image).toHaveBeenCalledTimes(3);
});

test("says each image's size, and when the two differ in it", async () => {
  setUp(ready(mismatch("legend")));
  await settle();
  loaded("legend, baseline", 1280, 800);
  expect(screen.getByText("PNG · 1280 × 800 · 2.0 KB")).toBeTruthy();
  expect(screen.queryByText(/Sizes differ/)).toBeNull();
  loaded("legend, this PR", 1280, 820);
  expect(screen.getByText("Sizes differ: 1280 × 800 before, 1280 × 820 in this PR.")).toBeTruthy();
});

test("swipes between the two, by the slider or by dragging over the image", async () => {
  setUp(ready(mismatch("legend")));
  await settle();
  await click("Swipe");
  expect(images()).toEqual(["legend, this PR", "legend, baseline"]);
  const top = () => (screen.getByAltText("legend, baseline").parentElement as HTMLElement).style.clipPath;
  expect(top()).toBe("inset(0 50% 0 0)");
  const slider = screen.getByRole("slider", { name: "Baseline shown" });
  fireEvent.input(slider, { target: { value: "20" } });
  expect(top()).toBe("inset(0 80% 0 0)");
  const stage = document.querySelector(".shot-stage") as HTMLElement;
  stage.getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect;
  fireEvent.pointerDown(stage, { button: 0, clientX: 250 });
  expect(top()).toBe("inset(0 25% 0 0)");
  fireEvent.pointerMove(stage, { clientX: 900 });
  expect(top()).toBe("inset(0 0% 0 0)");
  fireEvent.pointerUp(stage);
  fireEvent.pointerMove(stage, { clientX: 100 });
  expect(top()).toBe("inset(0 0% 0 0)");
});

test("lays one over the other to fade between them, and shows CI's difference alone", async () => {
  setUp(ready(mismatch("legend")));
  await settle();
  await click("Onion skin");
  const over = () => (screen.getByAltText("legend, this PR").parentElement as HTMLElement).style.opacity;
  expect(over()).toBe("0.5");
  await click("100%");
  expect(over()).toBe("1");
  fireEvent.input(screen.getByRole("slider", { name: "This PR's opacity" }), { target: { value: "30" } });
  expect(over()).toBe("0.3");
  await click("Difference");
  expect(images()).toEqual(["legend, difference"]);
});

test("offers only the ways of comparing that its images allow", async () => {
  setUp(ready(mismatch("legend", { diff: undefined }), fresh));
  await settle();
  const pressed = () =>
    within(screen.getByRole("group", { name: "Comparison" }))
      .getAllByRole("button")
      .map((button) => button.textContent);
  expect(pressed()).toEqual(["Side by side", "Swipe", "Onion skin"]);
  expect(images()).toEqual(["legend, baseline", "legend, this PR"]);
  await click("Swipe");
  await click("Next");
  // A new screenshot has nothing to compare with.
  expect(screen.queryByRole("group", { name: "Comparison" })).toBeNull();
  expect(images()).toEqual(["compass, this PR"]);
  expect(screen.getByText("New screenshot, no baseline yet")).toBeTruthy();
});

test("moves between several by the list, the buttons and Alt with the arrows, which go no further than the dialog", async () => {
  const { service } = setUp(ready(mismatch("legend"), fresh));
  const outside = vi.fn();
  document.addEventListener("keydown", outside);
  await settle();
  const list = screen.getByRole("navigation", { name: "Changed screenshots" });
  const current = () => list.querySelector("[aria-current]")?.textContent;
  expect(current()).toContain("legend");
  expect(service.image).toHaveBeenCalledTimes(3);
  await click("Next");
  expect(current()).toContain("compass");
  expect(current()).toContain("New");
  expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowUp", altKey: true });
  expect(current()).toContain("legend");
  expect(outside).not.toHaveBeenCalled();
  document.removeEventListener("keydown", outside);
  fireEvent.click(within(list).getByRole("button", { name: /compass/ }));
  expect(current()).toContain("compass");
});

test("switches between fitting the window and the image's own size", async () => {
  setUp(ready(mismatch("legend")));
  await settle();
  const fits = () => document.querySelectorAll(".shot-fit").length;
  expect(fits()).toBe(3);
  await click("1:1");
  expect(fits()).toBe(0);
});

test("an image that can't be read says why, and Refresh reads everything again", async () => {
  const { service } = setUp(ready(mismatch("legend", { diff: undefined })));
  service.image.mockRejectedValueOnce(new Error("CI has replaced or removed this image."));
  await settle();
  expect(screen.getByText(/CI has replaced or removed this image\./)).toBeTruthy();
  await click("Refresh");
  expect(service.read).toHaveBeenCalledTimes(2);
  expect(images()).toEqual(["legend, baseline", "legend, this PR"]);
});

test("while CI is publishing nothing can be accepted, and the differences show once they are there", async () => {
  const { now, service } = setUp({ status: "publishing" });
  await settle();
  expect(screen.getByRole("status").textContent).toContain("Waiting for CI to publish");
  expect(accept()?.disabled).toBe(true);
  await settle(PUBLISH_POLL_MS);
  expect(service.read).toHaveBeenCalledTimes(2);
  now.result = ready(mismatch("legend"));
  await settle(PUBLISH_POLL_MS);
  expect(images()).toHaveLength(3);
  expect(accept()?.disabled).toBe(false);
  await settle(PUBLISH_POLL_MS * 3);
  expect(service.read).toHaveBeenCalledTimes(3);
});

test("waiting for CI ends after a while, and when the dialog closes", async () => {
  const { service } = setUp({ status: "publishing" });
  await settle();
  for (let polls = 0; polls < PUBLISH_POLL_LIMIT + 5; polls++) await settle(PUBLISH_POLL_MS);
  expect(service.read).toHaveBeenCalledTimes(PUBLISH_POLL_LIMIT + 1);
  expect(screen.getByRole("status").textContent).toContain("taking longer than usual");
  await click("Refresh");
  expect(service.read).toHaveBeenCalledTimes(PUBLISH_POLL_LIMIT + 2);
  cleanup();
  await vi.advanceTimersByTimeAsync(PUBLISH_POLL_MS * 3);
  expect(service.read).toHaveBeenCalledTimes(PUBLISH_POLL_LIMIT + 2);
});

test("an earlier run's screenshots are shown as such, and can't be accepted", async () => {
  setUp({ status: "stale", report: report(mismatch("legend")), runUrl: "https://github.com/run/7" });
  await settle();
  expect(screen.getByRole("alert").textContent).toContain("from an earlier commit or run, not from abc1234");
  expect(images()).toHaveLength(3);
  expect(accept()?.disabled).toBe(true);
});

test("where CI publishes no differences, the new screenshots can still be accepted", async () => {
  setUp({ status: "unavailable", reason: "CI published no screenshot differences for this commit." });
  await settle();
  expect(screen.getByText(/CI published no screenshot differences/)).toBeTruthy();
  expect(screen.getByText(/can still be accepted/)).toBeTruthy();
  expect(accept()?.disabled).toBe(false);
});

test("differences without new screenshots offer nothing to accept, and say why", async () => {
  setUp(ready(mismatch("legend")), "diff");
  await settle();
  expect(accept()).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("no new screenshots to accept");
});

test("when GitHub won't say, that is said and nothing can be accepted", async () => {
  const { now } = setUp(new Error("GitHub couldn't be reached."));
  await settle();
  expect(screen.getByRole("alert").textContent).toContain("GitHub couldn't be reached.");
  expect(accept()?.disabled).toBe(true);
  now.result = ready(mismatch("legend"));
  await click("Refresh");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(accept()?.disabled).toBe(false);
});

async function acceptNow() {
  await click("Accept screenshots");
  await click("Confirm: commit new screenshots");
}

test("accepts the commit it shows, waits for CI, and says when the branch has moved on", async () => {
  const { now, pulls, service, show, onClose } = setUp(ready(mismatch("legend")));
  await settle();
  now.state = "accepting";
  await acceptNow();
  expect(pulls.acceptScreenshots).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sha: HEAD }));
  // It asks to close as soon as it is confirmed; this host keeps it open, to show what it says if opened meanwhile.
  expect(onClose).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Accepting…" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("CI is committing the new screenshots");
  now.state = "none";
  await show(pull({ sha: "fff9999aaa", checks: [{ name: "visual", state: "running", url: undefined }] }));
  // Someone may have pushed just then, so it isn't said for certain, and can be looked up.
  expect(screen.getByRole("status").textContent).toContain("moved on to fff9999 while CI was accepting");
  expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  // What was accepted stays in view. It was read as the dialog opened, and once more before it was accepted.
  expect(images()).toHaveLength(3);
  expect(service.read).toHaveBeenCalledTimes(2);
  expect(accept()).toBeNull();
});

test("says so when the workflow ended without accepting, and a later push isn't taken for its commit", async () => {
  const { now, pulls, show } = setUp(ready(mismatch("legend")));
  await settle();
  now.state = "accepting";
  await acceptNow();
  now.state = "new";
  pulls.screenshotsEnded.mockResolvedValue("No screenshots accepted. Someone pushed meanwhile.");
  await settle(ACCEPTING_POLL_MS);
  expect(screen.getByRole("alert").textContent).toContain("Someone pushed meanwhile.");
  await show(failing("fff9999aaa"));
  expect(screen.queryByText(/while CI was accepting/)).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("New commits arrived");
});

test("closes as soon as accepting is confirmed, and the accept goes on beneath it", async () => {
  let finish = () => {};
  const { pulls, onClose } = setUp(ready(mismatch("legend")), "new", true);
  pulls.acceptScreenshots.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
  await settle();
  await click("Accept screenshots");
  expect(onClose).not.toHaveBeenCalled();
  await click("Confirm: commit new screenshots");
  expect(onClose).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(pulls.acceptScreenshots).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sha: HEAD }));
  expect(screen.getByRole("button", { name: "Accepting…" })).toBeTruthy();
  await act(async () => finish());
  await settle();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("when CI ran again on the same commit, its new screenshots have to be seen before they are accepted", async () => {
  const ofAttempt = (runAttempt: number, name: string): ScreenshotDiffResult => ({
    status: "ready",
    report: { ...report(mismatch(name)), runId: 7, runAttempt },
  });
  const { now, pulls } = setUp(ofAttempt(1, "legend"), "new", true);
  await settle();
  now.result = ofAttempt(2, "scale");
  await acceptNow();
  expect(pulls.acceptScreenshots).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("CI ran again");
  await click("Review screenshots");
  expect(images()).toEqual(["scale, baseline", "scale, this PR", "scale, difference"]);
  await acceptNow();
  expect(pulls.acceptScreenshots).toHaveBeenCalledOnce();
});

test("a refusal to accept is said where the dialog was opened from, once it has closed", async () => {
  const { pulls } = setUp(ready(mismatch("legend")), "new", true);
  pulls.acceptScreenshots.mockRejectedValue(new Error("New commits were pushed."));
  await settle();
  await acceptNow();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("New commits were pushed.");
});

test("commits that arrive while it is open can't be accepted unseen", async () => {
  const { service, show, pulls } = setUp(ready(mismatch("legend")));
  await settle();
  await show(failing("fff9999aaa"));
  expect(screen.getByRole("alert").textContent).toContain("New commits arrived");
  expect(accept()?.disabled).toBe(true);
  // The ones on screen stay until asked for.
  expect(service.read).toHaveBeenCalledOnce();
  await click("Refresh");
  expect(service.read).toHaveBeenLastCalledWith(expect.objectContaining({ sha: "fff9999aaa" }));
  expect(screen.queryByRole("alert")).toBeNull();
  await acceptNow();
  expect(pulls.acceptScreenshots).toHaveBeenCalledWith(expect.objectContaining({ sha: "fff9999aaa" }));
});

test("the dashboard reading the same commit again neither reads the screenshots again nor moves the selection", async () => {
  const { service, show } = setUp(ready(mismatch("legend"), fresh));
  await settle();
  await click("Next");
  await show(failing());
  expect(service.read).toHaveBeenCalledOnce();
  expect(images()).toEqual(["compass, this PR"]);
});

test("Escape closes it, and not what it is open over", async () => {
  const { onClose } = setUp(ready(mismatch("legend")));
  await settle();
  const outside = vi.fn();
  document.addEventListener("cancel", outside);
  const cancel = new Event("cancel", { cancelable: true, bubbles: true });
  fireEvent(screen.getByRole("dialog"), cancel);
  document.removeEventListener("cancel", outside);
  expect(cancel.defaultPrevented).toBe(true);
  expect(outside).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});
