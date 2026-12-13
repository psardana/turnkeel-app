import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { FlagIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { planQuery } from '@/lib/planning';
import { cn } from '@/lib/utils';

/*
 * What Launch shows of milestones: the launch milestone that the
 * countdown follows, and the name of a gate's milestone. Both come from the project's plan.
 */

/** The project's milestones by id, and its launch milestone, once its plan is read. */
export function useMilestones(ws: string, project: string | null | undefined) {
  const plan = useQuery({
    ...planQuery(ws, project ?? ''),
    enabled: project !== null && project !== undefined && project !== '',
  });
  const milestones = plan.data?.milestones ?? [];
  return {
    launch: milestones.find((milestone) => milestone.launch) ?? null,
    nameOf: (id: string | null) =>
      id === null
        ? null
        : (milestones.find((milestone) => milestone.id.toLowerCase() === id.toLowerCase())?.name ??
          null),
  };
}

/** The address of a milestone in the Board's Timeline. */
export function timelineHref(ws: string, project: string, milestoneKey: string): string {
  return `/w/${encodeURIComponent(ws)}/board/timeline?${new URLSearchParams({ project }).toString()}#milestone-${encodeURIComponent(milestoneKey)}`;
}

/** A link to a milestone in the Timeline, with the `Flag` icon a milestone has. */
export function MilestoneLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  const router = useRouter();
  return (
    <a
      href={href}
      className={cn('link inline-flex min-w-0 items-center gap-1', className)}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        router.history.push(href);
      }}
    >
      <FlagIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{children}</span>
    </a>
  );
}
