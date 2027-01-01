import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { formatPasskey, type Passkey } from "../../../shared/passkey.ts";
import { challengeFor, sshSignature, type TagText, tagObjectId, tagPayload } from "./ssh.ts";
import { pretendPasskey } from "./testing.ts";

const folder = mkdtempSync(join(tmpdir(), "ssh-signature-"));
const COMMIT = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
const tag: TagText = {
  name: "v1.3.0-beta",
  commit: COMMIT,
  tagger: { name: "octocat", email: "1+octocat@users.noreply.github.com" },
  at: 1798837200,
};

/** Whether the real ssh-keygen takes `signature` as `passkey`'s, over `payload`, the way git asks it to. */
function opensshVerifies(passkey: Passkey, payload: string, signature: string): boolean {
  const signers = join(folder, "allowed_signers");
  const file = join(folder, "payload.sig");
  writeFileSync(signers, `me namespaces="git" ${formatPasskey(passkey)}\n`);
  writeFileSync(file, signature);
  const verify = ["-Y", "verify", "-f", signers, "-I", "me", "-n", "git", "-s", file];
  return spawnSync("ssh-keygen", verify, { input: payload }).status === 0;
}

test("OpenSSH accepts what the page makes of a passkey's answer", async () => {
  // Many, as a number with a leading zero or a set first bit is written differently, and only some have one.
  const { passkey, assert } = pretendPasskey("github.vorkinn.org");
  for (let index = 0; index < 50; index++) {
    const payload = tagPayload({ ...tag, name: `v1.${index}.0-beta` });
    const challenge = await challengeFor(payload);
    const signature = await sshSignature(passkey, challenge, assert(challenge));
    expect(opensshVerifies(passkey, payload, signature)).toBe(true);
  }
});

test("OpenSSH refuses the signature over another text, and from a passkey it wasn't told of", async () => {
  const { passkey, assert } = pretendPasskey();
  const payload = tagPayload(tag);
  const challenge = await challengeFor(payload);
  const signature = await sshSignature(passkey, challenge, assert(challenge));
  expect(opensshVerifies(passkey, payload, signature)).toBe(true);
  expect(opensshVerifies(passkey, tagPayload({ ...tag, commit: "0".repeat(40) }), signature)).toBe(false);
  expect(opensshVerifies(pretendPasskey().passkey, payload, signature)).toBe(false);
});

test("the signature is armoured in lines of 70, with no newline after its last", async () => {
  const { passkey, assert } = pretendPasskey();
  const challenge = await challengeFor(tagPayload(tag));
  const lines = (await sshSignature(passkey, challenge, assert(challenge))).split("\n");
  expect(lines[0]).toBe("-----BEGIN SSH SIGNATURE-----");
  expect(lines.at(-1)).toBe("-----END SSH SIGNATURE-----");
  const body = lines.slice(1, -1);
  expect(body.slice(0, -1).every((line) => line.length === 70)).toBe(true);
  expect(body.at(-1)?.length).toBeLessThanOrEqual(70);
});

test("the tag's text is what git writes", () => {
  expect(tagPayload(tag)).toBe(
    [
      `object ${COMMIT}`,
      "type commit",
      "tag v1.3.0-beta",
      "tagger octocat <1+octocat@users.noreply.github.com> 1798837200 +0000",
      "",
      "v1.3.0-beta",
      "",
    ].join("\n"),
  );
});

test("the tag's hash is git's", async () => {
  const { passkey, assert } = pretendPasskey();
  const payload = tagPayload(tag);
  const challenge = await challengeFor(payload);
  const signed = payload + (await sshSignature(passkey, challenge, assert(challenge)));
  for (const text of [payload, signed, `${payload}På norsk\n`]) {
    const hash = execFileSync("git", ["hash-object", "-t", "tag", "--stdin"], { input: text, encoding: "utf8" });
    expect(await tagObjectId(text)).toBe(hash.trim());
  }
});

test("an answer that doesn't hold up is refused", async () => {
  const { passkey, assert } = pretendPasskey();
  const challenge = await challengeFor(tagPayload(tag));
  const other = await challengeFor(tagPayload({ ...tag, name: "v9.0.0-beta" }));
  await expect(sshSignature(passkey, challenge, assert(challenge, { flags: 0x19 }))).rejects.toThrow(
    "The passkey didn't check that it was you.",
  );
  // Verified, but nobody was there.
  await expect(sshSignature(passkey, challenge, assert(challenge, { flags: 0x1c }))).rejects.toThrow(
    "The passkey didn't check that it was you.",
  );
  await expect(sshSignature(passkey, challenge, assert(challenge, { rpId: "example.com" }))).rejects.toThrow(
    "The passkey answered for another site.",
  );
  await expect(sshSignature(passkey, challenge, assert(challenge, { challenge: other }))).rejects.toThrow(
    "The passkey signed something else.",
  );
  await expect(sshSignature(passkey, challenge, pretendPasskey().assert(challenge))).rejects.toThrow(
    "That isn't the passkey the relay knows.",
  );
});

test("an answer in another form than OpenSSH reads is refused", async () => {
  const { passkey, assert } = pretendPasskey();
  const challenge = await challengeFor(tagPayload(tag));
  const answer = assert(challenge);
  const reordered = new TextEncoder().encode(
    new TextDecoder().decode(answer.clientDataJSON).replace('{"type":"webauthn.get",', '{"crossOrigin":false,'),
  );
  const refused = [
    { ...answer, clientDataJSON: reordered },
    { ...answer, clientDataJSON: new TextEncoder().encode("{}") },
    { ...answer, authenticatorData: answer.authenticatorData.slice(0, 36) },
    { ...answer, signature: answer.signature.slice(0, 20) },
  ];
  for (const one of refused) {
    await expect(sshSignature(passkey, challenge, one)).rejects.toThrow(
      "This browser's passkey answer isn't in a form OpenSSH reads.",
    );
  }
});
