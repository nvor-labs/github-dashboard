import { stableOf } from "../github/run_actions.ts";
import { type Project, promoteTag, type ReleaseDraft, type RunActions } from "../model.ts";
import { ReleaseAfterMerge } from "./PendingRelease.tsx";
import { RunAction, SIGN_MS } from "./RunAction.tsx";

/**
 * What to ask before a release whose tag has to be signed, or undefined for one that isn't signed, which isn't asked
 * about. It names the commit: the passkey's own prompt (Face ID, Touch ID) shows the site and nothing of what is
 * signed, so this is where the person sees it. Confirm then opens that prompt.
 */
export function signQuestion(project: Project, draft: ReleaseDraft): string | undefined {
  const { signing } = draft;
  return signing
    ? `Sign ${draft.tag} of ${project.repo} at ${signing.text.commit.slice(0, 7)} “${signing.commitTitle}”?`
    : undefined;
}

/**
 * Release, which publishes the next minor version at once, and Promote, which starts the project's Promote workflow
 * for its latest release. Release goes at once; Promote, which deploys to production, asks first, naming the tag.
 * `onStarted` hears when either has gone through, so whatever holds the buttons can put them away.
 *
 * A project that releases betas (`betaReleases`) has Create beta, which publishes the next minor version as a beta
 * (v1.3.0-beta) at once, and Promote to prod, which asks, naming its newest beta, then starts Promote with it.
 *
 * In a project whose releases are signed, Release and Create beta ask first as well (`signQuestion`), and the
 * passkey is asked on Confirm.
 */
export function ProjectActions({
  project,
  actions,
  onStarted,
}: {
  project: Project;
  actions: RunActions;
  onStarted?: (() => void) | undefined;
}) {
  if (project.betaReleases) {
    return <BetaActions project={project} actions={actions} onStarted={onStarted} />;
  }
  const promote = promoteTag(project);
  return (
    <>
      <RunAction<ReleaseDraft>
        label="Release"
        name={`Release ${project.repo}`}
        title={`Publish the next minor release of ${project.repo}'s default branch, with notes GitHub writes`}
        busy={`Releasing ${project.name}…`}
        prepare={() => actions.nextRelease(project)}
        ask={(draft) => signQuestion(project, draft)}
        askMs={SIGN_MS}
        run={async (draft) => {
          await actions.release(project, draft);
          onStarted?.();
          return `Released ${project.repo} as ${draft.tag}.`;
        }}
      />
      <ReleaseAfterMerge project={project} ask={(draft) => signQuestion(project, draft)} />
      {promote && (
        <RunAction
          label={`Promote ${promote}`}
          name={`Promote ${project.repo} ${promote} to production`}
          title={`Deploy ${project.repo} ${promote} to production with Promote workflow ${project.promoteWorkflow}, once it is approved there`}
          busy={`Promoting ${project.name}…`}
          ask={() => `Promote ${project.repo} ${promote} to production?`}
          run={async () => {
            await actions.promote(project, promote);
            onStarted?.();
            return `Promotion of ${project.repo} ${promote} to production started.`;
          }}
        />
      )}
    </>
  );
}

function BetaActions({
  project,
  actions,
  onStarted,
}: {
  project: Project;
  actions: RunActions;
  onStarted?: (() => void) | undefined;
}) {
  return (
    <>
      <RunAction<ReleaseDraft>
        label="Create beta"
        name={`Create a beta release of ${project.repo}`}
        title={`Publish the next minor version of ${project.repo}'s default branch as a beta pre-release, such as v1.3.0-beta`}
        busy={`Creating beta of ${project.name}…`}
        prepare={() => actions.nextRelease(project)}
        ask={(draft) => signQuestion(project, draft)}
        askMs={SIGN_MS}
        run={async (draft) => {
          await actions.release(project, draft);
          onStarted?.();
          return `Created beta ${project.repo} ${draft.tag}.`;
        }}
      />
      <ReleaseAfterMerge project={project} ask={(draft) => signQuestion(project, draft)} />
      {project.promoteWorkflow !== undefined && (
        <RunAction<string>
          label="Promote to prod"
          name={`Promote ${project.repo}'s latest beta to production`}
          title={`Make a stable release of ${project.repo}'s latest beta with Promote workflow ${project.promoteWorkflow}`}
          busy={`Promoting ${project.name}…`}
          prepare={() => actions.nextPromotion(project)}
          ask={(beta) => `Promote ${project.repo} ${beta} to production as ${stableOf(beta)}?`}
          run={async (beta) => {
            await actions.promote(project, beta);
            onStarted?.();
            return `Promotion of ${project.repo} ${beta} to ${stableOf(beta)} started.`;
          }}
        />
      )}
    </>
  );
}
