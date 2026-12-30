import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { PullRequest, ScreenshotDiffResult } from "../model.ts";
import { AcceptScreenshotsButton, type Action, reasonOf, type Screenshots, useActions } from "./actions.tsx";
import { ExternalLink } from "./ExternalLink.tsx";
import { Icon } from "./Icon.tsx";
import { CompareControls, type CompareMode, ScreenshotCompare } from "./ScreenshotCompare.tsx";
import "./PullReview.css";
import "./ImageDiff.css";
import "./ScreenshotReview.css";

/** How often CI is asked whether it has published the differences, and how many times before that is left to Refresh. */
export const PUBLISH_POLL_MS = 4000;
export const PUBLISH_POLL_LIMIT = 75;

/** Whether two answers are of the same run of CI, and so show the same screenshots. */
function sameRun(one: ScreenshotDiffResult, other: ScreenshotDiffResult | undefined): boolean {
  const runOf = (result: ScreenshotDiffResult | undefined) => {
    const report = result?.status === "ready" || result?.status === "stale" ? result.report : undefined;
    return [result?.status, result?.runUrl, report?.runId, report?.runAttempt].join();
  };
  return runOf(one) === runOf(other);
}

/**
 * How a pull request's screenshots differ from their baselines, as CI published it, in a dialog of its own: over the
 * list or over the review. They are accepted from here, but only for the commit they were read for: when the pull
 * request gets another, they stay on screen and nothing can be accepted until they are read again. Confirming the
 * accept closes the dialog at once; the card or review that opened it shows how accepting goes, and why if it fails.
 */
export function ScreenshotReview({
  pull,
  screenshots,
  action,
  onClose,
}: {
  /** The pull request as the dashboard has it now. */
  pull: PullRequest;
  /** Whoever opens the dialog keeps these two, so that accepting shows there too once the dialog is closed. */
  screenshots: Screenshots;
  action: Action;
  onClose: () => void;
}) {
  const actions = useActions();
  const service = actions?.screenshots;
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // The pull request whose screenshots are on screen, which is the one that is accepted.
  const [shown, setShown] = useState(pull);
  const [result, setResult] = useState<ScreenshotDiffResult>();
  const [problem, setProblem] = useState<string>();
  const [round, setRound] = useState(0);
  const [selected, select] = useState<string>();
  const [mode, setMode] = useState<CompareMode>("side");
  const [fit, setFit] = useState(true);
  const polls = useRef(0);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.showModal();
    return () => {
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    if (!service) return;
    let active = true;
    service.read(shown).then(
      (read) => {
        if (!active) return;
        // A new object each time, as an answer like the last one starts the next wait below all the same.
        setResult({ ...read });
        setProblem(undefined);
      },
      (error: unknown) => active && setProblem(reasonOf(error)),
    );
    return () => {
      active = false;
    };
    // The dashboard reads the pull request again all the time; only another commit has other screenshots.
  }, [service, shown.repo, shown.number, shown.sha, round]);

  const moved = pull.sha !== shown.sha;
  // The commit CI was seen accepting the screenshots of. The next one is most likely CI's, but may be someone's push.
  const accepting = useRef<string>(undefined);
  if (screenshots.note !== undefined && !moved) accepting.current = undefined;
  else if (screenshots.state === "accepting" && !moved) accepting.current = shown.sha;
  const movedOn = moved && accepting.current === shown.sha;

  const waiting = result?.status === "publishing" && !moved && problem === undefined;
  useEffect(() => {
    if (!waiting || polls.current >= PUBLISH_POLL_LIMIT) return;
    const timer = setTimeout(() => {
      polls.current++;
      setRound((n) => n + 1);
    }, PUBLISH_POLL_MS);
    return () => clearTimeout(timer);
  }, [waiting, result]);

  function refresh() {
    polls.current = 0;
    setShown(pull);
    setResult(undefined);
    setProblem(undefined);
    setRound((n) => n + 1);
  }

  const report = result?.status === "ready" || result?.status === "stale" ? result.report : undefined;
  const mismatches = report?.mismatches ?? [];
  const index = Math.max(
    0,
    mismatches.findIndex((one) => one.id === selected),
  );
  const mismatch = mismatches[index];
  const move = (delta: number) => {
    const next = mismatches[index + delta];
    if (next) select(next.id);
  };
  const several = mismatches.length > 1;
  const commit = shown.sha.slice(0, 7);
  const runUrl = result?.runUrl;
  const run = runUrl && <ExternalLink href={runUrl}>Open CI's run</ExternalLink>;
  // Where there are none to look at here, accepting is still offered: that is how it is without this dialog.
  const seen = problem === undefined && (result?.status === "ready" || result?.status === "unavailable");

  return (
    <dialog
      ref={dialog}
      class="pull-review screenshot-review"
      aria-labelledby={titleId}
      onCancel={(event) => {
        // Escape closes this dialog only, not a review beneath it.
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          event.stopPropagation();
          move(event.key === "ArrowDown" ? 1 : -1);
        }
      }}
    >
      <header class="review-header">
        <Icon name="eye" size={36} class="review-pr-icon" />
        <div class="review-heading">
          <p class="review-repository">
            {pull.repo} #{pull.number}
          </p>
          <h2 id={titleId}>Screenshots of {pull.title}</h2>
          <div class="review-metadata">
            <span class="review-branch" title={shown.sha}>
              <Icon name="pull-request" />
              <code>{commit}</code>
            </span>
            {mismatches.length > 0 && (
              <span class="review-state">
                {mismatches.length} {mismatches.length === 1 ? "screenshot differs" : "screenshots differ"}
              </span>
            )}
          </div>
        </div>
        <div class="review-controls">
          {report?.reportUrl && (
            <ExternalLink href={report.reportUrl} class="button">
              Playwright report ↗
            </ExternalLink>
          )}
          <ExternalLink href={report?.commentUrl ?? pull.url} class="button">
            Open on GitHub ↗
          </ExternalLink>
          <button type="button" disabled={action.busy !== undefined} onClick={refresh}>
            <Icon name="refresh" /> Refresh
          </button>
          {actions?.pulls?.acceptScreenshots && (screenshots.state === "new" || screenshots.state === "accepting") && (
            <span class="review-merge">
              <AcceptScreenshotsButton
                state={screenshots.state}
                busy={action.busy === "screenshots"}
                disabled={moved || !seen || action.busy !== undefined}
                onAccept={() => {
                  // Once confirmed, nothing is left to look at here: the dialog closes at once, and the action, which
                  // whoever opened it keeps, goes on beneath it and says there how accepting went.
                  const seenResult = result;
                  action.run("screenshots", async () => {
                    // CI may have run again on this same commit, and it is the latest run's that would be accepted.
                    const latest = await service?.read(shown);
                    if (latest && !sameRun(latest, seenResult)) {
                      throw new Error(
                        "CI ran again on this commit, so nothing was accepted. Review the screenshots it has now, then accept.",
                      );
                    }
                    await actions.pulls?.acceptScreenshots?.(shown);
                    screenshots.started();
                  });
                  onClose();
                }}
              />
            </span>
          )}
        </div>
        <button class="review-close" type="button" onClick={onClose} aria-label="Close screenshots">
          ×
        </button>
      </header>
      {problem && <p role="alert">{problem}</p>}
      {action.problem && <p role="alert">{action.problem}</p>}
      {screenshots.note && <p role="alert">{screenshots.note}</p>}
      {movedOn ? (
        <p role="status">
          The pull request moved on to {pull.sha.slice(0, 7)} while CI was accepting these: most likely its commit of
          the new screenshots. Refresh to check.
        </p>
      ) : moved ? (
        <p role="alert">
          New commits arrived: these screenshots are of {commit}, and the pull request is now at {pull.sha.slice(0, 7)}.
          Refresh to see its own.
        </p>
      ) : screenshots.state === "accepting" ? (
        <p role="status">Accepting: CI is committing the new screenshots to the branch.</p>
      ) : result?.status === "publishing" ? (
        <p role="status">
          {polls.current >= PUBLISH_POLL_LIMIT
            ? "CI is taking longer than usual to publish the screenshots. Refresh to look again. "
            : "Waiting for CI to publish this commit's screenshots… "}
          {run}
        </p>
      ) : result?.status === "stale" ? (
        <p role="alert">
          These screenshots are from an earlier commit or run, not from {commit}, and can't be accepted. {run}
        </p>
      ) : screenshots.state === "diff" && result?.status === "ready" ? (
        <p role="status">
          CI kept no new screenshots to accept for this commit, as when something else in the same tests fails too.{" "}
          {run}
        </p>
      ) : null}
      <div class={`shots-body ${several ? "shots-several" : ""}`}>
        {several && (
          <nav aria-label="Changed screenshots" class="review-tree shots-list">
            {mismatches.map((one) => (
              <button
                type="button"
                key={one.id}
                aria-current={one === mismatch ? "true" : undefined}
                title={one.title}
                onClick={() => select(one.id)}
              >
                <span class="shots-name">
                  {one.name}
                  {one.suite && <span class="shots-suite">{one.suite}</span>}
                </span>
                {one.isNew && <span class="shots-new">New</span>}
              </button>
            ))}
          </nav>
        )}
        <section class="shots-main" aria-label="Screenshot comparison">
          {mismatch && service ? (
            <>
              <div class="review-toolbar">
                <div class="review-file-title">
                  <strong title={mismatch.title}>{mismatch.name}</strong>
                  {mismatch.suite && <span class="shots-suite">{mismatch.suite}</span>}
                </div>
                {several && (
                  <div class="review-file-navigation">
                    <span title="Alt+↑ and Alt+↓ move between them">
                      {index + 1} of {mismatches.length}
                    </span>
                    <button type="button" disabled={index === 0} onClick={() => move(-1)}>
                      Previous
                    </button>
                    <button type="button" disabled={index === mismatches.length - 1} onClick={() => move(1)}>
                      Next
                    </button>
                  </div>
                )}
                <CompareControls mismatch={mismatch} mode={mode} setMode={setMode} fit={fit} setFit={setFit} />
              </div>
              <ScreenshotCompare key={mismatch.id} mismatch={mismatch} mode={mode} fit={fit} read={service.image} />
            </>
          ) : result?.status === "unavailable" ? (
            <div class="empty">
              <p>{result.reason}</p>
              {screenshots.state === "new" && !moved && (
                <p>
                  CI did keep new screenshots, which can still be accepted. Look at them on GitHub first: accepting
                  commits them as they are.
                </p>
              )}
              {run && <p>{run}</p>}
            </div>
          ) : (
            <p class="empty">
              {problem
                ? "The screenshots could not be read. Refresh to try again."
                : result
                  ? "They show here as soon as CI has published them."
                  : "Reading CI's screenshots…"}
            </p>
          )}
        </section>
      </div>
    </dialog>
  );
}
