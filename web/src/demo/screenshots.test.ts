import { expect, test } from "vitest";
import { pull } from "../components/testing.ts";
import { SCREENSHOT_PULLS } from "./data.ts";
import { demoScreenshots } from "./screenshots.ts";

const [sample = ""] = SCREENSHOT_PULLS;
const [repo = "", number] = sample.split("#");
const changed = pull({ repo, number: Number(number) });

test("the demo's screenshots show every way of comparing: a difference, another size and a new one", async () => {
  const result = await demoScreenshots.read(changed);
  const mismatches = result.status === "ready" ? result.report.mismatches : [];
  expect(mismatches.some((one) => one.baseline && one.actual && one.diff)).toBe(true);
  expect(mismatches.some((one) => one.isNew && !one.baseline)).toBe(true);
  for (const ref of mismatches.flatMap((one) => [one.baseline, one.actual, one.diff])) {
    if (ref) expect((await demoScreenshots.image(ref)).url).toMatch(/^data:image\/svg\+xml;base64,/);
  }
});

test("the demo has none for other pull requests, nor for a head whose screenshots were accepted", async () => {
  await expect(demoScreenshots.read(pull())).resolves.toMatchObject({ status: "unavailable" });
  await expect(demoScreenshots.read({ ...changed, sha: `${changed.sha}-updated` })).resolves.toMatchObject({
    status: "unavailable",
  });
  await expect(demoScreenshots.image({ repo, ref: "gh-pages", path: "none.png" })).rejects.toThrow("no such image");
});
