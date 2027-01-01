import { useEffect, useState } from "preact/hooks";
import { type Bytes, formatPasskey, type Passkey } from "../../../shared/passkey.ts";
import type { Passkeys } from "../signing/passkey.ts";
import type { SigningSettings } from "../signing/settings.ts";
import { challengeFor } from "../signing/ssh.ts";
import { ConfirmButton, reasonOf, useAction } from "./actions.tsx";

/** What Try it signs. With the signature it shows, OpenSSH can check the passkey outside the browser too. */
const TEST_TEXT = "dashboard passkey test\n";

type Relay =
  { state: "asking" } | { state: "failed"; reason: string } | { state: "answered"; passkey: Passkey | undefined };

/**
 * The Settings section for the passkey that signs releases: create one, and try it. Creating only makes the passkey
 * and shows its line; the relay and the runner have to be given that line by hand before anything trusts it. Trying
 * signs a fixed text and checks the answer in this browser, which touches nothing outside it.
 */
export function PasskeySetup({
  passkeys,
  settings,
  copy = (text) => navigator.clipboard.writeText(text),
}: {
  passkeys: Passkeys;
  settings: () => Promise<SigningSettings>;
  /** Puts text on the clipboard; tests pass their own. */
  copy?: (text: string) => Promise<void>;
}) {
  const [relay, setRelay] = useState<Relay>({ state: "asking" });
  const [asked, setAsked] = useState(0);
  const [created, setCreated] = useState<Passkey>();
  const [challenge, setChallenge] = useState<Bytes>();
  const [signature, setSignature] = useState<string>();
  const [copied, setCopied] = useState<"line" | "signature">();
  const action = useAction();

  // `asked` is there to ask again.
  useEffect(() => {
    let current = true;
    setRelay({ state: "asking" });
    settings().then(
      (answer) => current && setRelay({ state: "answered", passkey: answer.passkey }),
      (error: unknown) => current && setRelay({ state: "failed", reason: reasonOf(error) }),
    );
    return () => {
      current = false;
    };
  }, [settings, asked]);

  // Worked out when the section loads, not on the click: the browser only asks the passkey for a click that has just
  // happened, with nothing waited for in between.
  useEffect(() => {
    let current = true;
    void challengeFor(TEST_TEXT).then((bytes) => current && setChallenge(bytes));
    return () => {
      current = false;
    };
  }, []);

  const passkey = created ?? (relay.state === "answered" ? relay.passkey : undefined);
  const line = passkey ? formatPasskey(passkey) : undefined;

  function create() {
    action.run("create", async () => {
      const made = await passkeys.create();
      setCreated(made);
      setSignature(undefined);
      setCopied(undefined);
    });
  }

  function tryIt(one: Passkey, bytes: Bytes) {
    setSignature(undefined);
    setCopied(undefined);
    action.run("try", async () => setSignature(await passkeys.sign(one, bytes)));
  }

  function copyText(what: "line" | "signature", text: string) {
    action.run("copy", async () => {
      try {
        await copy(text);
      } catch {
        throw new Error("Couldn't copy it. Select the text and copy it by hand.");
      }
      setCopied(what);
    });
  }

  return (
    <section class="panel settings" aria-labelledby="signing-heading">
      <div class="panel-heading">
        <h2 id="signing-heading">Release signing</h2>
      </div>
      <div class="settings-body">
        <p>
          A passkey can sign a release's tag, which a runner that builds only what was approved then accepts. The
          passkey is for this site alone, and using it takes Face ID, Touch ID or the device's passcode.
        </p>

        {relay.state === "asking" && <p class="quiet">Asking the relay…</p>}
        {relay.state === "failed" && (
          <div class="permission">
            <span role="alert" class="problem">
              {relay.reason}
            </span>
            <button type="button" onClick={() => setAsked(asked + 1)}>
              Ask again
            </button>
          </div>
        )}

        {relay.state === "answered" && !passkey && (
          <div class="permission">
            <span>The relay has no passkey yet.</span>
            <button type="button" disabled={!!action.busy} onClick={create}>
              {action.busy === "create" ? "Creating…" : "Create a passkey"}
            </button>
          </div>
        )}

        {relay.state === "answered" && passkey && line && (
          <>
            <textarea class="signing-text" aria-label="The passkey's line" readOnly rows={4} value={line} />
            {created ? (
              <p>
                This passkey isn't trusted anywhere yet. Set the line as the relay's <code>SIGNING_PASSKEY</code>, and
                save it as <code>passkey.pub</code> for the runner's <code>setup.sh trust gitlab</code>.
              </p>
            ) : (
              <p>
                The relay has this passkey. The runner takes the same line, saved as <code>passkey.pub</code>, for its{" "}
                <code>setup.sh trust gitlab</code>.
              </p>
            )}
            <div class="permission">
              <button type="button" disabled={!!action.busy} onClick={() => copyText("line", line)}>
                {copied === "line" ? "Copied" : "Copy the line"}
              </button>
              <button
                type="button"
                disabled={!!action.busy || !challenge}
                onClick={() => challenge && tryIt(passkey, challenge)}
              >
                {action.busy === "try" ? "Waiting for the passkey…" : "Try it"}
              </button>
            </div>

            {signature && (
              <>
                <p>It works: signed and checked in this browser.</p>
                <textarea class="signing-text" aria-label="The signature" readOnly rows={8} value={signature} />
                <div class="permission">
                  <button type="button" disabled={!!action.busy} onClick={() => copyText("signature", signature)}>
                    {copied === "signature" ? "Copied" : "Copy the signature"}
                  </button>
                </div>
                <p class="quiet">
                  The signature is of the text <code>dashboard passkey test</code> and a newline, for checking with{" "}
                  <code>ssh-keygen -Y verify</code> as well (see the README).
                </p>
              </>
            )}

            <div class="permission">
              <span class="quiet">
                A new passkey works only once both the relay and the runner have it. This one stays as it is.
              </span>
              <ConfirmButton
                label="Create another passkey"
                confirmLabel="Create a new passkey"
                busyLabel="Creating…"
                busy={action.busy === "create"}
                disabled={!!action.busy}
                onConfirm={create}
              />
            </div>
          </>
        )}

        {action.problem && (
          <p role="alert" class="problem">
            {action.problem}
          </p>
        )}
      </div>
    </section>
  );
}
