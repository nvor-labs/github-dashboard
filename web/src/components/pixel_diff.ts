/** What sets the pixels that differ apart in a difference image. */
const CHANGED = [230, 30, 70] as const;
/** How much of the after image shows faintly where nothing changed, so that the changes can be placed. */
const FAINT = 0.12;
/**
 * How far apart two colours may be, as a share of the furthest two can be, and still count as the same. Small enough
 * that a moved line of text shows, large enough that the noise of compressing an image does not.
 */
const THRESHOLD = 0.1;
/** The largest image, in pixels, compared on the page: a larger one would hold the page up for too long. */
export const MAX_PIXELS = 40_000_000;

/** The pixels of an image, four bytes each (red, green, blue, alpha), row by row. */
export type Pixels = { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };
export type PixelDiff = Pixels & { changed: number; total: number };

/** A colour channel laid over white, as far as it is opaque. */
function overWhite(value: number, alpha: number): number {
  return 255 + ((value - 255) * alpha) / 255;
}

/** How far apart two colours look, from 0 to 1, by their brightness and hue (YIQ), where brightness counts most. */
function distance(one: Uint8ClampedArray, at: number, other: Uint8ClampedArray, to: number): number {
  const r1 = overWhite(one[at] ?? 0, one[at + 3] ?? 0);
  const g1 = overWhite(one[at + 1] ?? 0, one[at + 3] ?? 0);
  const b1 = overWhite(one[at + 2] ?? 0, one[at + 3] ?? 0);
  const r2 = overWhite(other[to] ?? 0, other[to + 3] ?? 0);
  const g2 = overWhite(other[to + 1] ?? 0, other[to + 3] ?? 0);
  const b2 = overWhite(other[to + 2] ?? 0, other[to + 3] ?? 0);
  const y = (r1 - r2) * 0.29889531 + (g1 - g2) * 0.58662247 + (b1 - b2) * 0.11448223;
  const i = (r1 - r2) * 0.59597799 - (g1 - g2) * 0.2741761 - (b1 - b2) * 0.32180189;
  const q = (r1 - r2) * 0.21147017 - (g1 - g2) * 0.52261711 + (b1 - b2) * 0.31114694;
  return Math.sqrt((0.5053 * y * y + 0.299 * i * i + 0.1957 * q * q) / 35215);
}

/**
 * Where two images differ, as an image as large as the larger of them: the pixels that differ in a strong colour, the
 * rest as a faint grey of the after image. Both are laid from the top left corner, and where only one of them reaches,
 * the pixels differ.
 */
export function diffPixels(before: Pixels, after: Pixels): PixelDiff {
  const width = Math.max(before.width, after.width);
  const height = Math.max(before.height, after.height);
  const data = new Uint8ClampedArray(width * height * 4);
  let changed = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const out = (y * width + x) * 4;
      const inBefore = x < before.width && y < before.height;
      const inAfter = x < after.width && y < after.height;
      const from = (y * before.width + x) * 4;
      const to = (y * after.width + x) * 4;
      if (!inBefore || !inAfter || distance(before.data, from, after.data, to) > THRESHOLD) {
        changed++;
        data[out] = CHANGED[0];
        data[out + 1] = CHANGED[1];
        data[out + 2] = CHANGED[2];
        data[out + 3] = 255;
        continue;
      }
      const alpha = after.data[to + 3] ?? 0;
      const grey =
        overWhite(after.data[to] ?? 0, alpha) * 0.299 +
        overWhite(after.data[to + 1] ?? 0, alpha) * 0.587 +
        overWhite(after.data[to + 2] ?? 0, alpha) * 0.114;
      const faint = 255 + (grey - 255) * FAINT;
      data[out] = faint;
      data[out + 1] = faint;
      data[out + 2] = faint;
      data[out + 3] = 255;
    }
  }
  return { width, height, data, changed, total: width * height };
}

/** How many pixels differ, for people: never "0%" where some do, nor "100%" where some don't. */
export function describeChange(changed: number, total: number): string {
  if (changed === 0) return "No pixel differs";
  const share = (changed / total) * 100;
  const percent =
    share < 0.1
      ? "under 0.1%"
      : share > 99.9 && changed < total
        ? "over 99.9%"
        : `${share.toFixed(share < 10 ? 1 : 0)}%`;
  return `${changed.toLocaleString("en")} ${changed === 1 ? "pixel differs" : "pixels differ"} (${percent})`;
}

/** An image's pixels, by drawing it from its address; rejects where the browser can't. */
async function pixelsOf(url: string): Promise<Pixels> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (!width || !height) throw new Error("The image has no size to compare.");
  if (width * height > MAX_PIXELS) throw new Error("The image is too large to compare here.");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser can't compare images.");
  context.drawImage(image, 0, 0);
  return { width, height, data: context.getImageData(0, 0, width, height).data };
}

/** Where two images differ, as a PNG `data:` address and how many of its pixels differ. */
export async function diffImages(
  beforeUrl: string,
  afterUrl: string,
): Promise<{ url: string; width: number; height: number; changed: number; total: number }> {
  const [before, after] = await Promise.all([pixelsOf(beforeUrl), pixelsOf(afterUrl)]);
  if (Math.max(before.width, after.width) * Math.max(before.height, after.height) > MAX_PIXELS) {
    throw new Error("The images are too large to compare here.");
  }
  const diff = diffPixels(before, after);
  const canvas = document.createElement("canvas");
  canvas.width = diff.width;
  canvas.height = diff.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser can't compare images.");
  context.putImageData(new ImageData(diff.data, diff.width, diff.height), 0, 0);
  const { width, height, changed, total } = diff;
  return { url: canvas.toDataURL("image/png"), width, height, changed, total };
}
