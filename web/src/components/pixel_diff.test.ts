import { expect, test } from "vitest";
import { describeChange, diffPixels, type Pixels } from "./pixel_diff.ts";

/** An image of one colour. */
function filled(width: number, height: number, [r, g, b, a]: number[]): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < data.length; at += 4) data.set([r ?? 0, g ?? 0, b ?? 0, a ?? 255], at);
  return { width, height, data };
}

const pixel = (image: Pixels, x: number, y: number) => [
  ...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4),
];

test("the same images differ nowhere, and show faintly", () => {
  const diff = diffPixels(filled(3, 2, [0, 0, 0, 255]), filled(3, 2, [0, 0, 0, 255]));
  expect(diff).toMatchObject({ width: 3, height: 2, changed: 0, total: 6 });
  const [r, g, b, a] = pixel(diff, 1, 1);
  expect(r).toBeGreaterThan(200);
  expect([r, g, a]).toEqual([b, b, 255]);
});

test("a pixel that changed colour stands out", () => {
  const after = filled(2, 2, [255, 255, 255, 255]);
  after.data.set([0, 0, 0, 255], (1 * 2 + 0) * 4);
  const diff = diffPixels(filled(2, 2, [255, 255, 255, 255]), after);
  expect(diff.changed).toBe(1);
  expect(pixel(diff, 0, 1)).toEqual([230, 30, 70, 255]);
  expect(pixel(diff, 1, 1)).not.toEqual([230, 30, 70, 255]);
});

test("a colour too close to tell apart doesn't count", () => {
  expect(diffPixels(filled(1, 1, [100, 100, 100, 255]), filled(1, 1, [102, 101, 100, 255])).changed).toBe(0);
});

test("transparent pixels are the same whatever colour they hold", () => {
  expect(diffPixels(filled(1, 1, [255, 0, 0, 0]), filled(1, 1, [0, 0, 255, 0])).changed).toBe(0);
});

test("where only the larger image reaches, the pixels differ", () => {
  const diff = diffPixels(filled(2, 2, [9, 9, 9, 255]), filled(3, 2, [9, 9, 9, 255]));
  expect(diff).toMatchObject({ width: 3, height: 2, changed: 2, total: 6 });
  expect(pixel(diff, 2, 0)).toEqual([230, 30, 70, 255]);
});

test("how many pixels differ is said in words", () => {
  expect(describeChange(0, 100)).toBe("No pixel differs");
  expect(describeChange(1, 100)).toBe("1 pixel differs (1.0%)");
  expect(describeChange(1, 10_000)).toBe("1 pixel differs (under 0.1%)");
  expect(describeChange(12_345, 50_000)).toBe("12,345 pixels differ (25%)");
  expect(describeChange(99_999, 100_000)).toBe("99,999 pixels differ (over 99.9%)");
  expect(describeChange(100, 100)).toBe("100 pixels differ (100%)");
});
