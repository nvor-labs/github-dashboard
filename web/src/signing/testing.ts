import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { type Bytes, base64Url, joined, type Passkey } from "../../../shared/passkey.ts";
import type { Assertion } from "./ssh.ts";

/** Present, verified, and a passkey that is synced: what an iCloud passkey answers with. */
const VERIFIED = 0x1d;

function bytes(buffer: Buffer): Bytes {
  return new Uint8Array(buffer);
}

function sha256(value: string | Bytes): Bytes {
  return bytes(createHash("sha256").update(value).digest());
}

/**
 * A pretend passkey for tests: a key made here, which answers a challenge as a browser does for the site `rpId`.
 * `change` makes an answer that doesn't hold up: other flags (0x19 is "not verified"), an answer for another site, or
 * one to another challenge than the one asked.
 */
export function pretendPasskey(rpId = "github.vorkinn.org"): {
  passkey: Passkey;
  assert(challenge: Bytes, change?: { flags?: number; rpId?: string; challenge?: Bytes }): Assertion;
} {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const passkey: Passkey = {
    credentialId: bytes(randomBytes(20)),
    point: bytes(publicKey.export({ format: "der", type: "spki" }).subarray(-65)),
    rpId,
  };
  return {
    passkey,
    assert(challenge, change = {}) {
      const site = change.rpId ?? rpId;
      const clientDataJSON = new TextEncoder().encode(
        `{"type":"webauthn.get","challenge":"${base64Url(change.challenge ?? challenge)}","origin":"https://${site}","crossOrigin":false}`,
      );
      // The flags, then a counter that a synced passkey leaves at zero.
      const authenticatorData = joined(sha256(site), new Uint8Array([change.flags ?? VERIFIED, 0, 0, 0, 0]));
      // DER, which is what browsers return.
      const signature = bytes(sign("sha256", joined(authenticatorData, sha256(clientDataJSON)), privateKey));
      return { authenticatorData, clientDataJSON, signature };
    },
  };
}
