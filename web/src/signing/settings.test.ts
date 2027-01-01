import { expect, test, vi } from "vitest";
import { formatPasskey } from "../../../shared/passkey.ts";
import { createSigningSettings } from "./settings.ts";
import { pretendPasskey } from "./testing.ts";

const UNREACHABLE = "Can't reach the relay to see whether this release has to be signed. Try again.";
const { passkey } = pretendPasskey();

function answering(...answers: (() => Response | Promise<Response>)[]) {
  const fetcher = vi.fn<typeof fetch>(async () => {
    const next = answers.shift();
    if (!next) {
      throw new Error("Asked once too often");
    }
    return next();
  });
  return fetcher;
}

test("asks once, and keeps the answer", async () => {
  const fetcher = answering(() => Response.json({ passkey: formatPasskey(passkey), repos: ["nvor-labs/the-max-mix"] }));
  const settings = createSigningSettings(fetcher);
  const both = await Promise.all([settings(), settings()]);
  expect(both[0]).toEqual({ passkey, repos: ["nvor-labs/the-max-mix"] });
  expect(await settings()).toEqual(both[0]);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]?.[0]).toBe("api/signing");
});

test("a relay with nothing set signs nothing", async () => {
  const settings = createSigningSettings(answering(() => Response.json({ passkey: null, repos: [] })));
  expect(await settings()).toEqual({ passkey: undefined, repos: [] });
});

test("asks again after a failure", async () => {
  const fetcher = answering(
    () => {
      throw new TypeError("Failed to fetch");
    },
    () => new Response("Bad gateway", { status: 502 }),
    () => Response.json({ passkey: null, repos: [] }),
  );
  const settings = createSigningSettings(fetcher);
  await expect(settings()).rejects.toThrow(UNREACHABLE);
  await expect(settings()).rejects.toThrow(UNREACHABLE);
  expect(await settings()).toEqual({ passkey: undefined, repos: [] });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("an answer that isn't the settings is a failure", async () => {
  const line = formatPasskey(passkey);
  const answers = [
    () => new Response("<!doctype html><title>Sign in</title>", { headers: { "Content-Type": "text/html" } }),
    () => Response.json({}),
    () => Response.json(null),
    () => Response.json({ passkey: null }),
    () => Response.json({ repos: [] }),
    () => Response.json({ passkey: null, repos: "nvor-labs/the-max-mix" }),
    () => Response.json({ passkey: null, repos: [7] }),
    () => Response.json({ passkey: "ssh-ed25519 AAAA", repos: [] }),
    () => Response.json({ passkey: 7, repos: [] }),
    () => Response.json({ passkey: line, repos: [""] }),
  ];
  const settings = createSigningSettings(answering(...answers));
  for (const _ of answers) {
    await expect(settings()).rejects.toThrow(UNREACHABLE);
  }
});
