# Passkey Release Signing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sign releases with an iCloud passkey from the GitHub dashboard, on a phone or a computer, so that the Mac mini's GitLab runner accepts them without an SSH key on the Mac.

**Architecture:** OpenSSH has a signature type for browser passkeys (`webauthn-sk-ecdsa-sha2-nistp256@openssh.com`), and Git checks SSH signatures by calling OpenSSH. The dashboard builds an annotated Git tag, asks the passkey to sign it, packs the answer as an SSH signature and creates the tag through GitHub's API. The runner's `check-signature.sh` stays as it is: the passkey's public key only has to be in its `allowed_signers`.

**Tech Stack:** TypeScript, Preact, WebAuthn and WebCrypto in the page; Hono on Node 24 in the relay; Bash and OpenSSH on the runner; Vitest in both repositories.

**Spec:** There is no separate spec. "What we know" and "Decisions" below take its place.

**Repositories:** `nvor-labs/github-dashboard` ("dashboard") and `nvor-labs/the-max-mix` ("max-mix"). Each task names its own.

---

## What we know

Tested on 2027-01-01 with the real `scripts/mac-runner/check-signature.sh`, OpenSSH 9.6, Git 2.43 and throwaway repositories. The signatures came from Chromium's simulated synced passkey and from keys made in Node.

| Case | Result |
| --- | --- |
| Tag signed with a trusted passkey | let in |
| Unsigned commit; tag signed with an unknown passkey | refused |
| A trusted signature moved to another commit | refused |
| Signature made for another website (RP ID) | refused |
| Two keys in `allowed_signers`, each with a comment | both let in |
| No newline after `-----END SSH SIGNATURE-----` | let in |
| 300 signatures in a row (catches number-padding mistakes) | all valid |
| **Signature without Face ID or Touch ID (user not verified)** | **let in** |

The last row matters. OpenSSH does not insist that the person was verified, so the page has to ask for it and check it (Task 2).

Reading the workflows also showed:

- `release.yml` and `promote.yml` look a beta up with `commits/<tag>`, which also works for a signed (annotated) tag.
- `promote.yml` compares the *stable* tag's own hash with a commit, so stable tags must stay unsigned. The dashboard doesn't create them in a beta project; `promote.yml` does.
- "Create beta" publishes a release and lets GitHub make the tag. That tag is unsigned, so the GitLab runner refuses it today.

**Not known yet**, and checked before signing is turned on (see "Turning it on"):

1. Whether Safari with a real iCloud passkey gives the same format.
2. Whether GitHub's API stores the tag's text byte for byte.
3. Whether the runner's own OpenSSH version behaves like 9.6.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| What is signed? | An annotated tag, never a commit | The runner accepts it already, and `main`'s merge commits are GitHub's |
| Which projects? | Only those in the relay's `SIGNED_RELEASES` | Other projects keep their one-tap Release |
| Where is the public key kept? | In the relay's `SIGNING_PASSKEY`, as an OpenSSH `.pub` line | Every device needs it, it is not secret, and the runner takes the same line |
| Where is the credential ID kept? | In that line's comment: `passkey:<base64url>` | One line to copy, and OpenSSH ignores comments |
| Which website is the passkey for? | `github.vorkinn.org`, not `vorkinn.org` | Other `vorkinn.org` sites then can't ask for signatures |
| When does Face ID show? | Right after a Confirm click, with no request in between | Safari wants a recent click; the question also says what is being signed |
| What if the relay can't say whether a project signs? | Refuse to release | It must never quietly make an unsigned release |
| How do we know GitHub kept the bytes? | Work out the tag's hash in the page and compare it with GitHub's | A mismatch stops before the tag is visible |
| Does the SSH key go? | No, it stays trusted as a backup | A way in if the dashboard or the passkey is lost |

### What this protects, and what it doesn't

- **Protects:** someone with write access to the repository, or a stolen GitHub token, can't get code onto the GitLab runner.
- **Doesn't protect against a hacked dashboard.** Face ID shows the website, not the commit. A malicious page could show one commit and have another signed. The strict content security policy and Tinyauth in front of the site are the defence, so neither may be loosened for this work.
- **Doesn't change GitHub's own workflows.** `release.yml` still publishes any `v*-beta` tag on `main`, signed or not. Checking signatures there would be separate work.
- **Doesn't cover the `mac-builds` GitHub runner**, which checks who started the run, not a signature.

## Global Constraints

- No new dependencies in either repository.
- Dashboard: Node 24, erasable TypeScript only in `relay/` and `shared/`, Biome formatting, happy-dom for component tests.
- Max-mix: read the test map in `e2e/README.md` before changing tests. Everything here is a unit test, so no e2e or visual tests are needed.
- The content security policy in `relay/src/app.ts` stays exactly as it is.
- The passkey: ES256 (`alg: -7`), `residentKey: "required"`, `userVerification: "required"`, `rp.id` = `location.hostname`.
- The SSH signature: namespace `git`, hash `sha512`, key type `sk-ecdsa-sha2-nistp256@openssh.com`.
- The tagger is the signed-in user's login with `<id>+<login>@users.noreply.github.com`. Never a real email address.
- Without `SIGNED_RELEASES`, releasing sends exactly the requests it sends today.
- Don't run the full test suites before opening a pull request; CI does.
- Never commit to `main`. Never use the retired names `auth-broker` and `nikolaivorkinn.com`.

## Review Focus

1. **Face ID is cancelled or times out:** nothing is written to GitHub, and the page says so (Task 5).
2. **`main` moves between the question and the signature:** the commit named in the question is released, not the new head (Task 5).
3. **The relay can't be reached:** the release is refused, not made unsigned (Task 5).
4. **The tag is pushed but publishing the release fails:** the message says the tag exists, since trying again would only say "already exists" (Task 5).
5. **"Release after merge" finishes while nobody is there:** it waits with a Sign button, as Face ID can't run unattended (Task 6).

## Pull requests and order

| PR | Repository and branch | Tasks | Depends on |
| --- | --- | --- | --- |
| A | max-mix, `feature/trust-passkeys` | 1 | nothing |
| B | dashboard, `feature/passkey-setup` | 2, 3, 4 | nothing |
| C | dashboard, `feature/signed-releases` | 5, 6 | B, stacked with `gh stack` |
| D (optional) | dashboard, `feature/approve-commits` | 7 | C, stacked with `gh stack` |

A and B share no files, so separate agents can do them at the same time. All of them are safe to merge before anything is configured: signing stays off until `SIGNED_RELEASES` is set, so none needs to be a draft.

## Files

**Dashboard**

| File | Responsibility |
| --- | --- |
| `shared/passkey.ts` (new) | The `.pub` line: reading it, writing it, and SSH's length-prefixed strings |
| `web/src/signing/ssh.ts` (new) | Bytes only: the tag's text, the challenge, the SSH signature, the tag's hash |
| `web/src/signing/passkey.ts` (new) | The browser's WebAuthn calls, and their errors in words |
| `web/src/signing/settings.ts` (new) | Reads `/api/signing` from the relay |
| `web/src/signing/testing.ts` (new) | A pretend passkey for tests |
| `web/src/github/signed_tag.ts` (new) | Prepares a tag from GitHub's data, and creates it there |
| `web/src/components/PasskeySetup.tsx` (new) | The Settings section: create a passkey, try it |
| `relay/src/config.ts`, `app.ts`, `main.ts` | The two settings and `GET /api/signing` |
| `web/src/github/run_actions.ts`, `model.ts` | Releasing with a signed tag |
| `RunAction.tsx`, `ProjectList.tsx`, `PendingRelease.tsx` | The question before signing |

**Max-mix**

| File | Responsibility |
| --- | --- |
| `scripts/check-signature.test.ts` | Pins that passkey signatures are accepted |
| `scripts/mac-runner/machine.sh`, `setup.sh` | A `trust` command that replaces the trusted keys |
| `scripts/mac-runner-trust.test.ts` (new) | Tests for `trust` |
| `scripts/mac-runner/README.md` | How to trust a passkey |

`check-signature.sh` is **not** changed.

---

## PR A: the runner trusts a passkey

### Task 1: Pin passkey support, and add `setup.sh trust`

**Repository:** max-mix

**Files:**
- Modify: `scripts/check-signature.test.ts`, `scripts/mac-runner/machine.sh`, `scripts/mac-runner/setup.sh`, `scripts/mac-runner/README.md`
- Create: `scripts/mac-runner-trust.test.ts`

**Interfaces:**
- Produces: `scripts/mac-runner/setup.sh trust gitlab KEY.pub [KEY.pub...]`, which replaces the whole list of trusted keys. Today that takes recreating the machine.

- [ ] **Step 1: Add a pretend passkey to `scripts/check-signature.test.ts`**

These bytes are checked against OpenSSH, so copy them as they are:

```ts
const RP_ID = 'github.vorkinn.org';
const uint32 = (n: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(n);
  return bytes;
};
const sshString = (value: string | Buffer) => {
  const bytes = Buffer.from(value);
  return Buffer.concat([uint32(bytes.length), bytes]);
};
/** A positive number as SSH writes it: no leading zeros, but one where the first bit is set. */
const mpint = (bytes: Buffer) => {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const short = bytes.subarray(start);
  return sshString((short[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), short]) : short);
};

function makePasskey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const point = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);
  const blob = Buffer.concat([
    sshString('sk-ecdsa-sha2-nistp256@openssh.com'),
    sshString('nistp256'),
    sshString(point),
    sshString(RP_ID)
  ]);
  return { privateKey, blob, line: `sk-ecdsa-sha2-nistp256@openssh.com ${blob.toString('base64')} passkey:dGVzdA\n` };
}

/** Signs as a browser does for the site `rpId`, in the form OpenSSH checks (its PROTOCOL.u2f). */
function signWithPasskey(key: ReturnType<typeof makePasskey>, payload: string, rpId = RP_ID): string {
  const head = Buffer.concat([sshString('git'), sshString(''), sshString('sha512')]);
  const digest = createHash('sha512').update(payload).digest();
  const challenge = Buffer.concat([Buffer.from('SSHSIG'), head, sshString(digest)]);
  const origin = `https://${rpId}`;
  const client = Buffer.from(
    `{"type":"webauthn.get","challenge":"${challenge.toString('base64url')}","origin":"${origin}","crossOrigin":false}`
  );
  // 0x1d: present, verified, and a passkey that is synced.
  const flagsAndCounter = Buffer.concat([Buffer.from([0x1d]), uint32(0)]);
  const signed = Buffer.concat([
    createHash('sha256').update(rpId).digest(),
    flagsAndCounter,
    createHash('sha256').update(client).digest()
  ]);
  const raw = sign('sha256', signed, { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  const signature = Buffer.concat([
    sshString('webauthn-sk-ecdsa-sha2-nistp256@openssh.com'),
    sshString(Buffer.concat([mpint(raw.subarray(0, 32)), mpint(raw.subarray(32))])),
    flagsAndCounter,
    sshString(origin),
    sshString(client),
    sshString('')
  ]);
  const whole = Buffer.concat([Buffer.from('SSHSIG'), uint32(1), sshString(key.blob), head, sshString(signature)]);
  const lines = whole.toString('base64').match(/.{1,70}/g) ?? [];
  return ['-----BEGIN SSH SIGNATURE-----', ...lines, '-----END SSH SIGNATURE-----'].join('\n');
}
```

Add `passkeyTag(key, name, hash, rpId?)`. It builds `object <hash>\ntype commit\ntag <name>\ntagger x <x@example.com> 1798837200 +0000\n\n<name>\n`, appends the signature, stores it with `git hash-object -t tag -w --stdin` and points `refs/tags/<name>` at it. `run()` needs an optional `input` for that. Append the trusted passkey's line to `signers` in `beforeAll`, after the existing key.

- [ ] **Step 2: Add the tests**

```ts
it("lets in a commit with a trusted passkey's tag on it", () => {
  const hash = commit();
  passkeyTag(passkey, 'v1.0.0-beta', hash);
  expect(check(hash)).toEqual({ isLetIn: true, stdout: `${hash} is approved by the signed tag v1.0.0-beta` });
});

it('refuses a passkey it does not know, and a trusted one used for another site', () => {
  const unknown = commit();
  passkeyTag(makePasskey(), 'v1.1.0-beta', unknown);
  expect(check(unknown).isLetIn).toBe(false);
  const elsewhere = commit();
  passkeyTag(passkey, 'v1.2.0-beta', elsewhere, 'example.com');
  expect(check(elsewhere).isLetIn).toBe(false);
});
```

Add a third test, `refuses a passkey signature moved to another commit`: sign the text for one commit, then store that signature on a tag whose `object` is another.

- [ ] **Step 3: Run them**

Run: `npx vitest run scripts/check-signature.test.ts`
Expected: PASS with no change to `check-signature.sh`. If not, stop: the design rests on this.

- [ ] **Step 4: Write failing tests for `trust` in `scripts/mac-runner-trust.test.ts`**

Copy `machine.sh` into a temporary folder, as `gitlab-job.test.ts` does with its script, and run `bash <folder>/machine.sh trust gitlab` with the keys on stdin.

| Test | Expectation |
| --- | --- |
| `replaces the trusted keys with the ones given` | exit 0; `allowed_keys.pub` holds both lines; `allowed_signers` holds both, each starting `me namespaces="git" ` |
| `changes nothing when a line is not a key` | non-zero exit; both files as they were |
| `changes nothing when given no keys` | non-zero exit; both files as they were |

Run: `npx vitest run scripts/mac-runner-trust.test.ts`
Expected: FAIL, as `trust` is an unknown command.

- [ ] **Step 5: Implement `trust`**

- `machine.sh trust KIND`: read the keys from stdin, skipping empty lines, and check **each line by itself** with `ssh-keygen -l -f /dev/stdin`. Given a whole file, `ssh-keygen` ignores bad lines and still succeeds. Write both files under temporary names in `$here`, then `mv` them into place. Print the fingerprints.
- `setup.sh trust gitlab KEY.pub [KEY.pub...]`: refuse another kind or a file that doesn't end in `.pub`, then run `awk 1 "$@" | in_machine /opt/mac-runner/machine.sh trust gitlab`, then `check`. (`awk 1` adds a missing last newline, so two keys can't end up on one line.)
- `create` uses the same path in place of its two `in_machine sh -c` lines.
- No restart is needed: every job reads `allowed_signers` afresh.
- Add `trust` to the usage text of both scripts.

- [ ] **Step 6: Run both test files and the shell lint**

Run: `npx vitest run scripts/check-signature.test.ts scripts/mac-runner-trust.test.ts && shellcheck scripts/mac-runner/*.sh`
Expected: PASS, no warnings. Also run `npm run lint:spelling`, and add a `cspell:ignore` comment for any new word it reports.

- [ ] **Step 7: Update `scripts/mac-runner/README.md`**

- Under "Approving a commit": a release made with the dashboard's passkey is approved by its own tag.
- Replace "To trust another key … `limactl delete`" with `setup.sh update gitlab` once (it copies the new script over), then `setup.sh trust gitlab ~/.ssh/<key>.pub passkey.pub`. Say that it replaces the whole list, so the SSH key has to be named again.
- Say that the runner doesn't check that Face ID was used; the dashboard does.

- [ ] **Step 8: Commit, push and open PR A**

```bash
git add scripts/check-signature.test.ts scripts/mac-runner-trust.test.ts scripts/mac-runner
git commit -m "feat: let the Mac runner trust a passkey, and change its keys in place"
```

---

## PR B: create a passkey and try it

This PR releases nothing. It exists so that a real iPhone can be tested first.

### Task 2: The signature's bytes

**Repository:** dashboard

**Files:**
- Create: `shared/passkey.ts`, `shared/passkey.test.ts`, `web/src/signing/ssh.ts`, `web/src/signing/ssh.test.ts`, `web/src/signing/testing.ts`

**Interfaces (produces):**

```ts
// shared/passkey.ts
export type Bytes = Uint8Array<ArrayBuffer>;
/** `point` is the public key: 65 bytes, 0x04 and then x and y. */
export type Passkey = { credentialId: Bytes; point: Bytes; rpId: string };
export function sshString(value: string | Bytes): Bytes;
export function joined(...parts: Bytes[]): Bytes;
export function publicKeyBlob(passkey: Passkey): Bytes;
export function formatPasskey(passkey: Passkey): string;
export function parsePasskey(line: string): Passkey | undefined;

// web/src/signing/ssh.ts
export type TagText = { name: string; commit: string; tagger: { name: string; email: string }; at: number };
export type Assertion = { authenticatorData: Bytes; clientDataJSON: Bytes; signature: Bytes };
export function tagPayload(tag: TagText): string;
export function challengeFor(payload: string): Promise<Bytes>;
export function sshSignature(passkey: Passkey, challenge: Bytes, assertion: Assertion): Promise<string>;
export function tagObjectId(text: string): Promise<string>;

// web/src/signing/testing.ts
export function pretendPasskey(rpId?: string): {
  passkey: Passkey;
  assert(challenge: Bytes, change?: { flags?: number; rpId?: string; challenge?: Bytes }): Assertion;
};
```

`at` is in whole seconds since 1970.

- [ ] **Step 1: Write failing tests for `shared/passkey.ts`**

- `a passkey survives being written as a .pub line and read back`
- `the line is one OpenSSH reads`: write it to a file; `ssh-keygen -l -f <file>` exits 0 and its output contains `ECDSA-SK`
- `a line that isn't a passkey is refused`, returning `undefined` for each of: an empty string, an `ssh-ed25519` key, a line with no `passkey:` comment, bad base64, a point that isn't 65 bytes, and bytes left over after the RP ID

The public key blob is `sshString("sk-ecdsa-sha2-nistp256@openssh.com")`, `sshString("nistp256")`, `sshString(point)`, `sshString(rpId)`.

- [ ] **Step 2: Run them to see them fail, implement `shared/passkey.ts`, and run them again**

Run: `npx vitest run shared/passkey.test.ts`
Expected: FAIL with the module missing, then PASS. Use `atob` and `btoa`, not `Buffer`, as the page imports this too.

- [ ] **Step 3: Write `web/src/signing/testing.ts` and failing tests for `ssh.ts`**

`pretendPasskey` is Task 1's `signWithPasskey` up to the raw signature, except that it gives the signature as DER, which is what browsers return. The real `ssh-keygen` is the judge of the result:

```ts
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
```

`opensshVerifies` writes `me namespaces="git" <line>` to a file and runs `ssh-keygen -Y verify -f <signers> -I me -n git -s <signature file>` with the payload on stdin.

More tests:

- `the tag's text is what git writes`: `tagPayload` equals this exactly, with one newline at the end:

  ```
  object <40 hex>
  type commit
  tag v1.3.0-beta
  tagger octocat <1+octocat@users.noreply.github.com> 1798837200 +0000

  v1.3.0-beta
  ```

- `the tag's hash is git's`: `tagObjectId(text)` equals `git hash-object -t tag --stdin` for the same text
- `an answer that doesn't hold up is refused`, where `sshSignature` rejects:

| Change | Message |
| --- | --- |
| flags `0x19` (not verified) | `The passkey didn't check that it was you.` |
| another RP ID | `The passkey answered for another site.` |
| another challenge | `The passkey signed something else.` |
| signed by another pretend passkey | `That isn't the passkey the relay knows.` |

Run: `npx vitest run web/src/signing/ssh.test.ts`
Expected: FAIL with the module missing.

- [ ] **Step 4: Implement `web/src/signing/ssh.ts`**

The formats, all tested against OpenSSH:

- **Challenge:** the bytes `SSHSIG`, then `sshString` of each of `"git"`, `""`, `"sha512"` and SHA-512(payload). This is the WebAuthn challenge as it is, not hashed again.
- **Authenticator data:** bytes 0–31 are SHA-256(RP ID), 32 the flags, 33–36 the counter, and the rest is extensions.
- **Signature blob:** `sshString("webauthn-sk-ecdsa-sha2-nistp256@openssh.com")`, `sshString(mpint(r) + mpint(s))`, the flags (1 byte), the counter (4 bytes), `sshString(origin)`, `sshString(clientDataJSON)`, `sshString(extensions)`.
- **Whole signature:** `SSHSIG`, a uint32 `1`, `sshString(publicKeyBlob)`, `sshString("git")`, `sshString("")`, `sshString("sha512")`, `sshString(signature blob)`. In base64, in lines of 70 characters, between the BEGIN and END lines, with **no newline after END** in case GitHub trims it.
- **Origin:** read it from `clientDataJSON`. OpenSSH needs that JSON to start exactly with `{"type":"webauthn.get","challenge":"<base64url>","origin":"<origin>"`. Check the prefix, and refuse with `This browser's passkey answer isn't in a form OpenSSH reads.`
- **Checks before returning:** the prefix, the challenge, the RP ID's hash, flags `0x01` and `0x04`, then the signature itself with WebCrypto (`ECDSA`, `P-256`, `SHA-256`) over authenticator data + SHA-256(`clientDataJSON`). WebCrypto wants `r` and `s` as 32 bytes each, not DER.
- **Tag hash:** SHA-1 of `tag <length in bytes>\0<text>`, in hex.

- [ ] **Step 5: Run the tests and commit**

Run: `npx vitest run shared/passkey.test.ts web/src/signing/ssh.test.ts && npm run check`
Expected: PASS.

```bash
git add shared web/src/signing
git commit -m "feat: write a passkey's answer as an SSH signature"
```

### Task 3: The relay's settings

**Files:**
- Modify: `relay/src/config.ts`, `relay/src/config.test.ts`, `relay/src/app.ts`, `relay/src/app.test.ts`, `relay/src/main.ts`, `README.md`
- Create: `web/src/signing/settings.ts`, `web/src/signing/settings.test.ts`

**Interfaces:**
- Consumes: `parsePasskey` and `Passkey` from Task 2.
- Produces:

```ts
// relay/src/config.ts
export type SigningConfig = { passkey: string; repos: string[] };
export function readSigningConfig(
  env: Record<string, string | undefined>,
  auth: AuthConfig | undefined,
): SigningConfig | undefined;

// GET /api/signing, always 200 and no-store:
// { "passkey": "sk-ecdsa-… passkey:…" | null, "repos": ["nvor-labs/the-max-mix"] }

// web/src/signing/settings.ts
export type SigningSettings = { passkey: Passkey | undefined; repos: string[] };
/** Asks the relay, and keeps the answer once there is one. A failure isn't kept. */
export function createSigningSettings(fetcher?: typeof fetch): () => Promise<SigningSettings>;
```

- [ ] **Step 1: Write failing tests for `readSigningConfig`**

| Environment | Result |
| --- | --- |
| neither variable | `undefined` |
| `SIGNING_PASSKEY` alone | the passkey and `repos: []`, for trying it before it is used |
| both, repositories separated by commas, with spaces | both, trimmed |
| `SIGNED_RELEASES` alone | throws `SIGNED_RELEASES needs SIGNING_PASSKEY` |
| a passkey that doesn't parse | throws `SIGNING_PASSKEY must be the line the dashboard's settings show for a passkey` |
| a passkey for another host than `PUBLIC_URL`'s | throws `SIGNING_PASSKEY is for example.com, but PUBLIC_URL is github.vorkinn.org` |
| a repository that isn't `owner/name` | throws `SIGNED_RELEASES must be a list of owner/name` |

- [ ] **Step 2: Implement it, run, and wire it up**

Run: `npx vitest run relay/src/config.test.ts`
Expected: PASS.

Read it in `main.ts` beside the other settings, log one line (`release signing set up for <n> projects`, or `release signing not configured`), and pass it to `createApp` as `signing`.

- [ ] **Step 3: Test and add `GET /api/signing`**

In `app.test.ts`: with no settings it answers `{ passkey: null, repos: [] }`; with settings it answers them; both with `Cache-Control: no-store`. The existing content security policy test must pass unchanged.

- [ ] **Step 4: Test and add `web/src/signing/settings.ts`**

- `asks once, and keeps the answer`
- `asks again after a failure`
- `an answer that isn't the settings is a failure`: it rejects, and is never read as "nothing is signed"

Every failure rejects with `Can't reach the relay to see whether this release has to be signed. Try again.`

- [ ] **Step 5: Document, run and commit**

Add a "Signed releases" section to `README.md` with the two variables, and add them to the count in "Sign-in".

Run: `npx vitest run relay/src web/src/signing && npm run check`
Expected: PASS.

```bash
git add relay web/src/signing README.md
git commit -m "feat: tell the page which releases are signed, and with what passkey"
```

### Task 4: Create a passkey in Settings, and try it

**Files:**
- Create: `web/src/signing/passkey.ts`, `web/src/signing/passkey.test.ts`, `web/src/components/PasskeySetup.tsx`, `web/src/components/PasskeySetup.test.tsx`
- Modify: `web/src/components/Settings.tsx`, `web/src/App.tsx`, `README.md`

**Interfaces:**
- Consumes: everything Tasks 2 and 3 produce.
- Produces:

```ts
// web/src/signing/passkey.ts
export type Passkeys = {
  create(): Promise<Passkey>;
  /** Calls the browser before it waits for anything, so that a click just before still counts. */
  sign(passkey: Passkey, challenge: Bytes): Promise<string>;
};
export function browserPasskeys(
  credentials?: CredentialsContainer,
  host?: { hostname: string },
): Passkeys;

// web/src/components/PasskeySetup.tsx
export function PasskeySetup(props: {
  passkeys: Passkeys;
  settings: () => Promise<SigningSettings>;
}): JSX.Element;
```

- [ ] **Step 1: Write failing tests for `browserPasskeys`, with a pretend `CredentialsContainer`**

- `creates a passkey for this site alone`: `rp.id` is `github.vorkinn.org`, `alg` is `-7`, and `residentKey` and `userVerification` are `"required"`
- `signs with the one passkey asked for`: `allowCredentials` holds only its ID, `rpId` is the passkey's, and `userVerification` is `"required"`
- `asks the browser at once`: `credentials.get` has been called by the time `sign()` returns its promise
- `a cancelled prompt says so`: a `NotAllowedError` becomes `Signing was cancelled or ran out of time.`
- `a browser without passkeys says so`: `This browser can't use passkeys.`

- [ ] **Step 2: Implement it and run**

`create` takes the last 65 bytes of `response.getPublicKey()` as the point and refuses unless the first is `0x04`. The `user.name` is `Release signing`.

Run: `npx vitest run web/src/signing/passkey.test.ts`
Expected: PASS.

- [ ] **Step 3: Write failing tests for `PasskeySetup`, then implement it**

A "Release signing" section in Settings:

- **No passkey known to the relay:** a "Create a passkey" button. Afterwards it shows the `.pub` line with a Copy button, and says where it goes: the relay's `SIGNING_PASSKEY`, and a `passkey.pub` file for `setup.sh trust gitlab`.
- **A passkey known, or just created:** a "Try it" button. It signs `dashboard passkey test\n` and shows `It works: signed and checked in this browser.`, with the signature to copy. Work out the challenge when the section loads, not on the click.
- **On any failure:** the reason, in an element with `role="alert"`.
- **When a passkey exists already:** creating another asks first, as the new one works only once both the relay and the runner have it.

Tests: one per state above, and one that Try it calls `sign` straight from the click.

- [ ] **Step 4: Show it in Settings, but not in the demo**

`Settings` gets an optional `signing` prop with the same two fields and shows the section only when it is given. `App` leaves it out when `demo` is true: the demo is on `github.io`, where a passkey would be real but useless.

- [ ] **Step 5: Document, run, commit and open PR B**

Add how to set up a passkey to the README's "Signed releases".

Run: `npx vitest run web/src/signing web/src/components/PasskeySetup.test.tsx web/src/components/Settings.test.tsx && npm run check`
Expected: PASS.

```bash
git add web README.md
git commit -m "feat: create a signing passkey in the settings, and try it"
```

---

## PR C: sign releases

### Task 5: Release with a signed tag

**Files:**
- Create: `web/src/github/signed_tag.ts`, `web/src/github/signed_tag.test.ts`
- Modify: `web/src/model.ts`, `web/src/github/run_actions.ts`, `web/src/github/run_actions.test.ts`, `web/src/dashboard_source.ts`

**Interfaces:**
- Consumes: `Passkeys`, `SigningSettings`, `tagPayload`, `challengeFor`, `tagObjectId`.
- Produces:

```ts
// web/src/model.ts
export type TagDraft = { text: TagText; commitTitle: string; passkey: Passkey; challenge: Bytes };
/** What the next release would be. With `signing`, its tag has to be signed first. */
export type ReleaseDraft = { tag: string; signing?: TagDraft };
// In RunActions, in place of the two that take and give a string:
nextRelease(project: Project): Promise<ReleaseDraft>;
release(project: Project, draft: ReleaseDraft): Promise<void>;

// web/src/github/signed_tag.ts
export function draftTag(
  api: Api,
  repo: string,
  tag: { name: string; commit?: string },
  passkey: Passkey,
  now: number,
): Promise<TagDraft>;
export function pushTag(auth: Auth, repo: string, draft: TagDraft, signature: string): Promise<void>;

// web/src/github/run_actions.ts
export type Signing = { settings: () => Promise<SigningSettings>; passkeys: Passkeys };
export function createRunActions(
  auth: Auth,
  dashboard: Pick<Dashboard, "changed">,
  signing: Signing,
): RunActions;
```

- [ ] **Step 1: Write failing tests for `signed_tag.ts`**

- `a draft names the head of the default branch and the signed-in user`: reads `repos/<repo>`, `repos/<repo>/commits/<branch>` and `user`; `commitTitle` is the commit message's first line; the email is `1+octocat@users.noreply.github.com`
- `pushing makes the tag, and then its name`: exactly these two writes, in this order:

```ts
expect(sent()).toEqual([
  {
    method: "POST",
    path: `repos/${REPO}/git/tags`,
    body: {
      tag: "v1.3.0-beta",
      message: `v1.3.0-beta\n${signature}`,
      object: COMMIT,
      type: "commit",
      tagger: { name: "octocat", email: "1+octocat@users.noreply.github.com", date: "2027-01-01T21:00:00Z" },
    },
  },
  { method: "POST", path: `repos/${REPO}/git/refs`, body: { ref: "refs/tags/v1.3.0-beta", sha: TAG_ID } },
]);
```

- `a tag GitHub stored differently gets no name`: when the answer's `sha` isn't `tagObjectId(tagPayload(text) + signature)`, it rejects with `GitHub changed the signed tag, so its signature no longer holds. Nothing was released.`, and no `git/refs` request is sent

- [ ] **Step 2: Implement it and run**

Use `send` from `writes.ts` with `needs: "Contents"`. The date has no milliseconds.

Run: `npx vitest run web/src/github/signed_tag.test.ts`
Expected: PASS.

- [ ] **Step 3: Write failing tests in `run_actions.test.ts`**

Change the existing release tests to the draft's shape. Their requests must stay the same, which proves that unsigned projects aren't affected. Then add:

| Test | Expectation |
| --- | --- |
| `a signed release signs, pushes the tag, then publishes it` | writes in order: `git/tags`, `git/refs`, `releases`; the release body is the same as for an unsigned beta |
| `the passkey is asked before anything goes to GitHub` | `passkeys.sign` is called before `release()` makes any request |
| `a cancelled signature releases nothing` | rejects with the passkey's message; `sent()` is empty |
| `main moving on doesn't change what is released` | the head changes after the draft; `object` is still the draft's commit |
| `a tag taken while signing is refused` | planning again gives another tag: the existing "The next release is … now" message, and no writes |
| `a relay that doesn't answer stops the release` | `nextRelease` rejects with the settings' message; `sent()` is empty |
| `a project that signs, with no passkey set` | `nextRelease` rejects with `This project's releases are signed, but the relay has no passkey.` |
| `a signed tag whose release failed says so` | `v1.3.0-beta is signed and pushed, but its release wasn't published: <reason> Publish it from the tag on GitHub.` and `dashboard.changed` is called |

- [ ] **Step 4: Implement it**

- `nextRelease`: read the settings first, then `planRelease`, then `draftTag` if the project is in `repos`. All network reads and the challenge happen here, **before** the question.
- `release` with `signing`: `passkeys.sign` is the very first call, with no `await` before it. Then plan again, `pushTag`, and the same `releases` request as today. GitHub uses the tag that exists.
- `dashboard_source.ts`: make one `createSigningSettings()` and one `browserPasskeys()`, and pass them in.

- [ ] **Step 5: Run and commit**

Run: `npx vitest run web/src/github web/src/dashboard_source.test.ts`
Expected: PASS. `npm run check` still fails in the components that use the old shape; Task 6 fixes those in the same PR.

```bash
git add web/src
git commit -m "feat: sign a release's tag with the passkey"
```

### Task 6: Ask before signing

**Files:**
- Modify: `web/src/components/RunAction.tsx`, `ProjectList.tsx`, `PendingRelease.tsx`, their tests, `web/src/components/testing.ts`, `web/src/demo/actions.ts`, `web/src/demo/dashboard.test.ts`, `README.md`

**Interfaces:**
- Consumes: `ReleaseDraft` from Task 5.
- Produces: in `RunActionProps`, `ask?: (prepared: T) => string | undefined` (undefined means don't ask) and `askMs?: number` (default `CONFIRM_MS`).

- [ ] **Step 1: Write failing tests**

- `RunAction.test.tsx`: `an undefined question goes straight on`; `the question stays as long as it is told to`; `Confirm runs the action within the click` (`run` has been called by the time the click handler returns)
- `ProjectList.test.tsx`: an unsigned release asks nothing, as today. A signed one asks:

  `Sign v1.3.0-beta of octocat/weather-station at 1a2b3c4 “Merge pull request #12”?`

- `PendingRelease.test.tsx`: `a signed release waits for its signature`. Once the pull requests have merged, `release` has **not** been called; the row says `Merged. Ready to sign.` and shows a Sign button, which asks and then releases. An unsigned project still releases by itself.

- [ ] **Step 2: Implement them**

- One function for the question, `signQuestion(project, draft): string | undefined`, in `ProjectList.tsx`, used by Release, Create beta and the Sign button.
- `askMs` is `30_000` for these: reading a commit's title takes longer than the usual 6 seconds, and that question is the only place the commit is shown.
- `Pending.state` gains `"ready"`. Its Sign button is a `RunAction` with the same `prepare`, `ask` and `run` as the Release button, so the draft is always fresh.

- [ ] **Step 3: Update the demo**

`trail-maps` releases betas, so have its `nextRelease` give a `signing` draft with a made-up commit and title. Its `release` ignores the signature, so the preview shows the question and never opens a passkey prompt.

- [ ] **Step 4: Document, run, commit and open PR C**

In the README's "Beta releases" and "Signed releases", say that a signed project asks first, and that "Release after merge" then waits for a signature.

Run: `npx vitest run web/src && npm run check`
Expected: PASS.

```bash
git add web README.md
git commit -m "feat: say what is being signed before the passkey is asked"
```

---

## PR D (optional): approve someone else's commit

Renovate's and Claude's commits need an `approve/…` tag before the GitLab runner builds them. Today that takes a terminal. Skip this PR if you rarely build those branches by hand.

### Task 7: Approve a pull request's commit for the runner

**Files:**
- Modify: `web/src/model.ts`, `web/src/github/run_actions.ts`, `web/src/components/PullReview.tsx`, `web/src/components/PullInfo.tsx`, `web/src/demo/actions.ts`, their tests, `README.md`

**Interfaces:**
- Consumes: `draftTag`, `pushTag`, `Passkeys`.
- Produces, in `RunActions`:

```ts
/** The approval of a pull request's head commit, or undefined where the project doesn't sign. */
nextApproval(pull: PullRequest): Promise<TagDraft | undefined>;
approve(pull: PullRequest, draft: TagDraft): Promise<void>;
```

- [ ] **Step 1: Write failing tests**

- the tag is `approve/` and the commit's first 12 characters, on `pull.sha`
- a pull request from a fork is refused: `Commits from forks can't be approved here.`
- a head that moved since the page read it is refused: `This pull request has new commits. Look at them before approving.`
- an approval that exists already is refused: `This commit is approved already.`
- no button in a project that doesn't sign

- [ ] **Step 2: Implement it, document it, and open PR D**

The button goes in the pull request's information popup, in the review where the diff is read: `Approve 1a2b3c4 for the Mac runner`. It asks first, as in Task 6. `approve/…` tags start no workflow, as `release.yml` only takes `v*`. They can be deleted once the build has run.

Run: `npx vitest run web/src && npm run check`
Expected: PASS.

```bash
git add web README.md
git commit -m "feat: approve a pull request's commit for the Mac runner"
```

---

## Turning it on

These steps are yours, as they need your devices, your Mac and your settings. Each can be undone.

- [ ] **1. Deploy PR B.** Open Settings on `https://github.vorkinn.org` and create the passkey. Save the line as `passkey.pub`.
- [ ] **2. Set `SIGNING_PASSKEY` on the relay**, but not `SIGNED_RELEASES` yet.
- [ ] **3. Press Try it on your iPhone and on your Mac.** This answers unknown 1. If either fails, stop here: nothing depends on it yet. To check with OpenSSH too, save the signature as `test.sig` and run:

  ```bash
  printf 'me namespaces="git" %s\n' "$(cat passkey.pub)" > signers
  ```

  ```bash
  printf 'dashboard passkey test\n' | ssh-keygen -Y verify -f signers -I me -n git -s test.sig
  ```

- [ ] **4. Have the runner trust the passkey**, once PR A has merged and no job is running. The first command restarts the machine. Name your SSH key as well, as the list is replaced:

  ```bash
  scripts/mac-runner/setup.sh update gitlab
  ```

  ```bash
  scripts/mac-runner/setup.sh trust gitlab ~/.ssh/<key>.pub passkey.pub
  ```

- [ ] **5. Deploy PR C and set `SIGNED_RELEASES=nvor-labs/the-max-mix`.**
- [ ] **6. Create a beta from your phone.** This answers unknowns 2 and 3. Check that:
  - the page doesn't say that GitHub changed the tag;
  - GitHub's Release workflow passes, as before;
  - the GitLab job's log says `<commit> is approved by the signed tag v…-beta`.
- [ ] **7. Promote that beta**, to see that `promote.yml` accepts a signed beta tag.

**If GitHub changes the tag's text (step 6):** nothing is released, because the hashes differ. Read the stored tag with `gh api repos/nvor-labs/the-max-mix/git/tags/<sha>`, see what changed, and have `tagPayload` or the signature's ending match it.

**To turn it off:** remove `SIGNED_RELEASES`. Releases work as they do today, and your SSH key still approves commits by hand.

**If the passkey is lost or no longer trusted:** run `setup.sh trust gitlab ~/.ssh/<key>.pub` without it, then create a new one and repeat steps 1 to 4. Delete old tags it signed that you don't trust; a tag stays valid only while its key is in the list.

## Left out on purpose

- **Checking signatures in GitHub's `release.yml`.** Worth considering later, as that is what actually publishes to the Pis.
- **Having the runner insist on Face ID.** OpenSSH has no setting for it in `allowed_signers`. It would take a custom check in `check-signature.sh`. iCloud passkeys normally ask anyway, and the page refuses an answer without it.
- **GitHub's "Verified" badge.** It may show signed tags as unverified. That is only how it looks; the runner decides by its own list.
- **More than one passkey.** One iCloud passkey is on all your Apple devices. The runner takes several keys already, so only the relay's setting would have to change.
