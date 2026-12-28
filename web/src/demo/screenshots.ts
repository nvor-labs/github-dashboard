import type { FileImage, RepoImageRef, ScreenshotMismatch, ScreenshotService } from "../model.ts";
import { SCREENSHOT_PULLS } from "./data.ts";

/**
 * The demo's screenshot differences, for its pull request that restyles a map's legend: one that changed, one that
 * changed in size as well, and a new one.
 */

type Legend = { x: number; y: number; width: number; height: number; fill: string; ink: string; round: number };

/** A sample map with its legend. `changed` marks where two differ, over a faded map, as CI's difference images do. */
function map(width: number, height: number, legend: Legend | undefined, changed: Legend[] = []): string {
  const faded = changed.length > 0 ? ' opacity="0.25"' : "";
  const rows = [
    { colour: "#16a34a", label: "Easy" },
    { colour: "#2563eb", label: "Moderate" },
    { colour: "#dc2626", label: "Hard" },
  ];
  const drawn = legend && [
    `<rect x="${legend.x}" y="${legend.y}" width="${legend.width}" height="${legend.height}" rx="${legend.round}" fill="${legend.fill}" stroke="#94a3b8"/>`,
    ...rows.map(({ colour, label }, index) => {
      const y = legend.y + ((index + 0.5) * legend.height) / rows.length;
      return `<path d="M${legend.x + 12} ${y} h26" stroke="${colour}" stroke-width="5"/><text x="${legend.x + 48}" y="${y + 5}" font-family="sans-serif" font-size="15" fill="${legend.ink}">${label}</text>`;
    }),
  ];
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    '<rect width="100%" height="100%" fill="#fff"/>',
    `<g${faded}>`,
    '<rect width="100%" height="100%" fill="#e7f0dc"/>',
    `<path d="M0 ${height * 0.7} Q${width * 0.3} ${height * 0.5} ${width * 0.55} ${height * 0.75} T${width} ${height * 0.6} V${height} H0Z" fill="#bfdbfe"/>`,
    `<path d="M${width * 0.08} ${height * 0.6} C${width * 0.3} ${height * 0.1} ${width * 0.5} ${height * 0.7} ${width * 0.9} ${height * 0.35}" fill="none" stroke="#2563eb" stroke-width="5"/>`,
    `<path d="M${width * 0.12} ${height * 0.3} Q${width * 0.4} ${height * 0.45} ${width * 0.75} ${height * 0.15}" fill="none" stroke="#dc2626" stroke-width="5" stroke-dasharray="12 8"/>`,
    ...(drawn ?? []),
    "</g>",
    ...changed.map(
      (one) =>
        `<rect x="${one.x}" y="${one.y}" width="${one.width}" height="${one.height}" rx="${one.round}" fill="#ef4444" opacity="0.55"/>`,
    ),
    "</svg>",
  ].join("");
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

const OLD: Legend = { x: 20, y: 20, width: 130, height: 90, fill: "#ffffff", ink: "#334155", round: 0 };
const NEW: Legend = { x: 20, y: 20, width: 150, height: 112, fill: "#1e293b", ink: "#f1f5f9", round: 12 };

const IMAGES: Record<string, string> = {
  "legend.png": map(960, 600, OLD),
  "legend-actual.png": map(960, 600, NEW),
  "legend-diff.png": map(960, 600, OLD, [NEW]),
  "legend-phone.png": map(360, 560, OLD),
  "legend-phone-actual.png": map(360, 600, NEW),
  "legend-phone-diff.png": map(360, 600, OLD, [NEW]),
  "legend-collapsed-reference.png": map(360, 560, undefined),
};

const SUITE = "MapLegend.visual.test.tsx";

function mismatchesOf(repo: string): ScreenshotMismatch[] {
  const image = (path: string): RepoImageRef | undefined =>
    IMAGES[path] ? { repo, ref: "gh-pages", path } : undefined;
  return ["legend", "legend-phone", "legend-collapsed"].map((name) => {
    const baseline = image(`${name}.png`);
    return {
      id: name,
      title: `${name} (${SUITE})`,
      name,
      suite: SUITE,
      baseline,
      actual: image(`${name}-actual.png`) ?? image(`${name}-reference.png`),
      diff: image(`${name}-diff.png`),
      isNew: baseline === undefined,
    };
  });
}

/** The demo's answer to reading how a pull request's screenshots differ. */
export const demoScreenshots: ScreenshotService = {
  read: async (pull) =>
    // A new head has the accepted ones as its baselines.
    SCREENSHOT_PULLS.has(`${pull.repo}#${pull.number}`) && !pull.sha.endsWith("-updated")
      ? { status: "ready", report: { commentUrl: pull.url, mismatches: mismatchesOf(pull.repo) } }
      : { status: "unavailable", reason: "CI reported no screenshot differences for this commit." },

  async image({ path }): Promise<FileImage> {
    const url = IMAGES[path];
    if (!url) throw new Error("The demo has no such image.");
    return { url, bytes: Math.round(((url.length - url.indexOf(",") - 1) * 3) / 4) };
  },
};
