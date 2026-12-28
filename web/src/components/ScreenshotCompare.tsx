import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { imageType } from "../github/images.ts";
import type { FileImage, RepoImageRef, ScreenshotMismatch } from "../model.ts";
import { reasonOf } from "./actions.tsx";
import { formatBytes } from "./ImageDiff.tsx";

/** The ways of comparing a screenshot with its baseline. */
const MODES = [
  { value: "side", label: "Side by side" },
  { value: "swipe", label: "Swipe" },
  { value: "onion", label: "Onion skin" },
  { value: "diff", label: "Difference" },
] as const;
export type CompareMode = (typeof MODES)[number]["value"];

const SIDES = ["baseline", "actual", "diff"] as const;
type Side = (typeof SIDES)[number];
const LABELS: Record<Side, string> = { baseline: "Baseline", actual: "This PR", diff: "Difference" };
const ALTS: Record<Side, string> = { baseline: "baseline", actual: "this PR", diff: "difference" };

type Size = { width: number; height: number };
type SideState =
  | { status: "absent" }
  | { status: "loading" }
  | { status: "failed"; reason: string }
  | { status: "loaded"; image: FileImage };

/** The ways of comparing that a screenshot's images allow. */
function modesFor({ isNew, baseline, actual, diff }: ScreenshotMismatch) {
  if (isNew) return [];
  return MODES.filter(({ value }) =>
    value === "side" ? true : value === "diff" ? diff !== undefined : baseline !== undefined && actual !== undefined,
  );
}

/** The buttons that choose how to compare, and whether the images fit the window. */
export function CompareControls({
  mismatch,
  mode,
  setMode,
  fit,
  setFit,
}: {
  mismatch: ScreenshotMismatch;
  mode: CompareMode;
  setMode: (mode: CompareMode) => void;
  fit: boolean;
  setFit: (fit: boolean) => void;
}) {
  const modes = modesFor(mismatch);
  const chosen = modes.some(({ value }) => value === mode) ? mode : "side";
  return (
    <>
      {modes.length > 1 && (
        <fieldset class="review-view-controls" aria-label="Comparison">
          {modes.map(({ value, label }) => (
            <button type="button" key={value} aria-pressed={chosen === value} onClick={() => setMode(value)}>
              {label}
            </button>
          ))}
        </fieldset>
      )}
      <fieldset class="review-view-controls" aria-label="Zoom">
        <button type="button" aria-pressed={fit} onClick={() => setFit(true)}>
          Fit
        </button>
        <button type="button" aria-pressed={!fit} title="One image pixel per pixel" onClick={() => setFit(false)}>
          1:1
        </button>
      </fieldset>
    </>
  );
}

/** Reads a screenshot's images, and keeps the size of each once it is drawn. */
function useSides(mismatch: ScreenshotMismatch, read: (ref: RepoImageRef) => Promise<FileImage>) {
  const start = (): Record<Side, SideState> => {
    const state = (side: Side): SideState => ({ status: mismatch[side] ? "loading" : "absent" });
    return { baseline: state("baseline"), actual: state("actual"), diff: state("diff") };
  };
  const [states, setStates] = useState(start);
  const [sizes, setSizes] = useState<Partial<Record<Side, Size>>>({});
  const key = SIDES.map((side) => `${mismatch[side]?.ref}:${mismatch[side]?.path}`).join("|");
  useEffect(() => {
    let active = true;
    setStates(start());
    setSizes({});
    for (const side of SIDES) {
      const ref = mismatch[side];
      if (!ref) continue;
      const settle = (state: SideState) => active && setStates((previous) => ({ ...previous, [side]: state }));
      read(ref).then(
        (image) => settle({ status: "loaded", image }),
        (error: unknown) => settle({ status: "failed", reason: reasonOf(error) }),
      );
    }
    return () => {
      active = false;
    };
  }, [key, read]);
  return {
    states,
    sizes,
    sized: (side: Side, size: Size) => setSizes((previous) => ({ ...previous, [side]: size })),
  };
}

/**
 * Where images are drawn: as large as the largest of them, or smaller to fit the space there is. Images of different
 * sizes are drawn to the same scale from the same corner, so that what didn't move lies in the same place.
 */
function Stage({
  sizes,
  fit,
  class: name = "",
  children,
  onDrag,
}: {
  sizes: (Size | undefined)[];
  fit: boolean;
  class?: string;
  children: ComponentChildren;
  /** Told how far across the stage, from 0 to 1, the pointer is while it is held down. */
  onDrag?: (share: number) => void;
}) {
  const dragging = useRef(false);
  const width = Math.max(0, ...sizes.map((size) => size?.width ?? 0));
  const height = Math.max(0, ...sizes.map((size) => size?.height ?? 0));
  const drag = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    const area = event.currentTarget.getBoundingClientRect();
    if (area.width) onDrag?.(Math.min(1, Math.max(0, (event.clientX - area.left) / area.width)));
  };
  const finish = () => {
    dragging.current = false;
  };
  return (
    <div class="shot-canvas">
      <div
        class={`review-image-frame shot-stage ${fit ? "shot-fit" : ""} ${width && height ? "shot-sized" : ""} ${name}`}
        style={{ "--w": String(width), "--h": String(height) }}
        {...(onDrag && {
          onPointerDown: (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            dragging.current = true;
            drag(event);
          },
          onPointerMove: (event) => {
            if (dragging.current) drag(event);
          },
          onPointerUp: finish,
          onPointerCancel: finish,
        })}
      >
        {children}
      </div>
    </div>
  );
}

/** One screenshot beside, over or under its baseline, whichever way `mode` says and its images allow. */
export function ScreenshotCompare({
  mismatch,
  mode: wanted,
  fit,
  read,
}: {
  mismatch: ScreenshotMismatch;
  mode: CompareMode;
  fit: boolean;
  read: (ref: RepoImageRef) => Promise<FileImage>;
}) {
  const { states, sizes, sized } = useSides(mismatch, read);
  // How much of the baseline the swipe shows, and how much of this pull request's image the onion skin does, in percent.
  const [split, setSplit] = useState(50);
  const [opacity, setOpacity] = useState(50);
  const mode = modesFor(mismatch).some(({ value }) => value === wanted) ? wanted : "side";
  const { baseline, actual } = sizes;

  const draw = (side: Side, within?: Size) => {
    const state = states[side];
    const size = sizes[side];
    return state.status === "loaded" ? (
      <img
        src={state.image.url}
        alt={`${mismatch.name}, ${ALTS[side]}`}
        draggable={false}
        style={
          size && within
            ? { width: `${(size.width / within.width) * 100}%`, height: "auto" }
            : { width: "", height: "" }
        }
        onLoad={({ currentTarget: { naturalWidth: width, naturalHeight: height } }) => {
          if (width && height) sized(side, { width, height });
        }}
      />
    ) : null;
  };
  const about = (side: Side) => {
    const state = states[side];
    if (state.status !== "loaded") return undefined;
    const kind = imageType(mismatch[side]?.path ?? "")
      ?.replace(/^image\//, "")
      .replace(/\+xml$/, "")
      .toUpperCase();
    const size = sizes[side];
    return [kind, size && `${size.width} × ${size.height}`, formatBytes(state.image.bytes)].filter(Boolean).join(" · ");
  };
  const note = (side: Side) => {
    const state = states[side];
    if (state.status === "loading") return "Loading image…";
    if (state.status === "failed") return `Image could not be loaded. ${state.reason}`;
    return "There is no image of it here. Look at the comment on GitHub.";
  };
  const pane = (side: Side, label = LABELS[side]) => (
    <figure key={side} class={`review-image-pane shot-pane shot-pane-${side}`}>
      <figcaption class="shot-label">{label}</figcaption>
      {states[side].status === "loaded" ? (
        <>
          <p class="review-image-meta">{about(side)}</p>
          <Stage sizes={[sizes[side]]} fit={fit}>
            {draw(side)}
          </Stage>
        </>
      ) : (
        <p class="review-image-note">{note(side)}</p>
      )}
    </figure>
  );

  if (mismatch.isNew) {
    return <div class="shot-panes">{pane("actual", "New screenshot, no baseline yet")}</div>;
  }
  const differs =
    baseline && actual && (baseline.width !== actual.width || baseline.height !== actual.height) ? (
      <p class="shot-sizes">
        Sizes differ: {baseline.width} × {baseline.height} before, {actual.width} × {actual.height} in this PR.
      </p>
    ) : null;
  if (mode === "side") {
    return (
      <>
        {differs}
        <div class="shot-panes">
          {SIDES.filter((side) => side !== "diff" || mismatch.diff).map((side) => pane(side))}
        </div>
      </>
    );
  }
  if (mode === "diff") return <div class="shot-panes">{pane("diff")}</div>;

  const missing = (["baseline", "actual"] as const).filter((side) => states[side].status !== "loaded");
  if (missing.length > 0) {
    return (
      <div class="shot-panes">
        <p class="review-image-note">
          {missing.map((side) => (
            <span key={side}>
              {LABELS[side]}: {note(side)}{" "}
            </span>
          ))}
        </p>
      </div>
    );
  }
  const both =
    baseline && actual
      ? { width: Math.max(baseline.width, actual.width), height: Math.max(baseline.height, actual.height) }
      : undefined;
  const slider = (label: string, value: number, set: (value: number) => void) => (
    <input
      type="range"
      min="0"
      max="100"
      aria-label={label}
      value={value}
      onInput={(event) => set(Number(event.currentTarget.value))}
    />
  );
  return (
    <>
      {differs}
      <div class="shot-overlay">
        {mode === "swipe" ? (
          <Stage
            sizes={[baseline, actual]}
            fit={fit}
            class="shot-swipe"
            onDrag={(share) => setSplit(Math.round(share * 100))}
          >
            <div class="shot-layer">{draw("actual", both)}</div>
            <div class="shot-layer" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
              {draw("baseline", both)}
            </div>
            <span class="shot-curtain" style={{ left: `${split}%` }} />
          </Stage>
        ) : (
          <Stage sizes={[baseline, actual]} fit={fit}>
            <div class="shot-layer">{draw("baseline", both)}</div>
            <div class="shot-layer" style={{ opacity: String(opacity / 100) }}>
              {draw("actual", both)}
            </div>
          </Stage>
        )}
        <div class="shot-slider">
          <span class="shot-end-baseline">Baseline</span>
          {mode === "swipe"
            ? slider("Baseline shown", split, setSplit)
            : slider("This PR's opacity", opacity, setOpacity)}
          <span class="shot-end-actual">This PR</span>
          {mode === "onion" && (
            <fieldset class="review-view-controls" aria-label="Opacity">
              {[0, 50, 100].map((value) => (
                <button type="button" key={value} aria-pressed={opacity === value} onClick={() => setOpacity(value)}>
                  {value}%
                </button>
              ))}
            </fieldset>
          )}
        </div>
      </div>
    </>
  );
}
