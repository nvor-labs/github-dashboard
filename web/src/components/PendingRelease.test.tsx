// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, expect, test, vi } from "vitest";
import type { PullActions, PullRequest } from "../model.ts";
import { ActionsContext } from "./actions.tsx";
import { PendingProvider, ReleaseAfterMerge } from "./PendingRelease.tsx";
import { signQuestion } from "./ProjectList.tsx";
import { fakeRunActions, project, pull, signedDraft } from "./testing.ts";

afterEach(cleanup);

const APP = project();
const own = pull({ number: 7, title: "Own change" });
const lib = pull({ repo: "octocat/lib", number: 2, title: "Library change" });

function setUp(merged: (pull: Pick<PullRequest, "repo" | "number">) => Promise<boolean>, runs = fakeRunActions()) {
  const pulls = { merged: vi.fn(merged) } as unknown as PullActions;
  const view = (open: PullRequest[]) => (
    <ActionsContext.Provider value={{ runs, pulls }}>
      <PendingProvider pulls={open}>
        <ReleaseAfterMerge project={APP} ask={(draft) => signQuestion(APP, draft)} />
      </PendingProvider>
    </ActionsContext.Provider>
  );
  const { rerender } = render(view([own, lib]));
  fireEvent.click(screen.getByRole("button", { name: "Release after merge…" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /#7 Own change/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /#2 Library change/ }));
  fireEvent.click(screen.getByRole("button", { name: "Release after 2 merge" }));
  return { runs, pulls, show: (open: PullRequest[]) => rerender(view(open)) };
}

test("the release waits for every pull request picked, then releases the next minor", async () => {
  const { runs, show } = setUp(async () => true);
  expect(screen.getByText("Releases once #7, lib#2 merge (0 of 2 merged)")).toBeTruthy();

  show([lib]);
  await waitFor(() => expect(screen.getByText("Releases once #7, lib#2 merge (1 of 2 merged)")).toBeTruthy());
  expect(runs.release).not.toHaveBeenCalled();

  show([]);
  await waitFor(() => expect(runs.release).toHaveBeenCalledWith(APP, { tag: "v1.3.0" }));
  expect((await screen.findByRole("status")).textContent).toBe("Released v1.3.0.");
});

test("one that closed without merging cancels the release", async () => {
  const { runs, show } = setUp(async (one) => one.number !== 2);
  show([own]);
  expect((await screen.findByRole("status")).textContent).toBe(
    "lib#2 closed without merging, so nothing was released.",
  );
  show([]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(runs.release).not.toHaveBeenCalled();
});

test("Cancel stops it waiting", () => {
  const { pulls, show } = setUp(async () => true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel the release of weather-station after merge" }));
  show([]);
  expect(pulls.merged).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Release after merge…" })).toBeTruthy();
});

test("a signed release waits for its signature", async () => {
  const runs = fakeRunActions();
  const draft = signedDraft();
  runs.nextRelease.mockResolvedValue(draft);
  const { show } = setUp(async () => true, runs);
  show([]);
  // Nobody may be there when the last one merges, and a passkey only answers to a person: it waits.
  expect(await screen.findByText("Merged. Ready to sign.")).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(runs.release).not.toHaveBeenCalled();

  // Sign works the release out afresh, as the Release button does, and asks what is being signed.
  const drafts = runs.nextRelease.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Sign the release of octocat/weather-station" }));
  expect(
    await screen.findByText("Sign v1.3.0-beta of octocat/weather-station at 1a2b3c4 “Merge pull request #12”?"),
  ).toBeTruthy();
  expect(runs.nextRelease).toHaveBeenCalledTimes(drafts + 1);
  expect(runs.release).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(runs.release).toHaveBeenCalledExactlyOnceWith(APP, draft);
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Released v1.3.0-beta."));
  expect(screen.queryByText("Merged. Ready to sign.")).toBeNull();
});

test("a signature that was cancelled leaves the release ready to sign again", async () => {
  const runs = fakeRunActions();
  runs.nextRelease.mockResolvedValue(signedDraft());
  runs.release.mockRejectedValueOnce(new Error("Signing was cancelled or ran out of time."));
  const { show } = setUp(async () => true, runs);
  show([]);
  await screen.findByText("Merged. Ready to sign.");
  fireEvent.click(screen.getByRole("button", { name: "Sign the release of octocat/weather-station" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Signing was cancelled or ran out of time.");
  expect(screen.getByText("Merged. Ready to sign.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign the release of octocat/weather-station" })).toBeTruthy();
});
