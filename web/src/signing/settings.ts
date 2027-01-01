import { type Passkey, parsePasskey } from "../../../shared/passkey.ts";

/** What the relay says of release signing: the passkey, if it has one, and the projects whose releases are signed. */
export type SigningSettings = { passkey: Passkey | undefined; repos: string[] };

const UNREACHABLE = "Can't reach the relay to see whether this release has to be signed. Try again.";

/**
 * Asks the relay, and keeps the answer once there is one. A failure isn't kept.
 *
 * Anything but the relay's own answer is a failure, and never read as "nothing is signed": a sign-in page from the
 * proxy in front of the relay, say, must not let an unsigned release through.
 */
export function createSigningSettings(
  fetcher: typeof fetch = (...args) => fetch(...args),
): () => Promise<SigningSettings> {
  let kept: Promise<SigningSettings> | undefined;

  async function read(): Promise<SigningSettings> {
    try {
      const response = await fetcher("api/signing", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const settings = understood(await response.json());
      if (!settings) {
        throw new Error("Not the settings");
      }
      return settings;
    } catch {
      throw new Error(UNREACHABLE);
    }
  }

  return () => {
    if (!kept) {
      const asked = read();
      kept = asked;
      asked.catch(() => {
        if (kept === asked) {
          kept = undefined;
        }
      });
    }
    return kept;
  };
}

function understood(answer: unknown): SigningSettings | undefined {
  if (typeof answer !== "object" || answer === null) {
    return undefined;
  }
  const { passkey, repos } = answer as { passkey?: unknown; repos?: unknown };
  if (!Array.isArray(repos) || !repos.every((repo) => typeof repo === "string" && repo !== "")) {
    return undefined;
  }
  if (passkey === null) {
    return { passkey: undefined, repos };
  }
  const parsed = typeof passkey === "string" ? parsePasskey(passkey) : undefined;
  return parsed ? { passkey: parsed, repos } : undefined;
}
