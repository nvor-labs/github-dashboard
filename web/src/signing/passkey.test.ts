import { generateKeyPairSync, randomBytes } from "node:crypto";
import { expect, test, vi } from "vitest";
import type { Bytes } from "../../../shared/passkey.ts";
import { browserPasskeys } from "./passkey.ts";
import { challengeFor } from "./ssh.ts";
import { pretendPasskey } from "./testing.ts";

const host = { hostname: "github.vorkinn.org" };

/** As the browser hands bytes out: a buffer of its own. */
function buffer(bytes: Bytes | Buffer): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

/** A pretend `navigator.credentials`: it makes a key as an authenticator would, and answers with `pretend`. */
function pretendCredentials(pretend = pretendPasskey(host.hostname)) {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawId = randomBytes(20);
  const create = vi.fn(async (_options?: CredentialCreationOptions) => ({
    rawId: buffer(rawId),
    response: { getPublicKey: (): ArrayBuffer | null => buffer(spki), getPublicKeyAlgorithm: (): number => -7 },
  }));
  const get = vi.fn(async (options?: CredentialRequestOptions) => {
    const answer = pretend.assert(new Uint8Array(options?.publicKey?.challenge as ArrayBuffer));
    return {
      rawId: buffer(pretend.passkey.credentialId),
      response: {
        authenticatorData: buffer(answer.authenticatorData),
        clientDataJSON: buffer(answer.clientDataJSON),
        signature: buffer(answer.signature),
      },
    };
  });
  const credentials = { create, get } as unknown as CredentialsContainer;
  return { credentials, create, get, point: new Uint8Array(spki.subarray(-65)), rawId: new Uint8Array(rawId), pretend };
}

test("creates a passkey for this site alone", async () => {
  const { credentials, create, point, rawId } = pretendCredentials();
  const passkey = await browserPasskeys(credentials, host).create();
  expect(passkey).toEqual({ credentialId: rawId, point, rpId: "github.vorkinn.org" });

  expect(create).toHaveBeenCalledOnce();
  const asked = create.mock.calls[0]?.[0]?.publicKey;
  expect(asked?.rp).toEqual({ id: "github.vorkinn.org", name: "GitHub dashboard" });
  expect(asked?.pubKeyCredParams).toEqual([{ type: "public-key", alg: -7 }]);
  expect(asked?.authenticatorSelection).toEqual({ residentKey: "required", userVerification: "required" });
  expect(asked?.user.name).toBe("Release signing");
  expect(asked?.user.displayName).toBe("Release signing");
  // A user of its own each time, so a new passkey never replaces the one that is trusted.
  expect(asked?.user.id).toHaveLength(16);
  expect(asked?.challenge).toHaveLength(32);
});

test("refuses a new passkey whose key isn't one OpenSSH could check", async () => {
  const none = pretendCredentials();
  none.create.mockResolvedValueOnce({
    rawId: buffer(none.rawId),
    response: { getPublicKey: () => null, getPublicKeyAlgorithm: () => -7 },
  });
  const unreadable = "This browser didn't give the new passkey's public key in a form that can be used.";
  await expect(browserPasskeys(none.credentials, host).create()).rejects.toThrow(unreadable);

  // Not an uncompressed point: the last 65 bytes don't start with 0x04.
  const other = pretendCredentials();
  other.create.mockResolvedValueOnce({
    rawId: buffer(other.rawId),
    response: { getPublicKey: () => buffer(randomBytes(91).fill(7)), getPublicKeyAlgorithm: () => -7 },
  });
  await expect(browserPasskeys(other.credentials, host).create()).rejects.toThrow(unreadable);

  const rsa = pretendCredentials();
  rsa.create.mockResolvedValueOnce({
    rawId: buffer(rsa.rawId),
    response: {
      getPublicKey: () => buffer(Buffer.concat([randomBytes(26), rsa.point])),
      getPublicKeyAlgorithm: () => -257,
    },
  });
  await expect(browserPasskeys(rsa.credentials, host).create()).rejects.toThrow(unreadable);
});

test("signs with the one passkey asked for", async () => {
  const { credentials, get, pretend } = pretendCredentials();
  const challenge = await challengeFor("dashboard passkey test\n");
  const signature = await browserPasskeys(credentials, host).sign(pretend.passkey, challenge);
  expect(signature).toMatch(/^-----BEGIN SSH SIGNATURE-----\n[A-Za-z0-9+/=\n]+\n-----END SSH SIGNATURE-----$/);

  expect(get).toHaveBeenCalledOnce();
  expect(get.mock.calls[0]?.[0]?.publicKey).toEqual({
    challenge,
    rpId: pretend.passkey.rpId,
    allowCredentials: [{ type: "public-key", id: pretend.passkey.credentialId }],
    userVerification: "required",
  });
});

test("asks the browser at once", async () => {
  const { credentials, get, pretend } = pretendCredentials();
  const challenge = await challengeFor("dashboard passkey test\n");
  const signing = browserPasskeys(credentials, host).sign(pretend.passkey, challenge);
  // Before anything is waited for, so that a click just before still counts.
  expect(get).toHaveBeenCalledOnce();
  await signing;
});

test("an answer that doesn't hold up is refused in its own words", async () => {
  const { credentials } = pretendCredentials();
  const { passkey } = pretendPasskey(host.hostname);
  const challenge = await challengeFor("dashboard passkey test\n");
  await expect(browserPasskeys(credentials, host).sign(passkey, challenge)).rejects.toThrow(
    "That isn't the passkey the relay knows.",
  );
});

test("a cancelled prompt says so", async () => {
  const { credentials, get, create, pretend } = pretendCredentials();
  const challenge = await challengeFor("dashboard passkey test\n");
  get.mockRejectedValueOnce(new DOMException("The operation either timed out or was not allowed.", "NotAllowedError"));
  await expect(browserPasskeys(credentials, host).sign(pretend.passkey, challenge)).rejects.toThrow(
    "Signing was cancelled or ran out of time.",
  );
  // A browser may also refuse on the spot, before it gives a promise.
  get.mockImplementationOnce(() => {
    throw new DOMException("Not now.", "NotAllowedError");
  });
  await expect(browserPasskeys(credentials, host).sign(pretend.passkey, challenge)).rejects.toThrow(
    "Signing was cancelled or ran out of time.",
  );
  get.mockResolvedValueOnce(null as never);
  await expect(browserPasskeys(credentials, host).sign(pretend.passkey, challenge)).rejects.toThrow(
    "Signing was cancelled or ran out of time.",
  );
  create.mockRejectedValueOnce(
    new DOMException("The operation either timed out or was not allowed.", "NotAllowedError"),
  );
  await expect(browserPasskeys(credentials, host).create()).rejects.toThrow(
    "Creating the passkey was cancelled or ran out of time.",
  );
});

test("another failure is passed on in the browser's words", async () => {
  const { credentials, get, pretend } = pretendCredentials();
  const challenge = await challengeFor("dashboard passkey test\n");
  get.mockRejectedValueOnce(new DOMException("The RP ID is not a registrable domain suffix.", "SecurityError"));
  await expect(browserPasskeys(credentials, host).sign(pretend.passkey, challenge)).rejects.toThrow(
    "The passkey couldn't be used: The RP ID is not a registrable domain suffix.",
  );
});

test("a browser without passkeys says so", async () => {
  const { passkey } = pretendPasskey(host.hostname);
  const challenge = await challengeFor("dashboard passkey test\n");
  const none = browserPasskeys(undefined, host);
  await expect(none.create()).rejects.toThrow("This browser can't use passkeys.");
  await expect(none.sign(passkey, challenge)).rejects.toThrow("This browser can't use passkeys.");
  const old = browserPasskeys({} as CredentialsContainer, host);
  await expect(old.create()).rejects.toThrow("This browser can't use passkeys.");
  await expect(old.sign(passkey, challenge)).rejects.toThrow("This browser can't use passkeys.");
});
