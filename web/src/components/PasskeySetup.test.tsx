// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, expect, test, vi } from "vitest";
import { formatPasskey, type Passkey } from "../../../shared/passkey.ts";
import type { Passkeys } from "../signing/passkey.ts";
import type { SigningSettings } from "../signing/settings.ts";
import { challengeFor } from "../signing/ssh.ts";
import { pretendPasskey } from "../signing/testing.ts";
import { PasskeySetup } from "./PasskeySetup.tsx";

afterEach(cleanup);

const SIGNATURE = "-----BEGIN SSH SIGNATURE-----\nU1NIU0lH\n-----END SSH SIGNATURE-----";
const known = pretendPasskey().passkey;

function passkeys(made: Passkey = pretendPasskey().passkey) {
  return {
    create: vi.fn<Passkeys["create"]>(async () => made),
    sign: vi.fn<Passkeys["sign"]>(async () => SIGNATURE),
  };
}

const relay = (passkey?: Passkey) => async (): Promise<SigningSettings> => ({ passkey, repos: [] });

/** The Try it button, once the page has worked out what to sign. */
async function tryIt(): Promise<HTMLButtonElement> {
  const button = (await screen.findByRole("button", { name: "Try it" })) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
}

test("with no passkey known to the relay, creates one and says where its line goes", async () => {
  const made = pretendPasskey().passkey;
  const all = passkeys(made);
  const copy = vi.fn(async (_text: string) => {});
  render(<PasskeySetup passkeys={all} settings={relay()} copy={copy} />);
  expect(screen.getByRole("heading", { name: "Release signing" })).toBeTruthy();
  const create = await screen.findByRole("button", { name: "Create a passkey" });
  expect(screen.queryByRole("button", { name: "Try it" })).toBeNull();

  fireEvent.click(create);
  // Straight from the click, as the browser only asks for one that has just happened.
  expect(all.create).toHaveBeenCalledOnce();
  const line = (await screen.findByLabelText("The passkey's line")) as HTMLTextAreaElement;
  expect(line.value).toBe(formatPasskey(made));
  expect(line.readOnly).toBe(true);
  const where = screen.getByText(/isn't trusted anywhere yet/).textContent ?? "";
  expect(where).toContain("SIGNING_PASSKEY");
  expect(where).toContain("passkey.pub");
  expect(where).toContain("setup.sh trust gitlab");

  fireEvent.click(screen.getByRole("button", { name: "Copy the line" }));
  expect(copy).toHaveBeenCalledWith(formatPasskey(made));
  expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();

  // And it can be tried before the relay knows of it.
  fireEvent.click(await tryIt());
  expect(all.sign.mock.calls[0]?.[0]).toEqual(made);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("with a passkey known, tries it and shows the signature to copy", async () => {
  const all = passkeys();
  const copy = vi.fn(async (_text: string) => {});
  render(<PasskeySetup passkeys={all} settings={relay(known)} copy={copy} />);
  const button = await tryIt();
  expect(screen.queryByRole("button", { name: "Create a passkey" })).toBeNull();
  expect((screen.getByLabelText("The passkey's line") as HTMLTextAreaElement).value).toBe(formatPasskey(known));
  expect(screen.getByText(/The relay has this passkey/)).toBeTruthy();

  fireEvent.click(button);
  expect(await screen.findByText("It works: signed and checked in this browser.")).toBeTruthy();
  expect((screen.getByLabelText("The signature") as HTMLTextAreaElement).value).toBe(SIGNATURE);
  fireEvent.click(screen.getByRole("button", { name: "Copy the signature" }));
  expect(copy).toHaveBeenCalledWith(SIGNATURE);
});

test("Try it asks the passkey straight from the click, with what was worked out before it", async () => {
  const all = passkeys();
  render(<PasskeySetup passkeys={all} settings={relay(known)} />);
  const button = await tryIt();
  expect(all.sign).not.toHaveBeenCalled();
  fireEvent.click(button);
  // By the time the click has been handled, not a moment later.
  expect(all.sign).toHaveBeenCalledOnce();
  expect(all.sign).toHaveBeenCalledWith(known, await challengeFor("dashboard passkey test\n"));
  await screen.findByText("It works: signed and checked in this browser.");
});

test("says why when the passkey fails", async () => {
  const all = passkeys();
  all.sign.mockRejectedValueOnce(new Error("Signing was cancelled or ran out of time."));
  render(<PasskeySetup passkeys={all} settings={relay(known)} />);
  fireEvent.click(await tryIt());
  expect((await screen.findByRole("alert")).textContent).toBe("Signing was cancelled or ran out of time.");
  expect(screen.queryByText("It works: signed and checked in this browser.")).toBeNull();

  // The next try starts clean.
  fireEvent.click(await tryIt());
  expect(await screen.findByText("It works: signed and checked in this browser.")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("says why when a passkey can't be created, or the line can't be copied", async () => {
  const all = passkeys();
  all.create.mockRejectedValueOnce(new Error("This browser can't use passkeys."));
  const copy = vi.fn(async (_text: string) => {
    throw new Error("Not allowed");
  });
  render(<PasskeySetup passkeys={all} settings={relay()} copy={copy} />);
  fireEvent.click(await screen.findByRole("button", { name: "Create a passkey" }));
  expect((await screen.findByRole("alert")).textContent).toBe("This browser can't use passkeys.");
  expect(screen.queryByLabelText("The passkey's line")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Create a passkey" }));
  fireEvent.click(await screen.findByRole("button", { name: "Copy the line" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Couldn't copy it. Select the text and copy it by hand.");
});

test("says so when the relay can't be asked, and asks again", async () => {
  const unreachable = "Can't reach the relay to see whether this release has to be signed. Try again.";
  const settings = vi
    .fn<() => Promise<SigningSettings>>()
    .mockRejectedValueOnce(new Error(unreachable))
    .mockResolvedValueOnce({ passkey: known, repos: [] });
  render(<PasskeySetup passkeys={passkeys()} settings={settings} />);
  expect((await screen.findByRole("alert")).textContent).toBe(unreachable);
  // Whether there is a passkey isn't known, so neither is offered.
  expect(screen.queryByRole("button", { name: "Create a passkey" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Try it" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
  await tryIt();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("creating another passkey asks first", async () => {
  const made = pretendPasskey().passkey;
  const all = passkeys(made);
  render(<PasskeySetup passkeys={all} settings={relay(known)} />);
  await tryIt();
  expect(screen.getByText(/works only once both the relay and the runner have it/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create another passkey" }));
  expect(all.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(all.create).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Create another passkey" }));
  fireEvent.click(screen.getByRole("button", { name: "Create a new passkey" }));
  expect(all.create).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect((screen.getByLabelText("The passkey's line") as HTMLTextAreaElement).value).toBe(formatPasskey(made)),
  );
  // The new one is the one tried from now on.
  fireEvent.click(await tryIt());
  expect(all.sign.mock.calls[0]?.[0]).toEqual(made);
});
