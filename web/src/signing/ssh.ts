import {
  type Bytes,
  base64,
  base64Url,
  joined,
  type Passkey,
  publicKeyBlob,
  sshString,
} from "../../../shared/passkey.ts";

/**
 * Bytes only: an annotated Git tag's text, the challenge a passkey signs for it, and the passkey's answer packed as
 * the SSH signature Git stores in the tag. Git checks such a signature by calling OpenSSH, which has a signature type
 * for browser passkeys (`webauthn-sk-ecdsa-sha2-nistp256@openssh.com`, in its PROTOCOL.u2f). The tests have the real
 * `ssh-keygen` judge the result.
 */

/** `at` is in whole seconds since 1970. */
export type TagText = { name: string; commit: string; tagger: { name: string; email: string }; at: number };

/** A passkey's answer, as the browser gives it. `signature` is DER. */
export type Assertion = { authenticatorData: Bytes; clientDataJSON: Bytes; signature: Bytes };

const NAMESPACE = "git";
const HASH = "sha512";
const SIGNATURE_TYPE = "webauthn-sk-ecdsa-sha2-nistp256@openssh.com";
const MAGIC = new TextEncoder().encode("SSHSIG");
const NOT_READABLE = "This browser's passkey answer isn't in a form OpenSSH reads.";
/** In the authenticator data's flags: someone was there, and the device checked who (Face ID, Touch ID, a PIN). */
const PRESENT = 0x01;
const VERIFIED = 0x04;

/** The tag as git writes it, up to where the signature goes. Its message is its name. */
export function tagPayload(tag: TagText): string {
  return [
    `object ${tag.commit}`,
    "type commit",
    `tag ${tag.name}`,
    `tagger ${tag.tagger.name} <${tag.tagger.email}> ${tag.at} +0000`,
    "",
    tag.name,
    "",
  ].join("\n");
}

/** What `ssh-keygen -Y sign -n git` would sign for `payload`. It is the WebAuthn challenge as it is, not hashed again. */
export async function challengeFor(payload: string): Promise<Bytes> {
  const digest = await hashed("SHA-512", new TextEncoder().encode(payload));
  return joined(MAGIC, sshString(NAMESPACE), sshString(""), sshString(HASH), sshString(digest));
}

/**
 * The passkey's answer to `challenge` as an armoured SSH signature, with no newline after its last line. Refuses an
 * answer that wouldn't hold up, and one OpenSSH would accept but shouldn't: OpenSSH doesn't insist that the person
 * was verified, so this does.
 */
export async function sshSignature(passkey: Passkey, challenge: Bytes, assertion: Assertion): Promise<string> {
  const { authenticatorData, clientDataJSON } = assertion;

  // OpenSSH wants the JSON to start exactly like this, and takes the origin from the signature beside it.
  const client = new TextDecoder().decode(clientDataJSON);
  const found = /^\{"type":"webauthn\.get","challenge":"([^"\\]*)","origin":"([^"\\]*)"/.exec(client);
  const origin = found?.[2];
  if (!found || origin === undefined || authenticatorData.length < 37) {
    throw new Error(NOT_READABLE);
  }
  if (found[1] !== base64Url(challenge)) {
    throw new Error("The passkey signed something else.");
  }

  // Bytes 0–31 are SHA-256 of the RP ID, 32 the flags, 33–36 the counter, and the rest is extensions.
  const site = await hashed("SHA-256", new TextEncoder().encode(passkey.rpId));
  if (!same(authenticatorData.slice(0, 32), site)) {
    throw new Error("The passkey answered for another site.");
  }
  const flags = authenticatorData[32] ?? 0;
  if ((flags & PRESENT) === 0 || (flags & VERIFIED) === 0) {
    throw new Error("The passkey didn't check that it was you.");
  }

  const numbers = fromDer(assertion.signature);
  if (!numbers) {
    throw new Error(NOT_READABLE);
  }
  const key = await crypto.subtle.importKey("raw", passkey.point, { name: "ECDSA", namedCurve: "P-256" }, false, [
    "verify",
  ]);
  const signed = joined(authenticatorData, await hashed("SHA-256", clientDataJSON));
  // WebCrypto wants r and s as 32 bytes each, not DER.
  const raw = joined(padded(numbers.r), padded(numbers.s));
  if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, raw, signed))) {
    throw new Error("That isn't the passkey the relay knows.");
  }

  const blob = joined(
    sshString(SIGNATURE_TYPE),
    sshString(joined(mpint(numbers.r), mpint(numbers.s))),
    authenticatorData.slice(32, 37),
    sshString(origin),
    sshString(clientDataJSON),
    sshString(authenticatorData.slice(37)),
  );
  const whole = joined(
    MAGIC,
    new Uint8Array([0, 0, 0, 1]),
    sshString(publicKeyBlob(passkey)),
    sshString(NAMESPACE),
    sshString(""),
    sshString(HASH),
    sshString(blob),
  );
  const lines = base64(whole).match(/.{1,70}/g) ?? [];
  return ["-----BEGIN SSH SIGNATURE-----", ...lines, "-----END SSH SIGNATURE-----"].join("\n");
}

/** The hash git gives a tag with this text, to compare with the one GitHub answers. */
export async function tagObjectId(text: string): Promise<string> {
  const body = new TextEncoder().encode(text);
  const digest = await hashed("SHA-1", joined(new TextEncoder().encode(`tag ${body.length}\0`), body));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashed(algorithm: "SHA-1" | "SHA-256" | "SHA-512", bytes: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, bytes));
}

function same(one: Bytes, other: Bytes): boolean {
  return one.length === other.length && one.every((byte, index) => byte === other[index]);
}

/** The two numbers of an ECDSA signature out of DER, each without leading zeros. */
function fromDer(der: Bytes): { r: Bytes; s: Bytes } | undefined {
  // A sequence of two integers, all with one-byte lengths: a P-256 signature is at most 72 bytes.
  if (der[0] !== 0x30 || der[1] !== der.length - 2) {
    return undefined;
  }
  let at = 2;
  function integer(): Bytes | undefined {
    const length = der[at + 1];
    if (der[at] !== 0x02 || length === undefined || length === 0 || length > 33 || at + 2 + length > der.length) {
      return undefined;
    }
    const bytes = stripped(der.slice(at + 2, at + 2 + length));
    at += 2 + length;
    return bytes.length <= 32 ? bytes : undefined;
  }
  const r = integer();
  const s = integer();
  return r && s && at === der.length ? { r, s } : undefined;
}

function stripped(bytes: Bytes): Bytes {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) {
    start++;
  }
  return bytes.slice(start);
}

function padded(number: Bytes): Bytes {
  const out = new Uint8Array(32);
  out.set(number, 32 - number.length);
  return out;
}

/** A positive number as SSH writes it: no leading zeros, but one where the first bit is set. */
function mpint(number: Bytes): Bytes {
  const short = stripped(number);
  return sshString((short[0] ?? 0) & 0x80 ? joined(new Uint8Array([0]), short) : short);
}
