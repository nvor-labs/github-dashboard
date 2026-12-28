import type { Auth } from "../auth.ts";
import type { PullRequest, ScreenshotReport, ScreenshotService } from "../model.ts";
import { createApi, GitHubError } from "./api.ts";
import { createRepoImageReader, ImageTooLargeError } from "./images.ts";
import { parseScreenshotComment } from "./screenshot_comment.ts";
import { ActionError, worded } from "./writes.ts";

/** Who CI's comment is by. Anyone can write one that looks like it. */
const COMMENT_AUTHOR = "github-actions[bot]";
/** The workflow that publishes the images and writes the comment, once tests.yml has finished. */
const PUBLISH_WORKFLOW = "e2e-publish.yml";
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
export function createScreenshotService(auth: Auth, readImage = createRepoImageReader(auth)): ScreenshotService {
  const api = createApi(auth);

  async function latestRun(pull: PullRequest): Promise<Run | undefined> {
    const { workflow_runs } = await api.get<{ workflow_runs: Run[] }>(
      `repos/${pull.repo}/actions/workflows/tests.yml/runs?head_sha=${pull.sha}&per_page=1`,
    );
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

  /** Whether a comment of `run` may still come. The publishing runs don't say which pull request they are for. */
  async function isPublishing(pull: PullRequest, run: Run | undefined): Promise<boolean> {
    if (!run) return false;
    if (run.status !== "completed") return true;
    try {
      const { workflow_runs } = await api.get<{ workflow_runs: Run[] }>(
        `repos/${pull.repo}/actions/workflows/${PUBLISH_WORKFLOW}/runs?per_page=5`,
      );
      return (
        workflow_runs.some((one) => one.status !== "completed") ||
        Date.now() - Date.parse(run.updated_at ?? "") < PUBLISH_GRACE_MS
      );
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return false;
      throw error;
    }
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
