import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AssistantProvider,
  AssistantSettings,
  AssistantSource,
  TestAssistantRequest,
  TestAssistantResponse,
  UpdateAssistantSettingsRequest,
} from '@turnkeel/protocol';
import {
  CheckIcon,
  CircleIcon,
  CircleXIcon,
  LoaderCircleIcon,
  MinusIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/form';
import { ErrorState, PageHeader } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';
import { useWorkspace } from '@/features/session/session';
import { ApiError, errorMessage } from '@/lib/api';
import {
  assistantSettingsQuery,
  hostOfText,
  presetOf,
  presets,
  saveAssistantSettings,
  testAssistant,
  type PresetId,
} from '@/lib/assistant';
import { keys } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';

const m = messages.assistant;

/**
 * The assistant's settings, for an Owner or Admin. It
 * names the host the text will go to before anyone turns the assistant on, and makes no
 * request to a model host except when Test connection is pressed.
 */
export function AssistantSettingsPage() {
  const workspace = useWorkspace();
  const query = useQuery(assistantSettingsQuery(workspace.slug));
  return (
    <div className="max-w-[64rem]">
      <PageHeader
        title={m.title}
        intro={m.intro}
        actions={query.data ? <OnTag on={query.data.available} /> : null}
      />
      {query.isPending ? (
        <div aria-busy="true" className="grid gap-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : query.isError ? (
        <ErrorState what={m.what} error={query.error} onRetry={() => void query.refetch()} />
      ) : query.data.demo ? (
        <p className="text-lead">{m.demo}</p>
      ) : (
        // The form stays mounted: a save resets its fields and keeps focus where it was.
        <SettingsForm settings={query.data} />
      )}
    </div>
  );
}

function OnTag({ on }: { on: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-meta font-medium',
        on ? 'font-semibold text-state-open' : 'text-muted-foreground',
      )}
    >
      {on ? (
        <CircleIcon aria-hidden="true" className="size-3.5" />
      ) : (
        <MinusIcon aria-hidden="true" className="size-3.5" />
      )}
      {on ? m.on : m.off}
    </span>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid gap-3 border-t py-5">
      <h2 id={id} className="section-label">
        {label}
      </h2>
      {children}
    </section>
  );
}

/** The fields of the form as the saved settings give them. */
function fieldsOf(settings: AssistantSettings) {
  const source: AssistantSource =
    settings.source === 'install' && !settings.install.set ? 'own' : settings.source;
  const provider: AssistantProvider = settings.provider ?? 'openai-compatible';
  return {
    source,
    provider,
    baseUrl: settings.baseUrl ?? '',
    preset: presetOf(settings.provider, settings.baseUrl),
    model: settings.model ?? '',
    dailyCap: String(settings.dailyCap),
  };
}

function SettingsForm({ settings }: { settings: AssistantSettings }) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const install = settings.install.set ? settings.install : null;
  const initial = fieldsOf(settings);
  const [source, setSource] = useState<AssistantSource>(initial.source);
  const [provider, setProvider] = useState<AssistantProvider>(initial.provider);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [preset, setPreset] = useState<PresetId>(initial.preset);
  const [model, setModel] = useState(initial.model);
  const [apiKey, setApiKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [dailyCap, setDailyCap] = useState(initial.dailyCap);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [test, setTest] = useState<{
    result: TestAssistantResponse | 'too_many';
    named: boolean;
  } | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const keyFieldRef = useRef<HTMLInputElement>(null);
  const cancelRemoveRef = useRef<HTMLButtonElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  // Where focus goes once the control that a press draws is there.
  const focusNext = useRef<'key' | 'cancel' | 'remove' | null>(null);
  const setFocusNext = (target: 'key' | 'cancel' | 'remove') => {
    focusNext.current = target;
  };
  useEffect(() => {
    const next = focusNext.current;
    if (next === null) return;
    focusNext.current = null;
    const target =
      next === 'key'
        ? keyFieldRef.current
        : next === 'cancel'
          ? cancelRemoveRef.current
          : removeRef.current;
    target?.focus();
  });

  /**
   * After every save the form shows what was saved, and a typed key, Replace and Remove
   * are cleared, so a key typed for one address never goes with another. The form
   * is not drawn again from scratch, so the control that was used keeps focus.
   */
  const reset = (saved: AssistantSettings) => {
    const next = fieldsOf(saved);
    setSource(next.source);
    setProvider(next.provider);
    setBaseUrl(next.baseUrl);
    setPreset(next.preset);
    setModel(next.model);
    setDailyCap(next.dailyCap);
    setApiKey('');
    setReplacing(false);
    setRemoving(false);
  };

  const trimmedUrl = baseUrl.trim().replace(/\/+$/, '');
  const addressChanged = provider !== settings.provider || trimmedUrl !== (settings.baseUrl ?? '');
  const savedKeyHolds = settings.keySet && !addressChanged;
  const showKeyField =
    source === 'own' && settings.canStoreKey && (!savedKeyHolds || (replacing && !removing));
  const target =
    source === 'install' && install
      ? { host: install.host, kind: install.hostKind }
      : hostOfText(trimmedUrl);
  const isOn = settings.available;
  const otherHost = isOn && target !== null && target.host !== settings.onForHost;
  const hostChangedUnderUs =
    settings.onForHost !== null &&
    settings.effective !== null &&
    settings.onForHost !== settings.effective.host;

  const choosePreset = (id: PresetId) => {
    setPreset(id);
    const chosen = presets.find((entry) => entry.id === id);
    if (!chosen) return;
    setProvider(chosen.provider);
    setBaseUrl(chosen.baseUrl);
    setTest(null);
  };
  /** The API the base URL speaks: a preset sets it, and a person can change it. */
  const chooseAdapter = (value: AssistantProvider) => {
    setProvider(value);
    setPreset(presetOf(value, trimmedUrl === '' ? null : trimmedUrl));
    setTest(null);
  };

  const body = (on: boolean | undefined): UpdateAssistantSettingsRequest => {
    const cap = Number(dailyCap);
    const common = {
      ...(Number.isInteger(cap) && cap >= 1 && cap <= 10_000 ? { dailyCap: cap } : {}),
      ...(on === undefined ? {} : { on }),
    };
    if (source === 'install') return { source, ...common };
    return {
      source,
      provider,
      baseUrl: trimmedUrl === '' ? null : trimmedUrl,
      model: model.trim() === '' ? null : model.trim(),
      ...(showKeyField && apiKey.trim() !== ''
        ? { apiKey: apiKey.trim() }
        : removing
          ? { apiKey: null }
          : {}),
      ...common,
    };
  };

  const save = useMutation({
    mutationFn: (request: UpdateAssistantSettingsRequest) =>
      saveAssistantSettings(workspace.slug, request),
    onSuccess: (saved) => {
      setRefusal(null);
      reset(saved);
      queryClient.setQueryData(keys.assistantSettings(workspace.slug), saved);
      void queryClient.invalidateQueries({ queryKey: keys.assistant(workspace.slug) });
      toast(m.saved);
    },
    onError: (error) => setRefusal(errorMessage(error)),
  });

  const runTest = useMutation({
    mutationFn: () => {
      const request: TestAssistantRequest =
        source === 'install'
          ? { source: 'install' }
          : {
              source: 'own',
              provider,
              baseUrl: trimmedUrl,
              ...(model.trim() === '' ? {} : { model: model.trim() }),
              ...(apiKey.trim() === '' ? {} : { apiKey: apiKey.trim() }),
            };
      return testAssistant(workspace.slug, request);
    },
    onSuccess: (result) => {
      // Whether a model was typed when the test was pressed: without one the page lists
      // what the provider has, and says nothing of a model it does not list.
      setTest({ result, named: source === 'install' || model.trim() !== '' });
      if (result.ok) setModels(result.models);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 429) {
        setTest({ result: 'too_many', named: false });
      } else setRefusal(errorMessage(error));
    },
  });

  const pending = save.isPending;
  const presetChoices = presets.filter(
    (entry) => entry.id !== 'ollama' || settings.localAddressAllowed,
  );
  const sourceName = useId();
  const adapterName = useId();

  return (
    <form
      className="grid"
      onSubmit={(event) => {
        event.preventDefault();
        const on = isOn ? (otherHost ? true : undefined) : true;
        // An Anthropic provider with no key cannot be turned on; the page says why before
        // it asks the server, which says the same.
        const keyHolds = (savedKeyHolds && !removing) || (showKeyField && apiKey.trim() !== '');
        if (on === true && source === 'own' && provider === 'anthropic' && !keyHolds) {
          setRefusal(m.keyMissing);
          return;
        }
        save.mutate(body(on));
      }}
    >
      {hostChangedUnderUs && settings.effective ? (
        <p className="mb-4 flex items-start gap-2 rounded-lg border border-border-strong p-4">
          <TriangleAlertIcon
            className="mt-1 size-4 shrink-0 text-state-changes"
            aria-hidden="true"
          />
          {m.hostChanged(settings.effective.host)}
        </p>
      ) : null}

      <Section label={m.provider}>
        {install ? (
          <fieldset className="flex flex-wrap gap-2">
            <legend className="sr-only">{m.provider}</legend>
            {(['install', 'own'] as const).map((value) => (
              <label
                key={value}
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border px-3 max-sm:h-11',
                  source === value && 'border-primary font-semibold text-primary',
                )}
              >
                <input
                  type="radio"
                  name={sourceName}
                  value={value}
                  checked={source === value}
                  onChange={() => setSource(value)}
                />
                {value === 'install' ? m.sourceInstall : m.sourceOwn}
              </label>
            ))}
          </fieldset>
        ) : null}
        {source === 'install' && install ? (
          <p className="text-meta">
            <span className="font-mono">{install.provider}</span>
            {' · '}
            <span className="font-mono">{install.host}</span>
            {' · '}
            <span className="font-mono">{install.model}</span>
          </p>
        ) : (
          <div className="grid max-w-xl gap-4">
            <Field label={m.preset}>
              {(control) => (
                <NativeSelect
                  {...control}
                  value={preset}
                  className="w-full"
                  onChange={(event) => choosePreset(event.target.value as PresetId)}
                >
                  {presetChoices.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {m.presets[entry.id]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <fieldset className="grid gap-1.5">
              <legend className="mb-1.5 text-meta font-medium">{m.adapter}</legend>
              <div className="flex flex-wrap gap-2">
                {(['anthropic', 'openai-compatible'] as const).map((value) => (
                  <label
                    key={value}
                    className={cn(
                      'inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border px-3 max-sm:h-11',
                      provider === value && 'border-primary font-semibold text-primary',
                    )}
                  >
                    <input
                      type="radio"
                      name={adapterName}
                      value={value}
                      checked={provider === value}
                      onChange={() => chooseAdapter(value)}
                    />
                    {m.adapters[value]}
                  </label>
                ))}
              </div>
              <p className="text-meta text-muted-foreground">{m.adapterHint}</p>
            </fieldset>
            {!settings.localAddressAllowed ? (
              <p className="text-meta text-muted-foreground">
                {m.presetServerNote}
                <code className="font-mono">TURNKEEL_ASSISTANT_BASE_URL</code>.
              </p>
            ) : null}
            <Field label={m.baseUrl}>
              {(control) => (
                <Input
                  {...control}
                  className="font-mono"
                  value={baseUrl}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    setBaseUrl(event.target.value);
                    setPreset('other');
                    setTest(null);
                  }}
                />
              )}
            </Field>
            <Field label={m.model} hint={m.modelHint}>
              {(control) => (
                <Input
                  {...control}
                  className="font-mono"
                  value={model}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setModel(event.target.value)}
                />
              )}
            </Field>
            {models.length > 0 ? (
              // The names Test connection brought back, to pick from.
              <Field label={m.pickModel}>
                {(control) => (
                  <NativeSelect
                    {...control}
                    className="w-full font-mono"
                    value={models.includes(model.trim()) ? model.trim() : ''}
                    onChange={(event) => {
                      if (event.target.value !== '') setModel(event.target.value);
                    }}
                  >
                    <option value="">{m.pickModelNone}</option>
                    {models.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </Field>
            ) : null}
          </div>
        )}
      </Section>

      {source === 'own' ? (
        <Section label={m.key}>
          {!settings.canStoreKey ? (
            <p className="max-w-prose">
              {m.noSecretsKeyBefore}
              <code className="font-mono">TURNKEEL_SECRETS_KEY</code>
              {m.noSecretsKeyAfter}
            </p>
          ) : savedKeyHolds && removing ? (
            // Remove takes effect when the form is saved, and can be taken back.
            <div className="flex flex-wrap items-center gap-2">
              <span>{m.keyGoesOnSave}</span>
              <Button
                ref={cancelRemoveRef}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setRemoving(false);
                  setFocusNext('remove');
                }}
              >
                {m.cancel}
              </Button>
            </div>
          ) : showKeyField ? (
            <div className="grid max-w-xl gap-1.5">
              <Field label={m.keyLabel}>
                {(control) => (
                  <Input
                    {...control}
                    ref={keyFieldRef}
                    type="password"
                    autoComplete="off"
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                )}
              </Field>
              {settings.keySet && addressChanged ? (
                <p className="text-meta text-muted-foreground">{m.keyForOtherAddress}</p>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span>{m.keySaved}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setReplacing(true);
                  setFocusNext('key');
                }}
              >
                {m.replace}
              </Button>
              <Button
                ref={removeRef}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setRemoving(true);
                  setFocusNext('cancel');
                }}
              >
                {m.remove}
              </Button>
            </div>
          )}
        </Section>
      ) : null}

      <Section label={m.testConnection}>
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={runTest.isPending || (source === 'own' && trimmedUrl === '')}
            onClick={() => runTest.mutate()}
          >
            {runTest.isPending ? (
              <LoaderCircleIcon
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : null}
            {runTest.isPending ? m.testing : m.testConnection}
          </Button>
        </div>
        <p role="status" className="text-meta">
          {test ? <TestLine result={test.result} named={test.named} /> : null}
        </p>
      </Section>

      <Section label={m.whereTextGoes}>
        <p className="max-w-prose text-lead">
          {target === null ? (
            <span className="text-muted-foreground">{m.nothingYet}</span>
          ) : target.kind === 'this_machine' ? (
            m.thisMachine
          ) : target.kind === 'private' ? (
            <>
              {m.privateNetworkBefore}
              <span className="font-mono">{target.host}</span>
              {m.privateNetworkAfter}
            </>
          ) : (
            <>
              {m.sentToBefore}
              <span className="font-mono">{target.host}</span>
              {m.sentToAfter}
            </>
          )}
        </p>
      </Section>

      <Section label={m.dailyCap}>
        <div className="flex flex-wrap items-end gap-3">
          <Field label={m.dailyCap} labelClassName="sr-only">
            {(control) => (
              <Input
                {...control}
                type="number"
                min={1}
                max={10_000}
                className="w-32 tabular-nums"
                value={dailyCap}
                onChange={(event) => setDailyCap(event.target.value)}
              />
            )}
          </Field>
          <span className="pb-1 text-muted-foreground tabular-nums">
            {m.used(settings.usedToday, settings.capInEffect)}
          </span>
        </div>
        {source === 'install' && install ? (
          <div className="grid gap-1 text-meta text-muted-foreground">
            {install.dailyCap < Number(dailyCap) ? <p>{m.serverAllows(install.dailyCap)}</p> : null}
            <p>{m.sharedCap}</p>
          </div>
        ) : null}
      </Section>

      <Section label={m.whatItDoes}>
        <ul className="list-disc pl-5">
          {settings.features.map((feature) => (
            <li key={feature}>{m.features[feature] ?? feature}</li>
          ))}
        </ul>
        <p className="text-muted-foreground">{m.cannot}</p>
      </Section>

      <div className="grid gap-3 border-t pt-5">
        {refusal ? (
          <p role="alert" className="flex items-start gap-1.5 text-state-failed">
            <CircleXIcon className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
            {refusal}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2 max-sm:flex-col-reverse max-sm:[&>button]:h-11 max-sm:[&>button]:w-full">
          <Button type="submit" disabled={pending}>
            {!isOn ? m.turnOn : otherHost && target ? m.saveAndTurnOn(target.host) : m.save}
          </Button>
          {isOn ? (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => save.mutate({ on: false })}
            >
              {m.turnOff}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => save.mutate(body(undefined))}
            >
              {m.saveWithoutTurningOn}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}

function TestLine({
  result,
  named,
}: {
  result: TestAssistantResponse | 'too_many';
  /** A model was typed when the test was pressed. */
  named: boolean;
}) {
  const tag = (icon: ReactNode, word: string, tone: string) => (
    <span className={cn('mr-1.5 inline-flex items-center gap-1 font-medium', tone)}>
      {icon}
      {word}
    </span>
  );
  if (result === 'too_many') {
    return (
      <>
        {tag(
          <CircleXIcon className="size-3.5" aria-hidden="true" />,
          m.failed,
          'text-state-failed',
        )}
        {m.failure.tooManyTests}
      </>
    );
  }
  if (result.ok && !named) {
    return (
      <>
        {tag(<CheckIcon className="size-3.5" aria-hidden="true" />, m.passed, 'text-state-passed')}
        {m.listsModels(result.models.length)}
      </>
    );
  }
  if (result.ok) {
    return result.modelListed ? (
      <>
        {tag(<CheckIcon className="size-3.5" aria-hidden="true" />, m.passed, 'text-state-passed')}
        {m.listsModel}
      </>
    ) : (
      <>
        {tag(
          <TriangleAlertIcon className="size-3.5" aria-hidden="true" />,
          m.needsChanges,
          'text-state-changes',
        )}
        {m.doesNotListModel}
      </>
    );
  }
  return (
    <>
      {tag(<CircleXIcon className="size-3.5" aria-hidden="true" />, m.failed, 'text-state-failed')}
      {result.kind === 'timed_out' ? m.failure.timedOut : m.failure.refused}
      {result.status === undefined ? null : (
        <span className="ml-1.5 font-mono">{m.status(result.status)}</span>
      )}
    </>
  );
}
