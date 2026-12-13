import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  planningFeatures,
  type Me,
  type PlanningFeature,
  type PlanningSwitches,
  type Workspace,
} from '@turnkeel/protocol';
import { CheckIcon, MinusIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Checkbox } from '@/components/ui/checkbox';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { timeZonesQuery, updateWorkspacePlanning } from '@/lib/planning';
import { keys } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';

/**
 * A value shown before the server answers: it holds while the workspace still has the
 * value it was changed from, and gives way to whatever the workspace says after.
 */
interface Shown<T> {
  value: T;
  from: T;
}

const shownOr = <T,>(shown: Shown<T> | null, current: T): T =>
  shown !== null && shown.from === current ? shown.value : current;

/**
 * The workspace's time zone and the three planning switches, under `workspace.update`. A
 * change saves at once and is put back with a toast
 * when it is refused. Turning a switch off hides its feature everywhere and keeps its data.
 */
export function PlanningSettings({
  part = 'both',
}: {
  /**
   * Settings puts the time zone under Workspace, and the switches under Planning
   * features; `both` draws them together, as before.
   */
  part?: 'zone' | 'switches' | 'both';
} = {}) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const current = workspace.entry.workspace;
  const mayEdit = workspace.abilities.updateWorkspace;
  const zoneId = useId();
  const headingId = useId();
  const zones = useQuery({ ...timeZonesQuery, enabled: mayEdit && part !== 'switches' });
  const [zone, setZone] = useState<Shown<string> | null>(null);
  const [switches, setSwitches] = useState<Partial<Record<PlanningFeature, Shown<boolean>>>>({});

  const timeZone = shownOr(zone, current.timeZone);
  const isOn = (feature: PlanningFeature) =>
    shownOr(switches[feature] ?? null, current.planning[feature]);

  /** The workspace as the server answered it, for the header, the pages and the switches. */
  const store = (updated: Workspace) => {
    queryClient.setQueryData<Me | null>(keys.me, (me) =>
      me
        ? {
            ...me,
            workspaces: me.workspaces.map((entry) =>
              entry.workspace.id === updated.id ? { ...entry, workspace: updated } : entry,
            ),
          }
        : me,
    );
    void queryClient.invalidateQueries({ queryKey: keys.me });
    void queryClient.invalidateQueries({ queryKey: keys.workspace(workspace.slug) });
  };

  const saveZone = async (next: string) => {
    const shown = { value: next, from: current.timeZone };
    setZone(shown);
    try {
      store(await updateWorkspacePlanning(workspace.slug, { timeZone: next }));
      toast(messages.planning.timeZoneSaved(next));
    } catch (error) {
      setZone((now) => (now === shown ? null : now));
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
    }
  };

  const saveSwitch = async (feature: PlanningFeature, on: boolean) => {
    const shown = { value: on, from: current.planning[feature] };
    setSwitches((now) => ({ ...now, [feature]: shown }));
    const planning: Partial<PlanningSwitches> = { [feature]: on };
    const name = messages.planning.switches[feature].name;
    try {
      store(await updateWorkspacePlanning(workspace.slug, { planning }));
      toast(on ? messages.planning.switchOn(name) : messages.planning.switchOff(name));
    } catch (error) {
      setSwitches((now) => {
        if (now[feature] !== shown) return now;
        const rest = { ...now };
        delete rest[feature];
        return rest;
      });
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
    }
  };

  const zoneList = zones.data?.items ?? [];
  return (
    <div className={cn('grid max-w-xl gap-8', part !== 'switches' && 'mt-8')}>
      {part === 'switches' ? null : (
        <div className="grid max-w-md gap-1.5">
          <label htmlFor={zoneId} className="text-body font-medium">
            {messages.planning.timeZone}
          </label>
          {mayEdit ? (
            <NativeSelect
              id={zoneId}
              className="w-full"
              value={timeZone}
              aria-describedby={`${zoneId}-hint`}
              onChange={(event) => void saveZone(event.target.value)}
            >
              {zoneList.includes(timeZone) ? null : (
                <NativeSelectOption value={timeZone}>{timeZone}</NativeSelectOption>
              )}
              {zoneList.map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <p id={zoneId}>{timeZone}</p>
          )}
          <p id={`${zoneId}-hint`} className="text-meta text-muted-foreground">
            {messages.planning.timeZoneHint}
          </p>
        </div>
      )}
      {part === 'zone' ? null : (
        <section aria-labelledby={headingId} className="grid gap-3" data-planning-switches>
          <h2 id={headingId} className="section-label">
            {messages.planning.planningTitle}
          </h2>
          <ul className="grid gap-3">
            {planningFeatures.map((feature) => {
              const words = messages.planning.switches[feature];
              const on = isOn(feature);
              const sentenceId = `${headingId}-${feature}`;
              return (
                <li key={feature}>
                  {mayEdit ? (
                    <label data-touch className="flex cursor-pointer items-start gap-3">
                      <span className="flex h-[21px] items-center">
                        <Checkbox
                          checked={on}
                          aria-describedby={sentenceId}
                          onCheckedChange={(value) => void saveSwitch(feature, value === true)}
                        />
                      </span>
                      <span className="grid gap-0.5">
                        <span className="font-medium">{words.name}</span>
                        <span id={sentenceId} className="text-meta text-muted-foreground">
                          {words.sentence}
                        </span>
                      </span>
                    </label>
                  ) : (
                    <div className="flex items-start gap-3">
                      <span className="flex h-[21px] items-center" aria-hidden="true">
                        {on ? (
                          <CheckIcon className="size-4 text-state-passed" />
                        ) : (
                          <MinusIcon className="size-4 text-muted-foreground" />
                        )}
                      </span>
                      <span className="grid gap-0.5">
                        <span className="font-medium">
                          {on
                            ? messages.planning.switchOn(words.name)
                            : messages.planning.switchOff(words.name)}
                        </span>
                        <span className="text-meta text-muted-foreground">{words.sentence}</span>
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-meta text-muted-foreground">{messages.planning.switchesNote}</p>
          {mayEdit ? null : (
            <p className="text-meta text-muted-foreground">{messages.planning.readOnlySwitches}</p>
          )}
        </section>
      )}
    </div>
  );
}
