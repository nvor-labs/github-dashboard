import type { Auth } from "../auth.ts";
import type { PullRequest, ScreenshotReport, ScreenshotService } from "../model.ts";
import { createApi, GitHubError } from "./api.ts";
import { createRepoImageReader, ImageTooLargeError } from "./images.ts";
import { parseScreenshotComment } from "./screenshot_comment.ts";
import { createScreenshotWorkflows, DEFAULT_WORKFLOW, latestRunPath } from "./screenshot_workflow.ts";
import { ActionError, worded } from "./writes.ts";

/** Who CI's comment is by. Anyone can write one that looks like it. */
const COMMENT_AUTHOR = "github-actions[bot]";
/**
 * The workflows that publish the images and write the comment, once the tests have finished. A repository has one of
 * them at most: they are asked for in this order.
 */
const PUBLISH_WORKFLOWS = ["publish-screenshots.yml", "e2e-publish.yml"];
/** How long after the tests the publishing workflow may take to show up among the runs. */
export const PUBLISH_GRACE_MS = 60_000;

type Run = { id: number; run_attempt?: number; status: string; html_url?: string; updated_at?: string };
type Comment = { user?: { login?: string } | null; body?: string | null; html_url?: string };

/** Whether the comment is of the head's latest run, and so of the images Accept screenshots would commit. */
function isCurrent(report: ScreenshotReport, run: Run | undefined, pull: PullRequest): boolean {
  if (report.runId === undefined) return report.headSha === pull.sha;
  return report.runId === run?.id && report.runAttempt === (run.run_attempt ?? 1);
}

/**
 * Reads the screenshot differences from the comment CI keeps on a pull request. The comment follows the tests by up to
 * a minute, and until then is of an earlier commit or run, so it is only `ready` once it is of the head's latest run.
 */
export function createScreenshotService(
  auth: Auth,
  readImage = createRepoImageReader(auth),
  screenshotWorkflowOf = createScreenshotWorkflows(auth),
): ScreenshotService {
  const api = createApi(auth);

  async function latestRun(pull: PullRequest): Promise<Run | undefined> {
    const workflow = (await screenshotWorkflowOf(pull.repo)) ?? DEFAULT_WORKFLOW;
    const { workflow_runs } = await api.get<{ workflow_runs: Run[] }>(latestRunPath(pull, workflow));
    return workflow_runs[0];
  }

  async function latestReport(pull: PullRequest): Promise<ScreenshotReport | undefined> {
    const comments = await api.list<Comment>(`repos/${pull.repo}/issues/${pull.number}/comments`);
    for (const { user, body, html_url } of comments) {
      const report =
        user?.login === COMMENT_AUTHOR ? parseScreenshotComment(body ?? "", pull.repo, pull.number) : undefined;
      // The first is the one CI updates.
      if (report) return { ...report, commentUrl: html_url ?? pull.url };
    }
    return undefined;
  }

  /** The latest runs of the repository's publishing workflow, or undefined when it has none. */
  async function publishingRuns(repo: string): Promise<Run[] | undefined> {
    for (const workflow of PUBLISH_WORKFLOWS) {
      try {
        const path = `repos/${repo}/actions/workflows/${workflow}/runs?per_page=5`;
        return (await api.get<{ workflow_runs: Run[] }>(path)).workflow_runs;
      } catch (error) {
        if (!(error instanceof GitHubError && error.status === 404)) throw error;
      }
    }
    return undefined;
  }

  /** Whether a comment of `run` may still come. The publishing runs don't say which pull request they are for. */
  async function isPublishing(pull: PullRequest, run: Run | undefined): Promise<boolean> {
    if (!run) return false;
    if (run.status !== "completed") return true;
    const publishing = await publishingRuns(pull.repo);
    if (!publishing) return false;
    return (
      publishing.some((one) => one.status !== "completed") ||
      Date.now() - Date.parse(run.updated_at ?? "") < PUBLISH_GRACE_MS
    );
  }

  return {
    read: (pull) =>
      worded(async () => {
        const [run, first] = await Promise.all([latestRun(pull), latestReport(pull)]);
        const runUrl = run?.html_url;
        let report = first;
        if (!report || !isCurrent(report, run, pull)) {
          if (await isPublishing(pull, run)) return { status: "publishing", runUrl };
          // It may have been published since the comment was read.
          if (run) report = await latestReport(pull);
        }
        if (report && isCurrent(report, run, pull)) {
          return report.mismatches.length > 0
            ? { status: "ready", report, runUrl }
            : { status: "unavailable", reason: "CI reported no screenshot differences for this commit.", runUrl };
        }
        return report && report.mismatches.length > 0
          ? { status: "stale", report, runUrl }
          : { status: "unavailable", reason: "CI published no screenshot differences for this commit.", runUrl };
      }),

    image: (ref) =>
      worded(async () => {
        try {
          return await readImage(ref);
        } catch (error) {
          // Each run's images take the place of the last one's.
          if (error instanceof GitHubError && error.status === 404) {
            throw new ActionError("CI has replaced or removed this image. Refresh to read the newest ones.");
          }
          throw error instanceof ImageTooLargeError ? new ActionError(error.message) : error;
        }
      }),
  };
}
