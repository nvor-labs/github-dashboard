import { expect, test } from "vitest";
import type { TagDraft } from "../model.ts";
import { challengeFor, sshSignature, type TagText, tagObjectId, tagPayload } from "../signing/ssh.ts";
import { pretendPasskey } from "../signing/testing.ts";
import { createApi } from "./api.ts";
import { draftTag, pushTag } from "./signed_tag.ts";
import { fakeGitHub, type Routes } from "./testing.ts";

const REPO = "octocat/weather-station";
const COMMIT = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
/** 2027-01-01T21:00:00Z, with some milliseconds that a tag has no room for. */
const NOW = 1_798_837_200_123;
const { passkey, assert } = pretendPasskey();

const reads = (more: Routes = {}): Routes => ({
  [`repos/${REPO}`]: { default_branch: "trunk" },
  [`repos/${REPO}/commits/trunk`]: {
    sha: COMMIT,
    commit: { message: "Merge pull request #12 from octocat/rain\n\nCount the rain" },
  },
  user: { id: 1, login: "octocat" },
  ...more,
});

const text: TagText = {
  name: "v1.3.0-beta",
  commit: COMMIT,
  tagger: { name: "octocat", email: "1+octocat@users.noreply.github.com" },
  at: 1_798_837_200,
};

/** A draft as `draftTag` makes it, and the signature the pretend passkey gives for it. */
async function signed(): Promise<{ draft: TagDraft; signature: string; id: string }> {
  const challenge = await challengeFor(tagPayload(text));
  const draft = { text, commitTitle: "Merge pull request #12 from octocat/rain", passkey, challenge };
  const signature = await sshSignature(passkey, challenge, assert(challenge));
  return { draft, signature, id: await tagObjectId(tagPayload(text) + signature) };
}

test("a draft names the head of the default branch and the signed-in user", async () => {
  const { auth, calls } = fakeGitHub(reads());
  const draft = await draftTag(createApi(auth), REPO, { name: "v1.3.0-beta" }, passkey, NOW);
  expect([...calls].sort()).toEqual([`repos/${REPO}`, `repos/${REPO}/commits/trunk`, "user"]);
  expect(draft).toEqual({
    text,
    commitTitle: "Merge pull request #12 from octocat/rain",
    passkey,
    challenge: await challengeFor(tagPayload(text)),
  });
});

test("a draft of a commit that is named reads that commit, and no branch", async () => {
  const other = "f".repeat(40);
  const { auth, calls } = fakeGitHub(
    reads({ [`repos/${REPO}/commits/${other}`]: { sha: other, commit: { message: "One line" } } }),
  );
  const draft = await draftTag(createApi(auth), REPO, { name: "v1.3.0-beta", commit: other }, passkey, NOW);
  expect([...calls].sort()).toEqual([`repos/${REPO}/commits/${other}`, "user"]);
  expect(draft.text.commit).toBe(other);
  expect(draft.commitTitle).toBe("One line");
});

test("a draft is refused when GitHub's answer can't be written into a tag", async () => {
  const short = fakeGitHub(reads({ [`repos/${REPO}/commits/trunk`]: { sha: "1a2b3c4", commit: { message: "x" } } }));
  await expect(draftTag(createApi(short.auth), REPO, { name: "v1.3.0-beta" }, passkey, NOW)).rejects.toThrow(
    "GitHub didn't say which commit to sign, or who is signed in.",
  );
  const nobody = fakeGitHub(reads({ user: { id: 1, login: "octo cat>" } }));
  await expect(draftTag(createApi(nobody.auth), REPO, { name: "v1.3.0-beta" }, passkey, NOW)).rejects.toThrow(
    "GitHub didn't say which commit to sign, or who is signed in.",
  );
});

test("pushing makes the tag, and then its name", async () => {
  const { draft, signature, id: TAG_ID } = await signed();
  const { auth, requests } = fakeGitHub({
    [`POST repos/${REPO}/git/tags`]: { sha: TAG_ID },
    [`POST repos/${REPO}/git/refs`]: { ref: "refs/tags/v1.3.0-beta" },
  });
  await pushTag(auth, REPO, draft, signature);
  expect(requests).toEqual([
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
});

test("a tag GitHub stored differently gets no name", async () => {
  const { draft, signature } = await signed();
  // As if GitHub had added a newline after the signature.
  const stored = await tagObjectId(`${tagPayload(text)}${signature}\n`);
  const { auth, requests } = fakeGitHub({
    [`POST repos/${REPO}/git/tags`]: { sha: stored },
    [`POST repos/${REPO}/git/refs`]: { ref: "refs/tags/v1.3.0-beta" },
  });
  await expect(pushTag(auth, REPO, draft, signature)).rejects.toThrow(
    "GitHub changed the signed tag, so its signature no longer holds. Nothing was released.",
  );
  expect(requests.map((one) => one.path)).toEqual([`repos/${REPO}/git/tags`]);
});

test("a tag GitHub refuses gets no name either, and says why", async () => {
  const { draft, signature } = await signed();
  const { auth, requests } = fakeGitHub({
    [`POST repos/${REPO}/git/tags`]: () =>
      Response.json({ message: "Resource not accessible by integration" }, { status: 403 }),
  });
  await expect(pushTag(auth, REPO, draft, signature)).rejects.toThrow(
    "The GitHub App isn't allowed to do this. It needs Contents with write access.",
  );
  expect(requests).toHaveLength(1);
});
