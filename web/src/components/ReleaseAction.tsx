import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { Project, ReleaseDraft, RunActions, TagDraft } from "../model.ts";
import { RunAction, words } from "./RunAction.tsx";

/** A release whose tag has to be signed, with everything its signature needs. */
type SignedDraft = ReleaseDraft & { signing: TagDraft };

/**
 * What is known of the project's next release before its button is pressed: nothing yet of whether it is signed
 * (`unknown`: the relay is being asked, or couldn't say), that it isn't signed, that its signature is being prepared,
 * the draft that is ready to sign, or why preparing it failed.
 */
type Found =
  | { name: "unknown" }
  | { name: "unsigned" }
  | { name: "preparing" }
  | { name: "ready"; draft: SignedDraft }
  | { name: "failed"; problem: string };

/**
 * What the relay said of each project, whether its releases are signed, per set of actions. Its answer holds for as
 * long as the page does, so a button shown again knows at once whether it has a signature to prepare.
 */
const answers = new WeakMap<RunActions, Map<string, boolean>>();

function answered(runs: RunActions, project: Project): boolean | undefined {
  return answers.get(runs)?.get(project.repo);
}

function keep(runs: RunActions, project: Project, signs: boolean): void {
  const of = answers.get(runs) ?? new Map<string, boolean>();
  answers.set(runs, of.set(project.repo, signs));
}

/**
 * What the page shows of a project that its next release depends on: the branch, what was pushed, and the releases
 * the next tag follows. A draft prepared for another view than the one shown now is never signed.
 */
export function releaseView(project: Project): string {
  return JSON.stringify([
    project.repo,
    project.defaultBranch,
    project.pushedAt,
    project.unreleased?.commits,
    project.latestRelease?.tag,
    project.latestBeta?.tag,
    project.betaReleases,
  ]);
}

/**
 * The button that releases a project: Release, Create beta, or Sign for a release that waited for its pull requests.
 *
 * A project whose releases aren't signed is released as ever: a press works the release out (`nextRelease`) and
 * publishes it, and nothing is asked of GitHub before that press.
 *
 * A project whose releases are signed is signed on that one press, with no question first. Safari only opens a
 * passkey's prompt from a click that is still being handled, so nothing may be waited for between the press and the
 * prompt: the draft (the tag, the commit, the challenge) is prepared when the button is shown, which is when its
 * menu opens, and again whenever the page's view of the project changes (`releaseView`) and after each press. Until
 * it is ready the button can't be pressed. The button looks as any release button does: what it will sign (the tag,
 * the repository, the commit and the first line of its message) is said to screen readers only, as its description.
 *
 * Where it isn't known in time that the project signs (the relay hadn't answered yet, or preparing failed), the press
 * prepares the draft as for any release, the button saying "Checking…" meanwhile, and then the button is ready:
 * signing takes another press, as the first click is long over by then and the passkey's prompt needs one that
 * isn't. `signed` says that the project is known to sign, so the relay needn't be asked first.
 */
export function ReleaseAction({
  project,
  runs,
  label,
  name,
  title,
  busy,
  primary,
  signed,
  said,
  onReleased,
}: {
  project: Project;
  runs: RunActions;
  label: string;
  name: string;
  title: string;
  busy: string;
  primary?: boolean;
  signed?: boolean;
  /** What to say once the release with this tag is out. */
  said: (tag: string) => string;
  onReleased?: (draft: ReleaseDraft) => void;
}) {
  const view = releaseView(project);
  const id = useId();
  const signs = useRef(signed === true || answered(runs, project) === true);
  const [kept, setKept] = useState<{ view: string; found: Found }>({
    view,
    found: { name: signs.current ? "preparing" : "unknown" },
  });
  const round = useRef(0);
  const mounted = useRef(true);
  // The project as it is shown now, for what is started after a press and ends whenever.
  const shown = useRef({ project, view });
  shown.current = { project, view };

  /** Finds out afresh what the next release is, dropping what was found before. */
  function look(): void {
    if (!mounted.current) {
      return;
    }
    const mine = ++round.current;
    const { project: asked, view: askedView } = shown.current;
    const settle = (found: Found) => {
      if (mine === round.current) {
        setKept({ view: askedView, found });
      }
    };
    settle({ name: signs.current ? "preparing" : "unknown" });
    void (async () => {
      if (!signs.current) {
        let answer: boolean;
        try {
          answer = await runs.signsReleases(asked);
        } catch {
          // Still unknown: a press asks again, and says why it can't release.
          return;
        }
        if (mine !== round.current) {
          return;
        }
        keep(runs, asked, answer);
        if (!answer) {
          settle({ name: "unsigned" });
          return;
        }
        signs.current = true;
        settle({ name: "preparing" });
      }
      try {
        const draft = await runs.nextRelease(asked);
        settle(draft.signing ? { name: "ready", draft: { ...draft, signing: draft.signing } } : { name: "unsigned" });
      } catch (error) {
        settle({ name: "failed", problem: words(error) });
      }
    })();
  }

  // When the button is shown, and whenever the page's view of the project changes. `look` reads what is shown now.
  useEffect(() => {
    mounted.current = true;
    look();
    return () => {
      mounted.current = false;
      round.current++;
    };
  }, [view, runs]);

  // What was found for another view of the project is out of date: it is being looked for again.
  const found: Found = kept.view === view ? kept.found : { name: signs.current ? "preparing" : "unknown" };
  const ready = found.name === "ready" ? found.draft : undefined;
  const commit = ready?.signing.text.commit.slice(0, 7);

  return (
    <>
      {ready && (
        // For screen readers only: the button reads as it always did, and shows nothing of this.
        <span class="visually-hidden" id={id}>
          Signs {ready.tag} of {project.repo} at {commit} “{ready.signing.commitTitle}”
        </span>
      )}
      {found.name === "failed" && (
        <span class="action-problem" role="alert">
          {found.problem}
        </span>
      )}
      {ready ? (
        <RunAction<undefined>
          label={label}
          name={name}
          title={title}
          busy={busy}
          {...(primary ? { primary } : {})}
          describedBy={id}
          run={() => {
            // Within the click, before anything is waited for: this opens the passkey's prompt.
            const releasing = runs.release(project, ready);
            return releasing.then(
              () => {
                onReleased?.(ready);
                // The next release is another one now. Looked for a moment later, as whoever holds the button may
                // put it away now that the release is out, and then there is nothing to look for.
                setTimeout(look, 0);
                return said(ready.tag);
              },
              (error: unknown) => {
                // Whatever went wrong, what is signed next is read afresh: the tag may be taken by now.
                look();
                throw error;
              },
            );
          }}
        />
      ) : (
        <RunAction<{ draft: ReleaseDraft; view: string }>
          label={label}
          name={name}
          title={title}
          busy={busy}
          {...(primary ? { primary } : {})}
          waiting={found.name === "preparing"}
          prepare={async () => {
            // The press takes over from whatever was being found out, and says itself what comes of it.
            round.current++;
            setKept({ view, found: { name: "unknown" } });
            return { draft: await runs.nextRelease(project), view };
          }}
          run={async ({ draft, view: preparedFor }) => {
            if (draft.signing) {
              // Signed after all, and the click is long over: the draft is ready now, and waits for a press.
              // Unless the page's view of the project changed meanwhile: then it is being prepared afresh already.
              signs.current = true;
              if (preparedFor === shown.current.view) {
                round.current++;
                setKept({ view: preparedFor, found: { name: "ready", draft: { ...draft, signing: draft.signing } } });
              }
              return undefined;
            }
            await runs.release(project, draft);
            onReleased?.(draft);
            return said(draft.tag);
          }}
        />
      )}
    </>
  );
}
