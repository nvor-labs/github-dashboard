import type { RepoImageRef, ScreenshotMismatch, ScreenshotReport } from "../model.ts";
import { imageType } from "./images.ts";

/** How the comment starts that CI keeps on a pull request with its screenshots (the-max-mix's screenshot-comment.ts). */
export const SCREENSHOT_MARKER = "<!-- playwright-screenshots -->";

const MISMATCHES = "#### Screens that don't match their baseline";
/** What stands in the baseline's cell for a screenshot that has none. */
const NO_BASELINE = "none yet";
const RAW_ORIGIN = "https://raw.githubusercontent.com/";
const COMMIT = /^[0-9a-f]{40}$/;
/** The branch CI publishes its images on. */
const PAGES_BRANCH = "gh-pages";

/**
 * Where in `expectedRepo` the image at a raw.githubusercontent.com address is, or undefined for any other address. The
 * image is then read from GitHub's API with the user's token, so nothing but a plain path to an image is let through:
 * the address is taken apart as it is written, before anything resolves the `..` in it.
 */
export function parseRawGitHubImageUrl(rawUrl: string, expectedRepo: string): RepoImageRef | undefined {
  if (!rawUrl.startsWith(RAW_ORIGIN) || /[?#]/.test(rawUrl)) return undefined;
  let parts: string[];
  try {
    parts = rawUrl.slice(RAW_ORIGIN.length).split("/").map(decodeURIComponent);
  } catch {
    return undefined;
  }
  if (parts.some((part) => part === "" || part === "." || part === ".." || /[/\\]/.test(part))) return undefined;
  const [owner, name, ref, ...file] = parts;
  if (`${owner}/${name}`.toLowerCase() !== expectedRepo.toLowerCase()) return undefined;
  if (!ref || (ref !== PAGES_BRANCH && !COMMIT.test(ref))) return undefined;
  const path = file.join("/");
  return imageType(path) ? { repo: expectedRepo, ref, path } : undefined;
}

/** The two parts of a heading such as `settings-wifi (SettingsPanel.visual.test.tsx)`; either may have brackets too. */
function splitTitle(title: string): { name: string; suite: string | undefined } {
  let depth = 0;
  for (let at = title.length - 1; title.endsWith(")") && at > 0; at--) {
    if (title[at] === ")") depth++;
    if (title[at] === "(" && --depth === 0) {
      const name = title.slice(0, at).trim();
      return name ? { name, suite: title.slice(at + 1, -1) } : { name: title, suite: undefined };
    }
  }
  return { name: title, suite: undefined };
}

function imageIn(cell: string | undefined, repo: string): RepoImageRef | undefined {
  const url = /<img\b[^>]*?\ssrc="([^"]*)"/.exec(cell ?? "")?.[1];
  return url === undefined ? undefined : parseRawGitHubImageUrl(url, repo);
}

/** The first row of the table under a mismatch's heading, as its cells: baseline, this pull request, difference. */
function firstRow(lines: string[]): string[] {
  const separator = lines.findIndex((line) => /^\|(\s*:?-+:?\s*\|)+$/.test(line));
  const row = separator === -1 ? undefined : lines[separator + 1];
  if (!row?.startsWith("|")) return [];
  return row
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim());
}

function readMismatches(body: string, repo: string): ScreenshotMismatch[] {
  const lines = body.split("\n").map((line) => line.trim());
  const start = lines.indexOf(MISMATCHES);
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && line.startsWith("#### "));
  const section = lines.slice(start + 1, end === -1 ? undefined : end);
  const headings = section.flatMap((line, index) => (/^\*\*.+\*\*$/.test(line) ? [index] : []));
  // One whose images can't be made out is kept, without them: that it differs shouldn't go unsaid.
  return headings.map((from, index) => {
    const title = (section[from] ?? "").slice(2, -2);
    const cells = firstRow(section.slice(from + 1, headings[index + 1]));
    const actual = imageIn(cells[1], repo);
    return {
      id: `${index}:${title}`,
      title,
      ...splitTitle(title),
      baseline: imageIn(cells[0], repo),
      actual,
      diff: imageIn(cells[2], repo),
      isNew: cells[0] === NO_BASELINE && actual !== undefined,
    };
  });
}

/** What CI's comment says, or undefined when `body` isn't that comment. */
export function parseScreenshotComment(
  body: string,
  repo: string,
  pullNumber: number,
): Omit<ScreenshotReport, "commentUrl"> | undefined {
  if (!body.trimStart().startsWith(SCREENSHOT_MARKER)) return undefined;
  const mismatches = readMismatches(body, repo);
  const reportUrl = /\[Open the full report\]\((https:\/\/[^\s)]+)\)/.exec(body)?.[1];
  // Each run publishes into a folder of its own, which the report and the images are both in.
  const published = [reportUrl, ...mismatches.flatMap((one) => [one.actual?.path, one.diff?.path])];
  const folder = new RegExp(`(?:^|/)pr-${pullNumber}/(\\d+)-(\\d+)/`);
  const run = published.map((address) => folder.exec(address ?? "")).find((found) => found !== null);
  return {
    reportUrl,
    runId: run ? Number(run[1]) : undefined,
    runAttempt: run ? Number(run[2]) : undefined,
    headSha: mismatches.map((one) => one.baseline?.ref).find((ref) => ref !== undefined && COMMIT.test(ref)),
    mismatches,
  };
}
