import type { Passkey } from "../../../shared/passkey.ts";
import type { Auth } from "../auth.ts";
import type { TagDraft } from "../model.ts";
import { challengeFor, type TagText, tagObjectId, tagPayload } from "../signing/ssh.ts";
import type { Api } from "./api.ts";
import { ActionError, send } from "./writes.ts";

type RawRepository = { default_branch?: unknown };
type RawCommit = { sha?: unknown; commit?: { message?: unknown } };
type RawUser = { id?: unknown; login?: unknown };

const COMMIT = /^[0-9a-f]{40}$/;
/** A GitHub login: nothing that would end the tagger's name early in the tag's text. */
const LOGIN = /^[\w[\]-]+$/;

/**
 * An annotated tag, ready for its signature: of `tag.commit`, or else the head of the default branch as it is now.
 * The commit is fixed here, so what the person is asked about is what gets signed, whatever the branch does next.
 * The tagger is the signed-in user with GitHub's no-reply address, never a real one. `now` is in milliseconds.
 * The tag's name may still be on its way: the commit and the user are read meanwhile, not after it.
 */
export async function draftTag(
  api: Api,
  repo: string,
  tag: { name: string | Promise<string>; commit?: string },
  passkey: Passkey,
  now: number,
): Promise<TagDraft> {
  async function head(): Promise<string> {
    const { default_branch: branch } = await api.get<RawRepository>(`repos/${repo}`);
    if (typeof branch !== "string" || branch === "") {
      throw new ActionError("GitHub didn't say which branch to release.");
    }
    return branch;
  }
  const [name, commit, user] = await Promise.all([
    tag.name,
    (async () => api.get<RawCommit>(`repos/${repo}/commits/${encodeURIComponent(tag.commit ?? (await head()))}`))(),
    api.get<RawUser>("user"),
  ]);
  const message = commit.commit?.message;
  if (
    typeof commit.sha !== "string" ||
    !COMMIT.test(commit.sha) ||
    typeof user.id !== "number" ||
    typeof user.login !== "string" ||
    !LOGIN.test(user.login)
  ) {
    throw new ActionError("GitHub didn't say which commit to sign, or who is signed in.");
  }
  const text: TagText = {
    name,
    commit: commit.sha,
    tagger: { name: user.login, email: `${user.id}+${user.login}@users.noreply.github.com` },
    at: Math.floor(now / 1000),
  };
  return {
    text,
    commitTitle: typeof message === "string" ? (message.split("\n")[0] ?? "") : "",
    passkey,
    challenge: await challengeFor(tagPayload(text)),
  };
}

/**
 * Creates the signed tag on GitHub: first the tag itself, which nothing shows or acts on while it has no name, then
 * its name (`refs/tags/…`), which is what starts the project's workflows.
 *
 * In between it checks that GitHub stored the text byte for byte, by working out the hash the tag has to have and
 * comparing it with GitHub's. A tag stored differently has a signature that no longer holds, and gets no name.
 */
export async function pushTag(auth: Auth, repo: string, draft: TagDraft, signature: string): Promise<void> {
  const { text } = draft;
  const made = await send(
    auth,
    `repos/${repo}/git/tags`,
    "POST",
    {
      tag: text.name,
      // GitHub puts this after the tag's headers and an empty line: the message, which is the name, then the signature.
      message: `${text.name}\n${signature}`,
      object: text.commit,
      type: "commit",
      // Whole seconds, as the tag's text has them.
      tagger: { ...text.tagger, date: new Date(text.at * 1000).toISOString().replace(/\.\d{3}Z$/, "Z") },
    },
    "Contents",
  );
  const { sha } = (await made.json().catch(() => ({}))) as { sha?: unknown };
  if (sha !== (await tagObjectId(tagPayload(text) + signature))) {
    throw new ActionError("GitHub changed the signed tag, so its signature no longer holds. Nothing was released.");
  }
  await send(auth, `repos/${repo}/git/refs`, "POST", { ref: `refs/tags/${text.name}`, sha }, "Contents");
}
