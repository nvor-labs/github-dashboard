import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type Bytes, formatPasskey, joined, type Passkey, parsePasskey, publicKeyBlob, sshString } from "./passkey.ts";

const folder = mkdtempSync(join(tmpdir(), "passkey-"));

function bytes(buffer: Buffer): Bytes {
  return new Uint8Array(buffer);
}

function somePasskey(): Passkey {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    credentialId: bytes(randomBytes(20)),
    point: bytes(publicKey.export({ format: "der", type: "spki" }).subarray(-65)),
    rpId: "github.vorkinn.org",
  };
}

function base64(value: Bytes): string {
  return Buffer.from(value).toString("base64");
}

test("a passkey survives being written as a .pub line and read back", () => {
  const passkey = somePasskey();
  const line = formatPasskey(passkey);
  expect(line).toMatch(/^sk-ecdsa-sha2-nistp256@openssh\.com [A-Za-z0-9+/]+=* passkey:[A-Za-z0-9_-]+$/);
  expect(parsePasskey(line)).toEqual(passkey);
  // As it comes out of a file or a setting: with a newline, or spaces around it.
  expect(parsePasskey(`  ${line}\n`)).toEqual(passkey);
});

test("the line is one OpenSSH reads", () => {
  const file = join(folder, "passkey.pub");
  writeFileSync(file, `${formatPasskey(somePasskey())}\n`);
  expect(execFileSync("ssh-keygen", ["-l", "-f", file], { encoding: "utf8" })).toContain("ECDSA-SK");
});

test("a line that isn't a passkey is refused", () => {
  const passkey = somePasskey();
  const line = formatPasskey(passkey);
  const [type, blob, comment] = line.split(" ") as [string, string, string];
  const short = { ...passkey, point: passkey.point.slice(0, 64) };
  const leftOver = joined(publicKeyBlob(passkey), new Uint8Array([0]));
  const refused = {
    "an empty string": "",
    "an ssh-ed25519 key":
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHRoaXMgaXMgbm90IGEgcmVhbCBrZXksIG9ubHkgYnl0ZXM passkey:dGVzdA",
    "no passkey: comment": `${type} ${blob}`,
    "another comment": `${type} ${blob} laptop`,
    "an empty credential ID": `${type} ${blob} passkey:`,
    "bad base64": `${type} ${blob.slice(0, 40)}!${blob.slice(41)} ${comment}`,
    "a bad credential ID": `${type} ${blob} passkey:a+b/`,
    "a point that isn't 65 bytes": `${type} ${base64(publicKeyBlob(short))} ${comment}`,
    "bytes left over after the RP ID": `${type} ${base64(leftOver)} ${comment}`,
    "a blob cut short": `${type} ${base64(publicKeyBlob(passkey).slice(0, 60))} ${comment}`,
  };
  for (const [what, given] of Object.entries(refused)) {
    expect(parsePasskey(given), what).toBeUndefined();
  }
});

test("SSH's strings carry their length in four bytes", () => {
  expect([...sshString("git")]).toEqual([0, 0, 0, 3, 0x67, 0x69, 0x74]);
  expect([...sshString(new Uint8Array(0))]).toEqual([0, 0, 0, 0]);
  expect(sshString(new Uint8Array(300)).slice(0, 4)).toEqual(new Uint8Array([0, 0, 1, 44]));
  expect([...joined(new Uint8Array([1]), new Uint8Array(0), new Uint8Array([2, 3]))]).toEqual([1, 2, 3]);
});
