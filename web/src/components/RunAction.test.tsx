// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CONFIRM_MS, DONE_MS, RunAction } from "./RunAction.tsx";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A promise the test settles by hand. */
function later<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Lets the promises settle and Preact draw what came of them. */
async function flush(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

test("runs at once without a question, disabled and saying so while under way, then says what it did", async () => {
  const done = later<string>();
  const run = vi.fn(() => done.promise);
  render(<RunAction label="Re-run failed jobs" busy="Starting…" run={run} />);
  fireEvent.click(screen.getByRole("button", { name: "Re-run failed jobs" }));
  expect(run).toHaveBeenCalledOnce();
  const busy = screen.getByRole("button", { name: "Starting…" }) as HTMLButtonElement;
  expect(busy.disabled).toBe(true);
  expect(busy.getAttribute("aria-busy")).toBe("true");

  done.resolve("Re-run started.");
  await flush();
  expect(screen.getByRole("status").textContent).toBe("Re-run started.");
  expect(screen.queryByRole("button")).toBeNull();

  // By then the data shows it; the button is back for another go.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DONE_MS);
  });
  expect(screen.getByRole("button", { name: "Re-run failed jobs" })).toBeTruthy();
});

test("says why it failed next to the button, which can be tried again", async () => {
  const run = vi.fn(async () => {
    throw new Error("GitHub refused (403).");
  });
  render(<RunAction label="Re-run" name="Re-run build" busy="Starting…" run={run} />);
  fireEvent.click(screen.getByRole("button", { name: "Re-run build" }));
  await flush();
  expect(screen.getByRole("alert").textContent).toBe("GitHub refused (403).");
  fireEvent.click(screen.getByRole("button", { name: "Re-run build" }));
  expect(run).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("asks first, in place, and acts only on Confirm", async () => {
  const run = vi.fn(async () => "Approved production.");
  render(<RunAction label="Approve production" busy="Approving…" ask={() => "Approve production?"} run={run} />);
  fireEvent.click(screen.getByRole("button", { name: "Approve production" }));
  expect(run).not.toHaveBeenCalled();
  expect(screen.getByText("Approve production?")).toBeTruthy();
  const confirm = screen.getByRole("button", { name: "Confirm" });
  // The focus goes with the question, so the keyboard can answer it.
  expect(document.activeElement).toBe(confirm);

  fireEvent.click(confirm);
  expect(run).toHaveBeenCalledOnce();
  await flush();
  expect(screen.getByRole("status").textContent).toBe("Approved production.");
});

test("Cancel takes the question back, and so does waiting", async () => {
  const run = vi.fn(async () => "done");
  render(<RunAction label="Reject" busy="Rejecting…" secondary ask={() => "Reject production?"} run={run} />);
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByText("Reject production?")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Reject" }));

  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CONFIRM_MS - 1);
  });
  expect(screen.getByText("Reject production?")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(screen.queryByText("Reject production?")).toBeNull();
  const restored = screen.getByRole("button", { name: "Reject" }) as HTMLElement;
  expect(restored.className).toBe("action secondary");
  expect(document.activeElement).toBe(restored);
  expect(run).not.toHaveBeenCalled();
});

test("works out what it is about before asking, and says so meanwhile", async () => {
  const tag = later<string>();
  const run = vi.fn(async (prepared: string) => `Released ${prepared}.`);
  render(
    <RunAction<string>
      label="Release"
      busy="Releasing…"
      prepare={() => tag.promise}
      ask={(prepared) => `Release ${prepared}?`}
      run={run}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Release" }));
  expect((screen.getByRole("button", { name: "Checking…" }) as HTMLButtonElement).disabled).toBe(true);
  tag.resolve("v1.3.0");
  await flush();
  expect(screen.getByText("Release v1.3.0?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(screen.getByRole("button", { name: "Releasing…" })).toBeTruthy();
  expect(run).toHaveBeenCalledWith("v1.3.0");
  await flush();
  expect(screen.getByRole("status").textContent).toBe("Released v1.3.0.");
});

test("a failure to work it out is said without asking anything", async () => {
  const run = vi.fn(async () => "");
  render(
    <RunAction<string>
      label="Release"
      busy="Releasing…"
      prepare={async () => {
        throw new Error("Tag v3.1.0 already exists. Resolve it on GitHub before releasing.");
      }}
      ask={(prepared) => `Release ${prepared}?`}
      run={run}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Release" }));
  await flush();
  expect(screen.getByRole("alert").textContent).toBe(
    "Tag v3.1.0 already exists. Resolve it on GitHub before releasing.",
  );
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

test("says what came of it where onNotice puts it, instead of next to the button", async () => {
  const onNotice = vi.fn();
  const run = vi.fn(async () => {
    throw new Error("No.");
  });
  render(<RunAction label="Re-run" busy="Starting…" onNotice={onNotice} run={run} />);
  fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
  expect(onNotice).toHaveBeenLastCalledWith(undefined);
  await flush();
  expect(onNotice).toHaveBeenLastCalledWith({ text: "No.", failed: true });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an action that ends after its button went away changes nothing", async () => {
  const done = later<string>();
  const { unmount } = render(<RunAction label="Re-run" busy="Starting…" run={() => done.promise} />);
  fireEvent.click(screen.getByRole("button", { name: "Re-run" }));
  unmount();
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  done.resolve("Re-run started.");
  await flush();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DONE_MS);
  });
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

test("an undefined question goes straight on", async () => {
  const run = vi.fn(async (prepared: string) => `Released ${prepared}.`);
  render(
    <RunAction<string>
      label="Release"
      busy="Releasing…"
      prepare={async () => "v1.3.0"}
      ask={() => undefined}
      run={run}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Release" }));
  await flush();
  expect(run).toHaveBeenCalledWith("v1.3.0");
  expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Released v1.3.0.");
});

test("Confirm runs the action within the click", async () => {
  const draft = later<string>();
  let clicking = false;
  const during: boolean[] = [];
  const run = vi.fn(async (_prepared: string) => {
    during.push(clicking);
    return "Signed.";
  });
  render(
    <RunAction<string>
      label="Sign"
      busy="Signing…"
      prepare={() => draft.promise}
      ask={(prepared) => `Sign ${prepared}?`}
      run={run}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Sign" }));
  draft.resolve("v1.3.0-beta");
  await flush();
  // A passkey's prompt only shows for a click that is still being handled: nothing may be waited for before `run`.
  clicking = true;
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  clicking = false;
  expect(run).toHaveBeenCalledExactlyOnceWith("v1.3.0-beta");
  expect(during).toEqual([true]);
  await flush();
});

test("without a question the action runs within the click on the button itself", async () => {
  let clicking = false;
  const during: boolean[] = [];
  const run = vi.fn(async () => {
    during.push(clicking);
    return "Signed.";
  });
  render(<RunAction label="Sign" busy="Signing…" run={run} />);
  // A passkey's prompt only shows for a click that is still being handled: nothing may be waited for before `run`.
  clicking = true;
  fireEvent.click(screen.getByRole("button", { name: "Sign" }));
  clicking = false;
  expect(during).toEqual([true]);
  await flush();
});

test("a button that waits for what it acts on can't be pressed, and says so", async () => {
  const run = vi.fn(async () => "Signed.");
  const { rerender } = render(<RunAction label="Sign" name="Sign the release" busy="Signing…" waiting run={run} />);
  const waiting = screen.getByRole("button", { name: "Sign the release" }) as HTMLButtonElement;
  expect(waiting.disabled).toBe(true);
  expect(waiting.getAttribute("aria-busy")).toBe("true");
  expect(waiting.textContent).toBe("Checking…");
  fireEvent.click(waiting);
  await flush();
  expect(run).not.toHaveBeenCalled();

  rerender(<RunAction label="Sign" name="Sign the release" busy="Signing…" waiting={false} run={run} />);
  const ready = screen.getByRole("button", { name: "Sign the release" }) as HTMLButtonElement;
  expect(ready.disabled).toBe(false);
  expect(ready.textContent).toBe("Sign");
  fireEvent.click(ready);
  expect(run).toHaveBeenCalledOnce();
  await flush();
});

test("why the last press failed stays next to a button that waits again", async () => {
  const run = vi.fn(async (): Promise<string> => {
    throw new Error("Signing was cancelled or ran out of time.");
  });
  const { rerender } = render(<RunAction label="Sign" busy="Signing…" run={run} />);
  fireEvent.click(screen.getByRole("button", { name: "Sign" }));
  await flush();
  rerender(<RunAction label="Sign" busy="Signing…" waiting run={run} />);
  expect(screen.getByRole("alert").textContent).toBe("Signing was cancelled or ran out of time.");
  expect((screen.getByRole("button", { name: "Checking…" }) as HTMLButtonElement).disabled).toBe(true);
});

test("an action with nothing to say gives the button back", async () => {
  render(<RunAction label="Release" busy="Releasing…" run={async () => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Release" }));
  await flush();
  expect(screen.queryByRole("status")).toBeNull();
  expect((screen.getByRole("button", { name: "Release" }) as HTMLButtonElement).disabled).toBe(false);
});

test("the button points at what says more about it", () => {
  render(
    <>
      <span id="what">Signs v1.3.0-beta</span>
      <RunAction label="Sign" busy="Signing…" describedBy="what" run={async () => "Signed."} />
    </>,
  );
  expect(screen.getByRole("button", { name: "Sign" }).getAttribute("aria-describedby")).toBe("what");
});
