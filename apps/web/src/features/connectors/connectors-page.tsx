import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  installNameSchema,
  type ConnectorField,
  type ConnectorInfo,
  type ConnectorInstall,
  type ConnectorScheduleValue,
  type Project,
  type TestInstallResponse,
} from '@turnkeel/protocol';
import { useId, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Field, FormError, Notice } from '@/components/form';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import {
  connectorsQuery,
  createInstall,
  installsQuery,
  removeInstall,
  runInstall,
  testInstall,
  updateInstall,
} from '@/lib/connectors';
import { formatDateTime } from '@/lib/dates';
import { keys, projectsQuery } from '@/lib/queries';
import { useReturnFocus } from '@/lib/return-focus';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';

const schedules: readonly ConnectorScheduleValue[] = ['hourly', 'daily', 'none'];

/** Copies text, and says whether it could. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Connectors, for an Owner or Admin: every install of the workspace with its
 * connector, project, schedule, when it last ran, when it last ran without an error and
 * its last error in full; Add, Edit, Disable, Remove and Run now. A secret is never shown
 * again: a read says only which are set. Each `manual` install is listed and cannot be
 * removed.
 */
export function ConnectorsPage() {
  const workspace = useWorkspace();
  const mayRead = workspace.abilities.readConnectors;
  const installs = useQuery({ ...installsQuery(workspace.slug), enabled: mayRead });
  const connectors = useQuery({ ...connectorsQuery, enabled: mayRead });
  const projects = useQuery({ ...projectsQuery(workspace.slug), enabled: mayRead });
  const [adding, setAdding] = useState(false);

  if (!mayRead) {
    return (
      <section>
        <PageHeader title={messages.connectors.title} />
        <EmptyState title={messages.errors.forbiddenTitle}>
          {messages.connectors.readOnly}
        </EmptyState>
      </section>
    );
  }
  const byName = new Map((connectors.data?.items ?? []).map((one) => [one.name, one]));
  const projectList = projects.data ?? [];
  const groups: { label: string; items: ConnectorInstall[] }[] = [];
  if (installs.data) {
    const ofWorkspace = installs.data.items.filter((one) => one.projectId === null);
    if (ofWorkspace.length > 0)
      groups.push({ label: messages.connectors.workspace, items: ofWorkspace });
    for (const project of projectList) {
      const items = installs.data.items.filter((one) => one.projectId === project.id);
      if (items.length > 0) groups.push({ label: project.name, items });
    }
  }
  const manage = workspace.abilities.manageConnectors;
  return (
    <section>
      <PageHeader
        title={messages.connectors.title}
        intro={messages.connectors.intro}
        actions={
          manage ? (
            <Button onClick={() => setAdding(true)}>
              <PlusIcon aria-hidden="true" />
              {messages.connectors.add}
            </Button>
          ) : null
        }
      />
      {installs.data && !installs.data.canStoreSecrets ? (
        <Notice className="mb-6">{messages.connectors.noSecretsKey}</Notice>
      ) : null}
      {installs.isPending ? (
        <LoadingState />
      ) : installs.isError ? (
        <ErrorState
          what={messages.connectors.what}
          error={installs.error}
          onRetry={() => void installs.refetch()}
        />
      ) : groups.length === 0 ? (
        <EmptyState title={messages.connectors.emptyTitle} />
      ) : (
        groups.map((group) => (
          <section key={group.label} className="mb-8">
            <h2 className="border-b pb-1.5 text-line font-semibold text-foreground-soft">
              {group.label}
            </h2>
            <ul>
              {group.items.map((install) => (
                <InstallEntry
                  key={install.id}
                  install={install}
                  connector={byName.get(install.connector)}
                  manage={manage}
                />
              ))}
            </ul>
          </section>
        ))
      )}
      {adding ? (
        <InstallDialog
          connectors={(connectors.data?.items ?? []).filter((one) => !one.builtIn)}
          projects={projectList}
          canStoreSecrets={installs.data?.canStoreSecrets ?? false}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </section>
  );
}

function InstallEntry({
  install,
  connector,
  manage,
}: {
  install: ConnectorInstall;
  connector: ConnectorInfo | undefined;
  manage: boolean;
}) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [ran, setRan] = useState<string | null>(null);
  const [tested, setTested] = useState<TestInstallResponse | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: keys.connectors(workspace.slug) });
    void queryClient.invalidateQueries({ queryKey: keys.launch(workspace.slug) });
  };
  const toggle = useMutation({
    mutationFn: () => updateInstall(install.id, { disabled: install.disabledAt === null }),
    onSuccess: (saved) =>
      toast.success(
        saved.disabledAt === null
          ? messages.connectors.enabled(saved.name)
          : messages.connectors.disabled(saved.name),
      ),
    onError: (error) => toastFailure(errorMessage(error)),
    onSettled: refresh,
  });
  const run = useMutation({
    mutationFn: () => runInstall(install.id),
    onSuccess: (answer) =>
      setRan(
        answer.ok
          ? messages.connectors.ran(answer.checks, answer.statesSet)
          : messages.connectors.ranWithError,
      ),
    onError: (error) => toastFailure(errorMessage(error)),
    onSettled: refresh,
  });
  // Test connection reads the vendor once or twice and stores nothing.
  const test = useMutation({
    mutationFn: () => testInstall(install.id),
    onMutate: () => setTested(null),
    onSuccess: (answer) => setTested(answer),
    onError: (error) => toastFailure(errorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: () => removeInstall(install.id),
    onSuccess: () => {
      toast.success(messages.connectors.removed(install.name));
      setRemoving(false);
    },
    onError: (error) => toastFailure(errorMessage(error)),
    onSettled: refresh,
  });
  const webhook =
    install.webhookPath === null ? null : `${window.location.origin}${install.webhookPath}`;
  const times = (value: string | null) =>
    value === null ? messages.connectors.never : formatDateTime(value);
  return (
    <li className="grid gap-2 border-b py-4" data-install={install.name}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-line font-medium">
          {connector?.title ?? install.connector}
          <span className="font-mono text-meta font-normal text-muted-foreground">
            {install.name}
          </span>
          {install.disabledAt !== null ? <Badge>{messages.connectors.disabledTag}</Badge> : null}
          {install.builtIn ? (
            <Badge>{messages.connectors.builtInTag(install.projectId === null)}</Badge>
          ) : null}
        </h3>
        {manage ? (
          <div
            className="flex flex-wrap gap-2"
            aria-label={messages.connectors.actionsLabel(install.name)}
            role="group"
          >
            {!install.builtIn ? (
              <>
                <Button variant="outline" onClick={() => setEditing(true)}>
                  {messages.connectors.edit}
                </Button>
                <Button
                  variant="outline"
                  pending={toggle.isPending}
                  onClick={() => toggle.mutate()}
                >
                  {install.disabledAt === null
                    ? messages.connectors.disable
                    : messages.connectors.enable}
                </Button>
                {install.disabledAt === null &&
                (connector?.polls || (connector?.checks.length ?? 0) > 0) ? (
                  <Button variant="outline" pending={run.isPending} onClick={() => run.mutate()}>
                    {messages.connectors.runNow}
                  </Button>
                ) : null}
                {install.disabledAt === null && connector?.tests ? (
                  <Button variant="outline" pending={test.isPending} onClick={() => test.mutate()}>
                    {messages.connectors.testConnection}
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => setRemoving(true)}>
                  {messages.connectors.remove}
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      {connector ? (
        <p className="max-w-prose text-meta text-muted-foreground">{connector.description}</p>
      ) : null}
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-0.5 text-meta max-sm:grid-cols-1">
        <dt className="text-muted-foreground">{messages.connectors.scheduleLabel}</dt>
        <dd>{messages.connectors.schedule(install.schedule)}</dd>
        <dt className="text-muted-foreground">{messages.connectors.lastRan}</dt>
        <dd>{times(install.lastRunAt)}</dd>
        <dt className="text-muted-foreground">{messages.connectors.lastOk}</dt>
        <dd>{times(install.lastOkAt)}</dd>
        {install.lastError !== null ? (
          <>
            <dt className="text-muted-foreground">{messages.connectors.lastError}</dt>
            <dd className="break-words text-state-failed">{install.lastError}</dd>
          </>
        ) : null}
      </dl>
      {ran ? (
        <p role="status" className="text-meta text-foreground-soft">
          {ran}
        </p>
      ) : null}
      {tested ? (
        <p role="status" className="text-meta text-foreground-soft" data-test-result>
          <span
            className={
              tested.ok
                ? 'mr-1.5 inline-flex items-center gap-1 font-medium text-state-passed'
                : 'mr-1.5 inline-flex items-center gap-1 font-medium text-state-failed'
            }
          >
            {tested.ok ? (
              <CheckIcon className="size-3.5" aria-hidden="true" />
            ) : (
              <CircleXIcon className="size-3.5" aria-hidden="true" />
            )}
            {tested.ok ? messages.connectors.testPassed : messages.connectors.testFailed}
          </span>
          {tested.message}
        </p>
      ) : null}
      {connector ? (
        <p className="text-meta text-muted-foreground">
          {connector.live ? messages.connectors.live : messages.connectors.fixturesOnly}
        </p>
      ) : null}
      {webhook ? (
        <div className="grid gap-1">
          <p className="text-meta text-muted-foreground">{messages.connectors.webhookUrl}</p>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <code className="min-w-0 rounded-md border bg-muted px-2 py-1 font-mono text-meta break-all">
              {webhook}
            </code>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void copyText(webhook).then((ok) =>
                  ok
                    ? toast.success(messages.connectors.urlCopied)
                    : toastFailure(messages.launch.copyFailed),
                )
              }
            >
              <CopyIcon aria-hidden="true" />
              {messages.connectors.copyUrl}
            </Button>
          </div>
          <p className="text-meta text-muted-foreground">{messages.connectors.webhookNote}</p>
        </div>
      ) : null}
      {connector ? (
        <details className="text-meta">
          <summary className="w-fit cursor-pointer text-foreground-soft">
            {messages.connectors.readme}
          </summary>
          <pre className="mt-2 max-h-96 overflow-auto rounded-md border bg-muted p-3 font-sans text-meta whitespace-pre-wrap">
            {connector.readme}
          </pre>
        </details>
      ) : null}
      {editing && connector ? (
        <InstallDialog
          connectors={[connector]}
          projects={[]}
          canStoreSecrets
          install={install}
          onClose={() => setEditing(false)}
        />
      ) : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={messages.connectors.removeTitle(install.name)}
        confirmLabel={messages.connectors.remove}
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
      >
        {messages.connectors.removeBody}
      </ConfirmDialog>
    </li>
  );
}

/** One field of the settings or the secrets, as the manifest describes it. */
function ManifestField({
  field,
  value,
  onChange,
  secret,
  saved,
}: {
  field: ConnectorField;
  value: string;
  onChange: (value: string) => void;
  secret: boolean;
  /** For a secret that is set: the field is left empty and keeps the saved value. */
  saved: boolean;
}) {
  return (
    <Field
      label={field.label}
      hint={
        saved
          ? `${messages.connectors.secretSaved} ${messages.connectors.keepSecret}.`
          : (field.help ?? undefined)
      }
      optional={field.optional}
    >
      {(control) =>
        field.kind === 'select' ? (
          <NativeSelect
            {...control}
            className="w-full"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          >
            {field.optional ? (
              <NativeSelectOption value="">{messages.common.none}</NativeSelectOption>
            ) : null}
            {field.options.map((option) => (
              <NativeSelectOption key={option} value={option}>
                {option}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : field.kind === 'textarea' ? (
          <Textarea
            {...control}
            value={value}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            rows={4}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <Input
            {...control}
            type={secret ? 'password' : 'text'}
            autoComplete={secret ? 'new-password' : 'off'}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        )
      }
    </Field>
  );
}

/**
 * Add, or Edit an install: the connector, the name, the project, the
 * settings and the secrets its manifest declares, and the schedule. A secret field is
 * never filled in: on Edit, one left empty keeps the saved value.
 */
function InstallDialog({
  connectors,
  projects,
  canStoreSecrets,
  install,
  onClose,
}: {
  connectors: readonly ConnectorInfo[];
  projects: readonly Project[];
  canStoreSecrets: boolean;
  install?: ConnectorInstall;
  onClose: () => void;
}) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const focus = useReturnFocus();
  const formId = useId();
  const [connectorName, setConnectorName] = useState(
    install?.connector ?? connectors[0]?.name ?? '',
  );
  const connector = connectors.find((one) => one.name === connectorName);
  const [name, setName] = useState(install?.name ?? 'main');
  const [project, setProject] = useState<string>(projects[0]?.key ?? '');
  const [settings, setSettings] = useState<Record<string, string>>(install?.settings ?? {});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [schedule, setSchedule] = useState<ConnectorScheduleValue>(
    install?.schedule ?? connector?.schedule ?? 'hourly',
  );
  const [nameError, setNameError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const filled = Object.fromEntries(
        Object.entries(settings).filter(([, value]) => value !== ''),
      );
      const given = Object.fromEntries(Object.entries(secrets).filter(([, value]) => value !== ''));
      return install
        ? updateInstall(install.id, {
            name,
            schedule,
            settings: filled,
            ...(Object.keys(given).length > 0 ? { secrets: given } : {}),
          })
        : createInstall(workspace.slug, {
            connector: connectorName,
            name,
            project: project === '' ? null : project,
            settings: filled,
            secrets: given,
            schedule,
          });
    },
    onSuccess: (saved) => {
      toast.success(
        install ? messages.connectors.saved(saved.name) : messages.connectors.installed(saved.name),
      );
      void queryClient.invalidateQueries({ queryKey: keys.connectors(workspace.slug) });
      void queryClient.invalidateQueries({ queryKey: keys.launch(workspace.slug) });
      onClose();
    },
    onError: (error) => setFormError(errorMessage(error)),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!installNameSchema.safeParse(name).success) {
      setNameError(messages.connectors.nameHint);
      return;
    }
    setNameError(undefined);
    save.mutate();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-h-[90dvh] sm:max-w-lg sm:overflow-y-auto" {...focus}>
        <form id={formId} onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>
              {install ? messages.connectors.editTitle(install.name) : messages.connectors.addTitle}
            </DialogTitle>
            <DialogDescription>{messages.connectors.addIntro}</DialogDescription>
          </DialogHeader>
          {connectors.length === 0 ? (
            <p className="text-muted-foreground">{messages.connectors.noneToAdd}</p>
          ) : (
            <>
              {install ? null : (
                <Field label={messages.connectors.connectorLabel}>
                  {(control) => (
                    <NativeSelect
                      {...control}
                      className="w-full"
                      value={connectorName}
                      onChange={(event) => {
                        const next = connectors.find((one) => one.name === event.target.value);
                        setConnectorName(event.target.value);
                        setSettings({});
                        setSecrets({});
                        if (next) setSchedule(next.schedule);
                      }}
                    >
                      {connectors.map((one) => (
                        <NativeSelectOption key={one.name} value={one.name}>
                          {one.title}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  )}
                </Field>
              )}
              <Field
                label={messages.connectors.nameLabel}
                hint={messages.connectors.nameHint}
                error={nameError}
              >
                {(control) => (
                  <Input
                    {...control}
                    className="font-mono"
                    autoComplete="off"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                )}
              </Field>
              {install ? null : (
                <Field label={messages.connectors.projectLabel}>
                  {(control) => (
                    <NativeSelect
                      {...control}
                      className="w-full"
                      value={project}
                      onChange={(event) => setProject(event.target.value)}
                    >
                      {projects.map((one) => (
                        <NativeSelectOption key={one.id} value={one.key}>
                          {one.name}
                        </NativeSelectOption>
                      ))}
                      <NativeSelectOption value="">
                        {messages.connectors.workspace}
                      </NativeSelectOption>
                    </NativeSelect>
                  )}
                </Field>
              )}
              {connector && connector.settings.length > 0 ? (
                <fieldset className="grid gap-3">
                  <legend className="mb-1 section-label">
                    {messages.connectors.settingsHeading}
                  </legend>
                  {connector.settings.map((field) => (
                    <ManifestField
                      key={field.name}
                      field={field}
                      secret={false}
                      saved={false}
                      value={settings[field.name] ?? ''}
                      onChange={(value) =>
                        setSettings((current) => ({ ...current, [field.name]: value }))
                      }
                    />
                  ))}
                </fieldset>
              ) : null}
              {connector && connector.secrets.length > 0 ? (
                <fieldset className="grid gap-3">
                  <legend className="mb-1 section-label">
                    {messages.connectors.secretsHeading}
                  </legend>
                  {!canStoreSecrets ? (
                    <Notice>{messages.connectors.noSecretsKey}</Notice>
                  ) : (
                    <p className="text-meta text-muted-foreground">
                      {messages.connectors.secretsNote}
                    </p>
                  )}
                  {connector.secrets.map((field) => (
                    <ManifestField
                      key={field.name}
                      field={field}
                      secret
                      saved={install?.secretsSet.includes(field.name) ?? false}
                      value={secrets[field.name] ?? ''}
                      onChange={(value) =>
                        setSecrets((current) => ({ ...current, [field.name]: value }))
                      }
                    />
                  ))}
                </fieldset>
              ) : null}
              <Field label={messages.connectors.scheduleLabel}>
                {(control) => (
                  <NativeSelect
                    {...control}
                    className="w-full"
                    value={schedule}
                    onChange={(event) => setSchedule(event.target.value as ConnectorScheduleValue)}
                  >
                    {schedules.map((one) => (
                      <NativeSelectOption key={one} value={one}>
                        {messages.connectors.schedule(one)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                )}
              </Field>
            </>
          )}
          <FormError message={formError} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {messages.common.cancel}
            </Button>
            {connectors.length > 0 ? (
              <Button type="submit" pending={save.isPending}>
                {install ? messages.connectors.save : messages.connectors.install}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
