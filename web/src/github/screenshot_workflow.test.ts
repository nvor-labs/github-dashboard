// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { createScreenshotWorkflows } from "./screenshot_workflow.ts";
import { acceptWorkflow, fakeGitHub } from "./testing.ts";

const REPO = "octocat/weather-station";
const FILE = `repos/${REPO}/contents/.github/workflows/accept-screenshots.yml`;

/** Which workflow is read from the repository's accept-screenshots workflow, as GitHub answers it. */
const read = (answer: unknown) => createScreenshotWorkflows(fakeGitHub({ [FILE]: answer }).auth)(REPO);

test.each([
  ["plain", "ci.yml", "ci.yml"],
  ["in double quotes", '"ci.yml"', "ci.yml"],
  ["in single quotes", "'visual-tests.yaml'", "visual-tests.yaml"],
  ["with a comment after it", "ci.yml # where the screenshots are drawn", "ci.yml"],
])("the workflow's name is read %s", async (_how, written, name) => {
  await expect(read(acceptWorkflow(written))).resolves.toBe(name);
});

test("a file with Windows line endings is read too", async () => {
  const text = atob(acceptWorkflow("ci.yml").content).replaceAll("\n", "\r\n");
  await expect(read({ content: btoa(text) })).resolves.toBe("ci.yml");
});

test.each([
  ["a path", "../../secrets/ci.yml"],
  ["a query", "ci.yml?per_page=1"],
  ["a file that is no workflow", "ci.json"],
  ["an expression", "$" + "{{ inputs.workflow }}"],
  ["quotes that don't match", "\"ci.yml'"],
  ["nothing", ""],
])("%s isn't taken for a workflow's name: tests.yml is", async (_what, written) => {
  await expect(read(acceptWorkflow(written))).resolves.toBe("tests.yml");
});

test.each([
  ["doesn't name a workflow", { content: btoa("on: pull_request\n# workflow: ci.yml\n") }],
  ["has no content in the answer", { type: "file" }],
  ["can't be decoded", { content: "%%%" }],
])("tests.yml it is where the file %s", async (_why, answer) => {
  await expect(read(answer)).resolves.toBe("tests.yml");
});

test("a repository without the accept-screenshots workflow has none, and is asked about once", async () => {
  const { auth, calls } = fakeGitHub({});
  const workflowOf = createScreenshotWorkflows(auth);
  await expect(workflowOf(REPO)).resolves.toBeUndefined();
  await expect(workflowOf(REPO)).resolves.toBeUndefined();
  expect(calls).toEqual([FILE]);
});

test("each repository is asked about once, and again after a failure", async () => {
  let answers = 0;
  const other = "octocat/trail-maps";
  const { auth, calls } = fakeGitHub({
    [FILE]: () => (++answers === 1 ? Response.json({}, { status: 503 }) : Response.json(acceptWorkflow("ci.yml"))),
    [FILE.replace(REPO, other)]: acceptWorkflow("tests.yml"),
  });
  const workflowOf = createScreenshotWorkflows(auth);
  await expect(workflowOf(REPO)).rejects.toThrow("503");
  await expect(Promise.all([workflowOf(REPO), workflowOf(REPO), workflowOf(other)])).resolves.toEqual([
    "ci.yml",
    "ci.yml",
    "tests.yml",
  ]);
  expect(calls).toEqual([FILE, FILE, FILE.replace(REPO, other)]);
});
