import type { Auth } from "../auth.ts";
import type { PullRequest } from "../model.ts";
import { createApi, GitHubError } from "./api.ts";

const ACCEPT_WORKFLOW = ".github/workflows/accept-screenshots.yml";
/** The workflow whose runs keep the screenshots, where the repository's file doesn't say. */
export const DEFAULT_WORKFLOW = "tests.yml";
/** The `workflow:` input the file passes on: a plain file name, as it becomes part of a request's path. */
const WORKFLOW_INPUT = /^[ \t]+workflow:[ \t]*(["']?)(\w[\w.-]*\.ya?ml)\1[ \t]*(?:#.*)?$/m;

/**
 * Which workflow's runs keep a repository's screenshots, such as `tests.yml`; undefined when the repository has no
 * accept-screenshots workflow.
 */
export type ScreenshotWorkflows = (repo: string) => Promise<string | undefined>;

/** Reads it from the file's answer by the contents API, whose base64 has line breaks in it. */
function workflowIn(file: { content?: unknown }): string {
  try {
    return WORKFLOW_INPUT.exec(atob(String(file.content)))?.[2] ?? DEFAULT_WORKFLOW;
  } catch {
    return DEFAULT_WORKFLOW;
  }
}

/** Asks each repository once, also when it has no such workflow; a failed read is asked again next time. */
export function createScreenshotWorkflows(auth: Auth): ScreenshotWorkflows {
  const api = createApi(auth);
  const asked = new Map<string, Promise<string | undefined>>();
  return (repo) => {
    let known = asked.get(repo);
    if (!known) {
      known = api
        .get<{ content?: unknown }>(`repos/${repo}/contents/${ACCEPT_WORKFLOW}`)
        .then(workflowIn, (error: unknown) => {
          if (error instanceof GitHubError && error.status === 404) return undefined;
          asked.delete(repo);
          throw error;
        });
      asked.set(repo, known);
    }
    return known;
  };
}

/**
 * Where to ask for the latest run of `workflow` for a pull request's head. Only the pull request's own runs count, as
 * they do for the accept-screenshots workflow: one started by hand on the same commit keeps no new screenshots.
 */
export function latestRunPath(pull: PullRequest, workflow: string): string {
  return `repos/${pull.repo}/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${pull.sha}&per_page=1`;
}
