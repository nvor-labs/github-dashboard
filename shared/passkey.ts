/**
 * A release-signing passkey as the relay's settings and the Mac runner's list of trusted keys hold it: one line in
 * the form of an OpenSSH `.pub` file. The key is OpenSSH's "security key" kind, which names the website the passkey
 * is for (its RP ID), and the line's comment carries the passkey's credential ID, which a browser needs to ask for
 * that passkey. OpenSSH ignores comments. Nothing in the line is secret.
 *
 * The page imports this too, so it uses `atob` and `btoa` and no `Buffer`.
 */

export type Bytes = Uint8Array<ArrayBuffer>;

/** `point` is the public key: 65 bytes, 0x04 and then x and y. */
export type Passkey = { credentialId: Bytes; point: Bytes; rpId: string };

const KEY_TYPE = "sk-ecdsa-sha2-nistp256@openssh.com";
const CURVE = "nistp256";
const COMMENT = "passkey:";
const POINT_LENGTH = 65;

/** A string as SSH writes it: its length in four bytes, then its bytes. */
export function sshString(value: string | Bytes): Bytes {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const out = new Uint8Array(4 + bytes.length);
  new DataView(out.buffer).setUint32(0, bytes.length);
  out.set(bytes, 4);
  return out;
}

export function joined(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The public key as OpenSSH writes it, inside a `.pub` line and inside a signature. */
export function publicKeyBlob(passkey: Passkey): Bytes {
  return joined(sshString(KEY_TYPE), sshString(CURVE), sshString(passkey.point), sshString(passkey.rpId));
}

/** The `.pub` line, without a newline. */
export function formatPasskey(passkey: Passkey): string {
  return `${KEY_TYPE} ${base64(publicKeyBlob(passkey))} ${COMMENT}${base64Url(passkey.credentialId)}`;
}

/** Reads a line `formatPasskey` wrote. Anything else, another kind of SSH key included, gives nothing. */
export function parsePasskey(line: string): Passkey | undefined {
  const [type, blob, comment, ...more] = line.trim().split(/\s+/);
  if (type !== KEY_TYPE || blob === undefined || comment === undefined || more.length > 0) {
    return undefined;
  }
  if (!comment.startsWith(COMMENT) || !/^[A-Za-z0-9_-]+$/.test(comment.slice(COMMENT.length))) {
    return undefined;
  }
  const credentialId = fromBase64(comment.slice(COMMENT.length).replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = fromBase64(blob);
  if (!credentialId || credentialId.length === 0 || !bytes) {
    return undefined;
  }

  let at = 0;
  function next(): Bytes | undefined {
    if (bytes === undefined || at + 4 > bytes.length) {
      return undefined;
    }
    const length = new DataView(bytes.buffer, bytes.byteOffset + at).getUint32(0);
    const start = at + 4;
    if (start + length > bytes.length) {
      return undefined;
    }
    at = start + length;
    return bytes.slice(start, at);
  }
  const text = (part: Bytes | undefined) => (part ? new TextDecoder().decode(part) : undefined);

  const innerType = text(next());
  const curve = text(next());
  const point = next();
  const rpId = text(next());
  if (innerType !== KEY_TYPE || curve !== CURVE || !point || !rpId || at !== bytes.length) {
    return undefined;
  }
  if (point.length !== POINT_LENGTH || point[0] !== 0x04) {
    return undefined;
  }
  return { credentialId, point, rpId };
}

export function base64(bytes: Bytes): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** Base64 as WebAuthn and URLs write it: `-` and `_`, and no padding. */
export function base64Url(bytes: Bytes): string {
  return base64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Standard base64, with or without its padding. Anything else gives nothing. */
function fromBase64(text: string): Bytes | undefined {
  if (!/^[A-Za-z0-9+/]*=*$/.test(text)) {
    return undefined;
  }
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return undefined;
  }
}
