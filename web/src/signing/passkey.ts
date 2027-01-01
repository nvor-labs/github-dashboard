import type { Bytes, Passkey } from "../../../shared/passkey.ts";
import { sshSignature } from "./ssh.ts";

/** The browser's passkeys, as release signing uses them. Tests and the demo pass their own. */
export type Passkeys = {
  /** Makes a passkey for this site, after the browser asked the person. */
  create(): Promise<Passkey>;
  /** Calls the browser before it waits for anything, so that a click just before still counts. */
  sign(passkey: Passkey, challenge: Bytes): Promise<string>;
};

const UNSUPPORTED = "This browser can't use passkeys.";
const UNREADABLE = "This browser didn't give the new passkey's public key in a form that can be used.";
/** ECDSA on P-256 with SHA-256, the one kind OpenSSH checks for a passkey. */
const ES256 = -7;

/**
 * Passkeys through WebAuthn (`navigator.credentials`). A passkey is made for this host alone, not for the domain
 * above it, so no other site there can ask it for a signature; and both making and using one insist that the device
 * checks who is there (Face ID, Touch ID, a PIN).
 */
export function browserPasskeys(
  credentials: CredentialsContainer | undefined = globalThis.navigator?.credentials,
  host: { hostname: string } = globalThis.location,
): Passkeys {
  return {
    async create() {
      if (typeof credentials?.create !== "function") {
        throw new Error(UNSUPPORTED);
      }
      let made: Credential | null;
      try {
        made = await credentials.create({
          publicKey: {
            rp: { id: host.hostname, name: "GitHub dashboard" },
            // A user of its own each time: with the same one, a new passkey would replace the one that is trusted.
            user: {
              id: crypto.getRandomValues(new Uint8Array(16)),
              name: "Release signing",
              displayName: "Release signing",
            },
            // Nothing checks the attestation, so the challenge only has to be there.
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            pubKeyCredParams: [{ type: "public-key", alg: ES256 }],
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
          },
        });
      } catch (error) {
        throw inWords(error, "Creating the passkey was cancelled or ran out of time.");
      }
      if (!made) {
        throw new Error("Creating the passkey was cancelled or ran out of time.");
      }
      const { rawId, response } = made as PublicKeyCredential & { response: AuthenticatorAttestationResponse };
      // The key comes as SubjectPublicKeyInfo, which for P-256 ends in the point: 0x04, x and y.
      const key = typeof response.getPublicKey === "function" ? response.getPublicKey() : null;
      const point = key ? new Uint8Array(key).slice(-65) : undefined;
      if (point?.length !== 65 || point[0] !== 0x04 || response.getPublicKeyAlgorithm() !== ES256) {
        throw new Error(UNREADABLE);
      }
      return { credentialId: new Uint8Array(rawId.slice(0)), point, rpId: host.hostname };
    },

    sign(passkey, challenge) {
      if (typeof credentials?.get !== "function") {
        return Promise.reject(new Error(UNSUPPORTED));
      }
      const cancelled = "Signing was cancelled or ran out of time.";
      let asked: Promise<Credential | null>;
      try {
        // Not after an await: Safari only shows the prompt for a click that has just happened.
        asked = credentials.get({
          publicKey: {
            challenge,
            rpId: passkey.rpId,
            allowCredentials: [{ type: "public-key", id: passkey.credentialId }],
            userVerification: "required",
          },
        });
      } catch (error) {
        return Promise.reject(inWords(error, cancelled));
      }
      return asked.then(
        (answered) => {
          if (!answered) {
            throw new Error(cancelled);
          }
          const { response } = answered as PublicKeyCredential & { response: AuthenticatorAssertionResponse };
          // Checked here as well as packed: see sshSignature.
          return sshSignature(passkey, challenge, {
            authenticatorData: new Uint8Array(response.authenticatorData.slice(0)),
            clientDataJSON: new Uint8Array(response.clientDataJSON.slice(0)),
            signature: new Uint8Array(response.signature.slice(0)),
          });
        },
        (error: unknown) => {
          throw inWords(error, cancelled);
        },
      );
    },
  };
}

/** What the browser refused with, for the person. It says the same for a prompt dismissed and one that timed out. */
function inWords(error: unknown, cancelled: string): Error {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "AbortError") {
    return new Error(cancelled);
  }
  if (name === "NotSupportedError") {
    return new Error(UNSUPPORTED);
  }
  const reason = error instanceof Error && error.message ? error.message : "the browser gave no reason.";
  return new Error(`The passkey couldn't be used: ${reason}`);
}
