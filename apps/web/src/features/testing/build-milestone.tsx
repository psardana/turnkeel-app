import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BuildView } from '@turnkeel/protocol';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { MilestoneMark } from '@/components/planning-tags';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/dates';
import { planQuery } from '@/lib/planning';
import { canPostBuilds, setBuildMilestone } from '@/lib/planning-ui';
import { projectsQuery } from '@/lib/queries';
import { buildQuery } from '@/lib/testing';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';

/**
 * A build's milestone in Testing's head. Whoever may post
 * builds sets or clears it with a select when the project has milestones; anyone else,
 * a Tester included, reads its name only, which `build.read` covers.
 */
export function BuildMilestone({ view }: { view: BuildView }) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const id = useId();
  const { build } = view;
  const archived = build.archivedAt !== null;
  const mayPost = !archived && canPostBuilds(me, workspace.entry.workspace.id, build.projectId);
  const projects = useQuery({ ...projectsQuery(workspace.slug), enabled: mayPost });
  const project = projects.data?.find((one) => one.id === build.projectId)?.key ?? null;
  const plan = useQuery({
    ...planQuery(workspace.slug, project ?? ''),
    enabled: mayPost && project !== null,
  });
  // The choice shows at once and is put back when the server refuses it.
  const [shown, setShown] = useState<string | null | undefined>(undefined);
  const milestones = plan.data?.milestones ?? [];
  const current = build.milestone;
  const value = shown === undefined ? (current?.key ?? '') : (shown ?? '');

  if (!mayPost || milestones.length === 0) {
    return current ? (
      <p className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
        <span>{messages.planning.buildMilestone}</span>
        <MilestoneMark name={current.name} className="text-foreground-soft" />
      </p>
    ) : null;
  }

  const choose = async (key: string | null) => {
    setShown(key);
    try {
      const answer = await setBuildMilestone(build.id, key);
      queryClient.setQueryData<BuildView>(buildQuery(workspace.slug, build.id).queryKey, (old) =>
        old === undefined
          ? answer
          : { ...old, build: { ...old.build, milestone: answer.build.milestone } },
      );
      toast(messages.planning.buildMilestoneSaved(answer.build.milestone?.name ?? null));
    } catch (error) {
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
    } finally {
      setShown(undefined);
    }
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-meta">
      <label htmlFor={id} className="text-muted-foreground">
        {messages.planning.buildMilestone}
      </label>
      <NativeSelect
        id={id}
        size="sm"
        className="max-w-full min-w-0"
        value={value}
        onChange={(event) => void choose(event.target.value === '' ? null : event.target.value)}
      >
        <NativeSelectOption value="">{messages.planning.noMilestone}</NativeSelectOption>
        {current && !milestones.some((one) => one.key === current.key) ? (
          <NativeSelectOption value={current.key}>{current.name}</NativeSelectOption>
        ) : null}
        {milestones.map((milestone) => (
          <NativeSelectOption key={milestone.id} value={milestone.key}>
            {`${milestone.name}, ${formatDate(milestone.on)}`}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}
