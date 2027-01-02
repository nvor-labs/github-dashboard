// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, expect, test, vi } from "vitest";
import type { Passkey } from "../../../shared/passkey.ts";
import type { Auth } from "../auth.ts";
import { createRunActions } from "../github/run_actions.ts";
import type { Project } from "../model.ts";
import { pretendPasskey } from "../signing/testing.ts";
import { ProjectActions } from "./ProjectList.tsx";
import { before, fakeRunActions, project, signedDraft } from "./testing.ts";
import { Unreleased } from "./Unreleased.tsx";

afterEach(cleanup);

function withActions(projects: Project[], actions = fakeRunActions()) {
  render(
    <ul>
      {projects.map((one) => (
        <li key={one.repo}>
          <ProjectActions project={one} actions={actions} />
        </li>
      ))}
    </ul>,
  );
  return actions;
}

const released = (tag: string) => ({
  tag,
  url: `https://github.com/octocat/weather-station/releases/tag/${tag}`,
  publishedAt: before(86_400_000),
});

test("Release works out the tag and releases it at once, without asking", async () => {
  const one = project({ latestRelease: released("v1.2.3") });
  const actions = withActions([one]);
  fireEvent.click(screen.getByRole("button", { name: "Release octocat/weather-station" }));
  expect(actions.nextRelease).toHaveBeenCalledWith(one);
  await waitFor(() => expect(actions.release).toHaveBeenCalledWith(one, { tag: "v1.3.0" }));
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect((await screen.findByRole("status")).textContent).toBe("Released octocat/weather-station as v1.3.0.");
});

test("Release says why it can't, next to the button", async () => {
  const actions = fakeRunActions();
  actions.nextRelease.mockRejectedValueOnce(
    new Error("Tag v1.3.0 already exists. Resolve it on GitHub before releasing."),
  );
  withActions([project()], actions);
  fireEvent.click(screen.getByRole("button", { name: "Release octocat/weather-station" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Tag v1.3.0 already exists. Resolve it on GitHub before releasing.",
  );
  expect(actions.release).not.toHaveBeenCalled();
});

test("Promote is offered for the latest release of a project with a Promote workflow, and asks first", async () => {
  const promotable = project({ promoteWorkflow: 31, latestRelease: released("v1.2.3") });
  const actions = withActions([
    promotable,
    project({ repo: "octocat/a", name: "a", promoteWorkflow: undefined, latestRelease: released("v2.0.0") }),
    project({ repo: "octocat/b", name: "b", promoteWorkflow: 32, latestRelease: undefined }),
    project({ repo: "octocat/c", name: "c", promoteWorkflow: 33, latestRelease: released("v2.0.0-rc.1") }),
  ]);
  expect(screen.getAllByRole("button", { name: /^Promote/ }).map((button) => button.textContent)).toEqual([
    "Promote v1.2.3",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Promote octocat/weather-station v1.2.3 to production" }));
  expect(screen.getByText("Promote octocat/weather-station v1.2.3 to production?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(actions.promote).toHaveBeenCalledWith(promotable, "v1.2.3");
  expect((await screen.findByRole("status")).textContent).toBe(
    "Promotion of octocat/weather-station v1.2.3 to production started.",
  );
});

test("a project that releases betas has Create beta and Promote to prod, which asks naming the beta", async () => {
  const betas = project({ promoteWorkflow: 31, betaReleases: true, latestRelease: released("v1.2.0") });
  const actions = withActions([betas]);
  expect(screen.queryByRole("button", { name: /^Release octocat/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Create a beta release of octocat/weather-station" }));
  await waitFor(() => expect(actions.release).toHaveBeenCalledWith(betas, { tag: "v1.3.0" }));
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Promote octocat/weather-station's latest beta to production" }));
  expect(await screen.findByText("Promote octocat/weather-station v1.3.0-beta to production as v1.3.0?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(actions.promote).toHaveBeenCalledWith(betas, "v1.3.0-beta");
});

/** Actions for a project whose releases are signed: the relay says so, and the next release has a draft to sign. */
function signing(draft = signedDraft()) {
  const actions = fakeRunActions();
  actions.signsReleases.mockResolvedValue(true);
  actions.nextRelease.mockResolvedValue(draft);
  return actions;
}

/**
 * What the button tells screen readers it signs: the text it is described by, which is there once the draft is
 * ready. It must be one that isn't seen.
 */
const signs = (button: HTMLElement) => {
  const described = document.getElementById(button.getAttribute("aria-describedby") ?? "");
  if (described) {
    expect(described.className).toBe("visually-hidden");
  }
  return described?.textContent ?? undefined;
};

/** A promise the test settles by hand. */
function later<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const RELEASE = { name: "Release octocat/weather-station" };
const CREATE = { name: "Create a beta release of octocat/weather-station" };
const button = (named: { name: string }) => screen.getByRole("button", named) as HTMLButtonElement;

test("a project that isn't signed is asked about only once its button is pressed", async () => {
  const one = project();
  const actions = withActions([one]);
  await waitFor(() => expect(actions.signsReleases).toHaveBeenCalledWith(one));
  await new Promise((resolve) => setTimeout(resolve, 10));
  // Nothing is read from GitHub for a button that is only shown, and nothing says what it signs.
  expect(actions.nextRelease).not.toHaveBeenCalled();
  expect(button(RELEASE).disabled).toBe(false);
  expect(signs(button(RELEASE))).toBeUndefined();
  fireEvent.click(button(RELEASE));
  await waitFor(() => expect(actions.release).toHaveBeenCalledExactlyOnceWith(one, { tag: "v1.3.0" }));
  expect(actions.nextRelease).toHaveBeenCalledOnce();
});

test("a signed release signs within its one click, and shows no line about what it signs", async () => {
  const one = project();
  const draft = signedDraft("v1.3.0");
  const actions = signing(draft);
  withActions([one], actions);
  // For screen readers only, as the button's description. Nothing to see says it.
  await waitFor(() =>
    expect(signs(button(RELEASE))).toBe("Signs v1.3.0 of octocat/weather-station at 1a2b3c4 “Merge pull request #12”"),
  );
  expect(screen.queryByText(/Signs/, { ignore: ".visually-hidden" })).toBeNull();
  expect(actions.release).not.toHaveBeenCalled();

  let clicking = false;
  const during: boolean[] = [];
  actions.release.mockImplementationOnce(async () => {
    during.push(clicking);
  });
  clicking = true;
  fireEvent.click(button(RELEASE));
  clicking = false;
  // Within the click, which the passkey's prompt needs, and with no question in between.
  expect(actions.release).toHaveBeenCalledExactlyOnceWith(one, draft);
  expect(during).toEqual([true]);
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect((await screen.findByRole("status")).textContent).toBe("Released octocat/weather-station as v1.3.0.");
});

test("Create beta signs a beta on its one press as well", async () => {
  const betas = project({ promoteWorkflow: 31, betaReleases: true });
  const draft = signedDraft();
  const actions = signing(draft);
  withActions([betas], actions);
  await waitFor(() =>
    expect(signs(button(CREATE))).toBe(
      "Signs v1.3.0-beta of octocat/weather-station at 1a2b3c4 “Merge pull request #12”",
    ),
  );
  fireEvent.click(button(CREATE));
  expect(actions.release).toHaveBeenCalledExactlyOnceWith(betas, draft);
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect((await screen.findByRole("status")).textContent).toBe("Created beta octocat/weather-station v1.3.0-beta.");
});

test("a signed release's button can't be pressed before what it signs is ready", async () => {
  const actions = signing();
  const draft = later<ReturnType<typeof signedDraft>>();
  actions.nextRelease.mockReturnValue(draft.promise);
  withActions([project()], actions);
  await waitFor(() => expect(button(RELEASE).disabled).toBe(true));
  expect(button(RELEASE).textContent).toBe("Checking…");
  expect(signs(button(RELEASE))).toBeUndefined();
  fireEvent.click(button(RELEASE));
  expect(actions.release).not.toHaveBeenCalled();

  draft.resolve(signedDraft("v1.3.0"));
  await waitFor(() => expect(button(RELEASE).disabled).toBe(false));
  expect(button(RELEASE).textContent).toBe("Release");
  expect(actions.release).not.toHaveBeenCalled();
});

test("what was prepared for an older view of the project is not signed", async () => {
  const old = signedDraft("v1.3.0");
  const actions = signing(old);
  const first = project({ pushedAt: before(3_600_000) });
  const view = (one: Project) => <ProjectActions project={one} actions={actions} />;
  const { rerender } = render(view(first));
  await waitFor(() => expect(signs(button(RELEASE))).toContain("Signs v1.3.0 of"));

  // The page learns of a push: what is ready is of the commit before it.
  const fresh = later<ReturnType<typeof signedDraft>>();
  actions.nextRelease.mockReturnValue(fresh.promise);
  const second = project({ pushedAt: before(60_000) });
  rerender(view(second));
  expect(button(RELEASE).disabled).toBe(true);
  expect(signs(button(RELEASE))).toBeUndefined();
  fireEvent.click(button(RELEASE));
  expect(actions.release).not.toHaveBeenCalled();

  const next = signedDraft("v1.3.0");
  if (next.signing) {
    next.signing.text.commit = "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432";
    next.signing.commitTitle = "Merge pull request #13";
  }
  fresh.resolve(next);
  await waitFor(() =>
    expect(signs(button(RELEASE))).toBe("Signs v1.3.0 of octocat/weather-station at 9f8e7d6 “Merge pull request #13”"),
  );
  fireEvent.click(button(RELEASE));
  expect(actions.release).toHaveBeenCalledExactlyOnceWith(second, next);
});

test("a release that came out meanwhile has the next one prepared afresh", async () => {
  const actions = signing(signedDraft("v1.3.0"));
  const view = (one: Project) => <ProjectActions project={one} actions={actions} />;
  const { rerender } = render(view(project({ latestRelease: released("v1.2.0") })));
  await waitFor(() => expect(signs(button(RELEASE))).toContain("Signs v1.3.0 of"));
  actions.nextRelease.mockResolvedValue(signedDraft("v1.4.0"));
  rerender(view(project({ latestRelease: released("v1.3.0") })));
  expect(signs(button(RELEASE))).toBeUndefined();
  await waitFor(() => expect(signs(button(RELEASE))).toContain("Signs v1.4.0 of"));
});

test("what is signed is prepared again each time its buttons are shown", async () => {
  const actions = signing();
  const one = project();
  const { rerender } = render(<div>{<ProjectActions project={one} actions={actions} />}</div>);
  await waitFor(() => expect(signs(button(RELEASE))).toBeDefined());
  expect(actions.nextRelease).toHaveBeenCalledTimes(1);
  // The menu that holds them closes and opens again.
  rerender(<div />);
  rerender(<div>{<ProjectActions project={one} actions={actions} />}</div>);
  // Known by now to be signed, so the button waits from the moment it shows.
  expect(button(RELEASE).disabled).toBe(true);
  await waitFor(() => expect(signs(button(RELEASE))).toBeDefined());
  expect(actions.nextRelease).toHaveBeenCalledTimes(2);
});

test("a signature that was cancelled says so, and the button signs again on its next press", async () => {
  const one = project();
  const draft = signedDraft("v1.3.0");
  const actions = signing(draft);
  actions.release.mockRejectedValueOnce(new Error("Signing was cancelled or ran out of time."));
  withActions([one], actions);
  await waitFor(() => expect(signs(button(RELEASE))).toBeDefined());
  fireEvent.click(button(RELEASE));
  expect((await screen.findByRole("alert")).textContent).toBe("Signing was cancelled or ran out of time.");
  // Prepared afresh, with the reason still there, and no other way on than the same button.
  await waitFor(() => expect(button(RELEASE).disabled).toBe(false));
  expect(screen.getByRole("alert").textContent).toBe("Signing was cancelled or ran out of time.");
  expect(signs(button(RELEASE))).toContain("Signs v1.3.0 of");
  expect(actions.nextRelease).toHaveBeenCalledTimes(2);
  fireEvent.click(button(RELEASE));
  expect(actions.release).toHaveBeenCalledTimes(2);
  expect((await screen.findByRole("status")).textContent).toBe("Released octocat/weather-station as v1.3.0.");
});

test("a signed release that can't be prepared says why, and a press tries again without signing", async () => {
  const one = project();
  const actions = signing();
  actions.nextRelease.mockRejectedValueOnce(
    new Error("Tag v1.3.0 already exists. Resolve it on GitHub before releasing."),
  );
  withActions([one], actions);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Tag v1.3.0 already exists. Resolve it on GitHub before releasing.",
  );
  expect(signs(button(RELEASE))).toBeUndefined();
  // The press prepares it, which takes a moment: too late for a passkey's prompt, so the button is only made ready.
  fireEvent.click(button(RELEASE));
  expect(screen.getByRole("button", { name: "Checking…" })).toBeTruthy();
  await waitFor(() => expect(signs(button(RELEASE))).toContain("Signs v1.3.0-beta of"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(actions.release).not.toHaveBeenCalled();
  fireEvent.click(button(RELEASE));
  expect(actions.release).toHaveBeenCalledOnce();
});

test("a relay that can't say whether a project signs refuses the release when it is pressed", async () => {
  const unreachable = new Error("Can't reach the relay to see whether this release has to be signed. Try again.");
  const actions = fakeRunActions();
  actions.signsReleases.mockRejectedValue(unreachable);
  actions.nextRelease.mockRejectedValue(unreachable);
  withActions([project()], actions);
  await waitFor(() => expect(actions.signsReleases).toHaveBeenCalled());
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(button(RELEASE));
  expect((await screen.findByRole("alert")).textContent).toBe(unreachable.message);
  expect(actions.release).not.toHaveBeenCalled();
});

test("a press before the relay has said that the project signs prepares the release, and doesn't sign it", async () => {
  const answer = later<boolean>();
  const actions = signing(signedDraft("v1.3.0"));
  actions.signsReleases.mockReturnValue(answer.promise);
  withActions([project()], actions);
  fireEvent.click(button(RELEASE));
  // It says "Checking…" while it prepares, and is then the button again, ready for the press that signs.
  expect((screen.getByRole("button", { name: "Checking…" }) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(signs(button(RELEASE))).toContain("Signs v1.3.0 of"));
  expect(button(RELEASE).disabled).toBe(false);
  expect(button(RELEASE).textContent).toBe("Release");
  expect(actions.release).not.toHaveBeenCalled();
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.click(button(RELEASE));
  expect(actions.release).toHaveBeenCalledOnce();
});

test("with the real actions, the press asks the passkey before the click is over, and only then writes to GitHub", async () => {
  const repo = "octocat/weather-station";
  const commit = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
  const pretend = pretendPasskey();
  const answers: Record<string, unknown> = {
    [`repos/${repo}/releases`]: [{ tag_name: "v1.2.0-beta", draft: false }],
    [`repos/${repo}`]: { default_branch: "main" },
    [`repos/${repo}/commits/main`]: { sha: commit, commit: { message: "Merge pull request #12\n\nCount the rain" } },
    user: { id: 1, login: "octocat" },
  };
  const asked: string[] = [];
  const auth: Auth = {
    state: () => ({ status: "signedIn" }),
    subscribe: () => () => {},
    start: async () => {},
    signOut: async () => true,
    async github(path, init) {
      const method = init?.method ?? "GET";
      asked.push(`${method} ${path.split("?")[0]}`);
      const answer = answers[path.split("?")[0] ?? ""];
      return method !== "GET" || answer === undefined
        ? Response.json({ message: "Not Found" }, { status: 404 })
        : Response.json(answer);
    },
  };
  let clicking = false;
  const during: boolean[] = [];
  const sign = vi.fn(async (_passkey: Passkey, _challenge: Uint8Array<ArrayBuffer>): Promise<string> => {
    during.push(clicking);
    throw new Error("Signing was cancelled or ran out of time.");
  });
  const passkeys = { create: async () => pretend.passkey, sign };
  const settings = async () => ({ passkey: pretend.passkey, repos: [repo] });
  const actions = createRunActions(auth, { changed: () => {} }, { settings, passkeys });
  render(<ProjectActions project={project({ promoteWorkflow: 31, betaReleases: true })} actions={actions} />);
  await waitFor(() =>
    expect(signs(button(CREATE))).toBe(
      "Signs v1.3.0-beta of octocat/weather-station at 1a2b3c4 “Merge pull request #12”",
    ),
  );
  expect(sign).not.toHaveBeenCalled();
  const before = asked.length;

  clicking = true;
  fireEvent.click(button(CREATE));
  clicking = false;
  // Safari only opens the prompt from a click that is still being handled; and nothing was asked of GitHub first.
  expect(during).toEqual([true]);
  expect(asked.length).toBe(before);
  expect(sign.mock.calls[0]?.[0]).toBe(pretend.passkey);

  // The prompt was cancelled: nothing is written, and the button is there to press again.
  expect((await screen.findByRole("alert")).textContent).toBe("Signing was cancelled or ran out of time.");
  await waitFor(() => expect(button(CREATE).disabled).toBe(false));
  expect(asked.filter((one) => !one.startsWith("GET "))).toEqual([]);
});

test("a project shows how many pull requests wait for a release, linking to the comparison, or that it is up to date", () => {
  const projects = [
    project({
      repo: "octocat/a",
      name: "a",
      latestRelease: released("v1.2.3"),
      unreleased: { commits: 7, pulls: 3 },
    }),
    project({
      repo: "octocat/b",
      name: "b",
      latestRelease: released("v2.0.0"),
      unreleased: { commits: 0, pulls: 0 },
    }),
    project({ repo: "octocat/c", name: "c", latestRelease: undefined, unreleased: undefined }),
  ];
  render(
    <ul>
      {projects.map((one) => (
        <li key={one.repo}>
          <Unreleased project={one} />
        </li>
      ))}
    </ul>,
  );
  const [a, b, c] = screen.getAllByRole("listitem");
  const link = within(a as HTMLElement).getByRole("link", { name: "3 unreleased" });
  expect(link.getAttribute("href")).toBe("https://github.com/octocat/weather-station/compare/v1.2.3...main");
  expect(link.getAttribute("title")).toBe(
    "3 pull requests (7 commits) merged into main since v1.2.3, waiting for a release. Compare on GitHub.",
  );
  expect(within(b as HTMLElement).getByText("up to date")).toBeTruthy();
  expect(within(b as HTMLElement).queryByText(/unreleased/)).toBeNull();
  expect(within(c as HTMLElement).queryByText(/unreleased|up to date/)).toBeNull();
});

test.each([
  ["came in without a pull request", 0],
  ["are too many to tell their pull requests", undefined],
])("a project counts its unreleased commits when they %s", (_, pulls) => {
  render(<Unreleased project={project({ latestRelease: released("v1.2.3"), unreleased: { commits: 1, pulls } })} />);
  const link = screen.getByRole("link", { name: "1 commit unreleased" });
  expect(link.getAttribute("title")).toBe("1 commit on main since v1.2.3, waiting for a release. Compare on GitHub.");
});
