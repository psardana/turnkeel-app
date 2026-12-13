import { can } from '@turnkeel/core';
import { buildViewSchema, type BuildView, type Me } from '@turnkeel/protocol';
import { api, seg } from './api';
import { principalOf } from './permissions';

/*
 * What the pages of planning need beside `lib/planning.ts`: who may
 * name a build's milestone, and that write.
 */

/** Whether the person may post builds in a project, and so set a build's milestone (`build.post`). */
export function canPostBuilds(me: Me, workspaceId: string, projectId: string): boolean {
  return can(principalOf(me), 'build.post', { workspaceId, projectId }).allowed;
}

/** `PUT /builds/:id/milestone`: a milestone's key, or null to clear it. */
export function setBuildMilestone(buildId: string, milestone: string | null): Promise<BuildView> {
  return api('PUT', `/builds/${seg(buildId)}/milestone`, buildViewSchema, {
    body: { milestone },
  });
}
