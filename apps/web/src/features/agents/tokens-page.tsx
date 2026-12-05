import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  agentKinds,
  agentNameSchema,
  mcpClientConfig,
  optInScopes,
  isStandardPreset,
  presetOf,
  standardPresets,
  standardScopes,
  tokenPresetScopes,
  tokenPresets,
  type AgentKind,
  type AgentScope,
  type AgentToken,
  type AgentWithTokens,
  type CreateTokenResponse,
  type OptInScope,
  type Project,
  type StandardPreset,
  type TokenPreset,
  type WorkspacePerson,
} from '@turnkeel/protocol';
import { CopyIcon, PlusIcon } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Field, FormError } from '@/components/form';
import { EmptyState, ErrorState, LoadingState, PageHeader } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { useSession, useWorkspace } from '@/features/session/session';
import {
  agentKeys,
  agentsQuery,
  createAgent,
  createToken,
  expiryOf,
  revokeToken,
  updateTokenScopes,
  updateAgent,
} from '@/lib/agents';
import { errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/dates';
import { membersQuery, projectsQuery } from '@/lib/queries';
import { useReturnFocus } from '@/lib/return-focus';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';

const nameOfPerson = (person: WorkspacePerson) => person.user.name || person.user.email;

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
 * Agents and tokens, for an Owner or Admin: each agent with its owner, its
 * tokens, scopes, projects, expiry and last use; Create, Revoke and Copy MCP config; and
 * the owner of an agent, which they can change. A new token is shown once, on its own.
 * The configuration it copies names `TURNKEEL_TOKEN` and never holds the token.
 */
export function TokensPage() {
  const workspace = useWorkspace();
  const mayRead = workspace.abilities.readAgents;
  const agents = useQuery({ ...agentsQuery(workspace.slug), enabled: mayRead });
  const members = useQuery({ ...membersQuery(workspace.slug), enabled: mayRead });
  const projects = useQuery({ ...projectsQuery(workspace.slug), enabled: mayRead });
  const [creating, setCreating] = useState(false);

  if (!mayRead) {
    return (
      <section>
        <PageHeader title={messages.tokens.title} />
        <EmptyState title={messages.errors.forbiddenTitle}>{messages.tokens.readOnly}</EmptyState>
      </section>
    );
  }

  const copyConfig = async () => {
    if (await copyText(mcpClientConfig(window.location.origin)))
      toast.success(messages.tokens.configCopied);
  };

  return (
    <section>
      <PageHeader
        title={messages.tokens.title}
        intro={messages.tokens.intro}
        actions={
          <>
            <Button variant="outline" onClick={() => void copyConfig()}>
              <CopyIcon aria-hidden="true" />
              {messages.tokens.copyConfig}
            </Button>
            <Button onClick={() => setCreating(true)}>
              <PlusIcon aria-hidden="true" />
              {messages.tokens.newAgent}
            </Button>
          </>
        }
      />
      {agents.isPending ? (
        <LoadingState />
      ) : agents.isError ? (
        <ErrorState
          what={messages.tokens.what}
          error={agents.error}
          onRetry={() => void agents.refetch()}
        />
      ) : agents.data.length === 0 ? (
        <EmptyState title={messages.tokens.empty}>{messages.tokens.emptyBody}</EmptyState>
      ) : (
        <ul className="border-t">
          {agents.data.map((entry) => (
            <AgentEntry
              key={entry.agent.id}
              entry={entry}
              people={members.data ?? []}
              projects={projects.data ?? []}
            />
          ))}
        </ul>
      )}
      <NewAgentDialog open={creating} onOpenChange={setCreating} people={members.data ?? []} />
    </section>
  );
}

function tokenState(token: AgentToken): string {
  if (token.revokedAt) return messages.tokens.revoked(formatDateTime(token.revokedAt));
  if (token.expiresAt && new Date(token.expiresAt).getTime() < Date.now())
    return messages.tokens.expired;
  return token.expiresAt
    ? messages.tokens.expires(formatDateTime(token.expiresAt))
    : messages.tokens.noExpiry;
}

/** A token that is not revoked and not expired: only such a token's scopes change. */
function tokenWorks(token: AgentToken): boolean {
  if (token.revokedAt) return false;
  return !(token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now());
}

function AgentEntry({
  entry,
  people,
  projects,
}: {
  entry: AgentWithTokens;
  people: readonly WorkspacePerson[];
  projects: readonly Project[];
}) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const { agent, tokens } = entry;
  const [newToken, setNewToken] = useState(false);
  const [revoking, setRevoking] = useState<AgentToken | null>(null);
  const [rescoping, setRescoping] = useState<AgentToken | null>(null);
  // R83: only an Owner changes the scopes of a token that works.
  const mayRescope = workspace.entry.role === 'owner' && agent.disabledAt === null;
  const owners = people.filter((person) => person.member !== null);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: agentKeys.agents(workspace.slug) });

  const owner = useMutation({
    mutationFn: (ownerUserId: string) => updateAgent(agent.id, { ownerUserId }),
    onSuccess: async () => {
      toast.success(messages.tokens.ownerChanged(agent.name));
      await refresh();
    },
    onError: (error) => toastFailure(errorMessage(error)),
  });
  const revoke = useMutation({
    mutationFn: (token: AgentToken) => revokeToken(token.id),
    onSuccess: async (token) => {
      setRevoking(null);
      toast.success(messages.tokens.revokedToast(token.name));
      await refresh();
    },
    onError: (error) => {
      setRevoking(null);
      toastFailure(errorMessage(error));
    },
  });
  const projectName = (id: string) =>
    projects.find((project) => project.id === id)?.key ?? id.slice(0, 8);

  return (
    <li className="grid gap-3 border-b py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
          <h2 className="font-mono text-line font-medium">{agent.name}</h2>
          <span className="text-meta text-muted-foreground">
            {messages.agents.kindName(agent.kind)}
          </span>
          {agent.disabledAt ? <Badge variant="neutral">{messages.tokens.disabled}</Badge> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Field label={messages.tokens.ownerLabel} className="min-w-48" labelClassName="sr-only">
            {(control) => (
              <NativeSelect
                {...control}
                value={agent.ownerUserId}
                disabled={owner.isPending || owners.length === 0}
                onChange={(event) => owner.mutate(event.target.value)}
              >
                {owners.length === 0 ? (
                  <NativeSelectOption value={agent.ownerUserId}>
                    {agent.ownerUserId}
                  </NativeSelectOption>
                ) : null}
                {owners.map((person) => (
                  <NativeSelectOption key={person.user.id} value={person.user.id}>
                    {messages.tokens.owner(nameOfPerson(person))}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </Field>
          {agent.disabledAt ? null : (
            <Button
              variant="outline"
              aria-label={messages.tokens.newTokenLabel(agent.name)}
              onClick={() => setNewToken(true)}
            >
              {messages.tokens.newToken}
            </Button>
          )}
        </div>
      </div>
      {tokens.length === 0 ? (
        <p className="text-meta text-muted-foreground">{messages.tokens.noTokens}</p>
      ) : (
        <ul className="border-t" aria-label={messages.tokens.tokensOf(agent.name)}>
          {tokens.map((token) => (
            <li
              key={token.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 border-b py-2.5 last:border-b-0"
            >
              <p className="min-w-0 truncate">
                <span className="font-medium">{token.name}</span>{' '}
                <span className="font-mono text-meta text-muted-foreground">
                  {messages.tokens.tokenLine(token.prefix)}
                </span>
              </p>
              <div className="row-span-3 flex justify-end">
                {token.revokedAt ? null : (
                  <Button
                    variant="outline"
                    aria-label={messages.tokens.revokeLabel(token.name)}
                    onClick={() => setRevoking(token)}
                  >
                    {messages.tokens.revoke}
                  </Button>
                )}
              </div>
              <p className="text-meta text-muted-foreground">
                {/* The preset the token follows, or Custom. */}
                <span className="font-medium text-foreground-soft" data-token-preset={token.id}>
                  {messages.tokens.tokenPreset(token.preset, extrasOf(token))}
                </span>{' '}
                · {messages.tokens.scopesOf(token.scopes)} ·{' '}
                {messages.tokens.projectsOf(token.projectIds.map(projectName))}
                {token.workspaceWide ? ` · ${messages.tokens.workspaceWide}` : ''}
              </p>
              <p className="text-small text-muted-foreground">
                {tokenState(token)} ·{' '}
                {token.lastUsedAt
                  ? messages.tokens.lastUsed(formatDateTime(token.lastUsedAt))
                  : messages.tokens.neverUsed}
              </p>
              {mayRescope && tokenWorks(token) ? (
                <div className="col-span-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={messages.tokens.changeScopesLabel(token.name)}
                    onClick={() => setRescoping(token)}
                  >
                    {messages.tokens.changeScopes}
                  </Button>
                </div>
              ) : null}
              {tokenWorks(token) && agent.disabledAt === null ? (
                <TokenOnWord token={token} onSaved={refresh} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {rescoping ? (
        <ChangeScopesDialog
          token={rescoping}
          onClose={() => setRescoping(null)}
          onSaved={refresh}
        />
      ) : null}
      {newToken ? (
        <NewTokenDialog
          agentId={agent.id}
          agentName={agent.name}
          projects={projects}
          onClose={() => setNewToken(false)}
        />
      ) : null}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={revoking ? messages.tokens.revokeTitle(revoking.name) : ''}
        confirmLabel={messages.tokens.revoke}
        pending={revoke.isPending}
        onConfirm={() => {
          if (revoking) revoke.mutate(revoking);
        }}
      >
        {messages.tokens.revokeBody}
      </ConfirmDialog>
    </li>
  );
}

function NewAgentDialog({
  open,
  onOpenChange,
  people,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  people: readonly WorkspacePerson[];
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const focus = useReturnFocus();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<AgentKind>('claude-code');
  const [ownerUserId, setOwner] = useState(me.user.id);
  const [nameError, setNameError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => createAgent(workspace.slug, { name, kind, ownerUserId }),
    onSuccess: async (agent) => {
      toast.success(messages.tokens.created(agent.name));
      await queryClient.invalidateQueries({ queryKey: agentKeys.agents(workspace.slug) });
      setName('');
      onOpenChange(false);
    },
    onError: (error) => setFormError(errorMessage(error)),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!agentNameSchema.safeParse(name).success) {
      setNameError(messages.tokens.nameHint);
      return;
    }
    setNameError(undefined);
    create.mutate();
  };
  const owners = people.filter((person) => person.member !== null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" {...focus}>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{messages.tokens.newAgentTitle}</DialogTitle>
            <DialogDescription>{messages.tokens.newAgentIntro}</DialogDescription>
          </DialogHeader>
          <Field
            label={messages.tokens.nameLabel}
            hint={messages.tokens.nameHint}
            error={nameError}
          >
            {(control) => (
              <Input
                {...control}
                name="name"
                className="font-mono"
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field label={messages.tokens.kindLabel}>
            {(control) => (
              <NativeSelect
                {...control}
                name="kind"
                className="w-full"
                value={kind}
                onChange={(event) => setKind(event.target.value as AgentKind)}
              >
                {agentKinds.map((option) => (
                  <NativeSelectOption key={option} value={option}>
                    {messages.agents.kindName(option)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label={messages.tokens.ownerLabel} hint={messages.tokens.ownerHint}>
            {(control) => (
              <NativeSelect
                {...control}
                name="owner"
                className="w-full"
                value={ownerUserId}
                onChange={(event) => setOwner(event.target.value)}
              >
                {owners.length === 0 ? (
                  <NativeSelectOption value={me.user.id}>{me.user.name}</NativeSelectOption>
                ) : null}
                {owners.map((person) => (
                  <NativeSelectOption key={person.user.id} value={person.user.id}>
                    {nameOfPerson(person)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </Field>
          <FormError message={formError} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={create.isPending}>
              {messages.tokens.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NewTokenDialog({
  agentId,
  agentName,
  projects,
  onClose,
}: {
  agentId: string;
  agentName: string;
  projects: readonly Project[];
  onClose: () => void;
}) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const focus = useReturnFocus();
  const [name, setName] = useState('');
  const [projectIds, setProjectIds] = useState<string[]>(
    projects.length === 1 ? [projects[0]?.id ?? ''] : [],
  );
  const [workspaceWide, setWorkspaceWide] = useState(false);
  const [expires, setExpires] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [made, setMade] = useState<CreateTokenResponse | null>(null);
  const create = useMutation({
    mutationFn: () =>
      createToken(agentId, {
        name,
        scopes,
        // A token made with Reporter or Builder follows it; Operator and a list of
        // your own follow none.
        ...(followed === null ? {} : { preset: followed }),
        projectIds,
        workspaceWide,
        ...(expires ? { expiresAt: expiryOf(expires) } : {}),
        ...(scopes.includes('spend:commit')
          ? { spendCap: { amount: capAmountOf(spendCap) ?? 0, currency } }
          : {}),
      }),
    onSuccess: async (answer) => {
      setMade(answer);
      await queryClient.invalidateQueries({ queryKey: agentKeys.agents(workspace.slug) });
    },
    onError: (error) => setFormError(errorMessage(error)),
  });
  const toggle = <T,>(list: T[], value: T, on: boolean) =>
    on ? [...list, value] : list.filter((one) => one !== value);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (scopes.length === 0) return setFormError(messages.tokens.pickScope);
    if (projectIds.length === 0) return setFormError(messages.tokens.pickProject);
    if (scopes.includes('spend:commit') && capAmountOf(spendCap) === null) {
      return setFormError(messages.tokens.spendCapNeeded);
    }
    create.mutate();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      {/* With eleven switches under "Acts on your word" the form is taller than a laptop's
          window: the dialog scrolls inside it. */}
      <DialogContent
        className="sm:max-h-[calc(100dvh-2rem)] sm:max-w-lg sm:overflow-y-auto"
        {...focus}
      >
        {made ? (
          <div className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{messages.tokens.shownOnceTitle}</DialogTitle>
              <DialogDescription>{messages.tokens.shownOnce}</DialogDescription>
            </DialogHeader>
            <Input
              readOnly
              value={made.value}
              className="font-mono"
              aria-label={messages.tokens.shownOnceTitle}
              onFocus={(event) => event.target.select()}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  void copyText(made.value).then((ok) =>
                    ok ? toast.success(messages.tokens.copied) : undefined,
                  )
                }
              >
                <CopyIcon aria-hidden="true" />
                {messages.tokens.copy}
              </Button>
              <Button type="button" onClick={onClose}>
                {messages.tokens.done}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="grid gap-4" noValidate>
            <DialogHeader>
              <DialogTitle>{messages.tokens.newTokenTitle(agentName)}</DialogTitle>
              <DialogDescription>{messages.tokens.newTokenIntro}</DialogDescription>
            </DialogHeader>
            <Field label={messages.tokens.tokenName} hint={messages.tokens.tokenNameHint}>
              {(control) => (
                <Input
                  {...control}
                  name="name"
                  autoComplete="off"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              )}
            </Field>
            <fieldset className="grid gap-1.5" data-token-presets>
              <legend className="mb-1 text-meta font-medium">{messages.tokens.presetLegend}</legend>
              {tokenPresets.map((one) => {
                const words = messages.tokens.presets[one];
                // R83: Operator holds the opt-in scopes, which only an Owner gives.
                const locked = one === 'operator' && !owner;
                const lineId = `${presetName}-${one}`;
                return (
                  <div key={one} className="grid gap-1">
                    <label
                      data-touch
                      className="flex items-start gap-2 py-1 text-meta has-disabled:cursor-not-allowed"
                    >
                      <input
                        type="radio"
                        className="mt-1"
                        name={presetName}
                        value={one}
                        checked={preset === one}
                        disabled={locked}
                        aria-labelledby={`${lineId}-name`}
                        aria-describedby={lineId}
                        onChange={() => pickPreset(one)}
                      />
                      <span>
                        <span id={`${lineId}-name`} className="font-medium">
                          {words.name}
                        </span>
                        <span id={lineId} className="block text-small text-muted-foreground">
                          {locked
                            ? `${words.line} ${messages.tokens.operatorOwnerOnly}`
                            : words.line}
                        </span>
                      </span>
                    </label>
                    {preset === one ? (
                      <p className="ms-6 font-mono text-small break-words text-muted-foreground">
                        {messages.tokens.presetScopes(scopes)}
                      </p>
                    ) : null}
                    {one === 'operator' && preset === 'operator' && !advanced ? (
                      <div className="ms-6 grid gap-1">
                        <p className="text-small text-foreground-soft">
                          {messages.tokens.operatorNote}
                        </p>
                        <SpendCapInput
                          value={spendCap}
                          onChange={setSpendCap}
                          currency={currency}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
              {preset === null ? (
                <p className="text-small text-muted-foreground">{messages.tokens.ownChoice}</p>
              ) : null}
              <p className="text-small text-muted-foreground">{messages.tokens.presetFollows}</p>
              {/* Scopes ticked by hand that hold spend:commit need the cap with Advanced closed too. */}
              {preset !== 'operator' && !advanced && scopes.includes('spend:commit') ? (
                <div className="ms-6">
                  <SpendCapInput value={spendCap} onChange={setSpendCap} currency={currency} />
                </div>
              ) : null}
              <div>
                <button
                  type="button"
                  className="link text-meta"
                  aria-expanded={advanced}
                  aria-controls={advancedId}
                  onClick={() => setAdvanced((open) => !open)}
                >
                  {advanced ? messages.tokens.advancedHide : messages.tokens.advancedShow}
                </button>
              </div>
            </fieldset>
            <div id={advancedId} hidden={!advanced} className="grid gap-4">
              <StandardScopeChecklist
                scopes={scopes}
                onChange={(scope, on) => setScopes((list) => toggle(list, scope, on))}
              />
              <fieldset
                className="grid gap-1.5"
                disabled={!owner}
                aria-describedby={onWordIntroId}
                data-on-word
              >
                <legend className="mb-1 text-meta font-medium">
                  {messages.tokens.onWordTitle}
                </legend>
                <p id={onWordIntroId} className="text-small text-muted-foreground">
                  {owner ? messages.tokens.onWordIntro : messages.tokens.onWordOwnerOnly}
                </p>
                {optInScopes.map((scope) => (
                  <div key={scope} className="grid gap-1">
                    <label
                      data-touch
                      className="flex items-start gap-3 py-1 text-meta has-disabled:cursor-not-allowed"
                    >
                      <Switch
                        className="mt-0.5"
                        checked={scopes.includes(scope)}
                        disabled={!owner}
                        onCheckedChange={(on) => setScopes((list) => toggle(list, scope, on))}
                      />
                      <span>
                        <span className="font-mono">{scope}</span>
                        <span className="block text-small text-foreground-soft">
                          {messages.tokens.onWordWarning(scope)}
                        </span>
                      </span>
                    </label>
                    {scope === 'spend:commit' && scopes.includes(scope) && advanced ? (
                      <div className="ms-11">
                        <SpendCapInput
                          value={spendCap}
                          onChange={setSpendCap}
                          currency={currency}
                        />
                      </div>
                    ) : null}
                  </div>
                ))}
              </fieldset>
            </div>
            <fieldset className="grid gap-1.5">
              <legend className="mb-1 text-meta font-medium">{messages.tokens.projects}</legend>
              {projects.map((project) => (
                <label key={project.id} data-touch className="flex items-center gap-2 text-meta">
                  <Checkbox
                    checked={projectIds.includes(project.id)}
                    onCheckedChange={(on) =>
                      setProjectIds((list) => toggle(list, project.id, on === true))
                    }
                  />
                  <span className="font-mono">{project.key}</span> {project.name}
                </label>
              ))}
              <label data-touch className="mt-1 flex items-center gap-2 text-meta">
                <Checkbox
                  checked={workspaceWide}
                  onCheckedChange={(on) => setWorkspaceWide(on === true)}
                />
                {messages.tokens.workspaceWide}
              </label>
            </fieldset>
            <Field label={messages.tokens.expiresLabel} hint={messages.tokens.expiresHint} optional>
              {(control) => (
                <Input
                  {...control}
                  type="date"
                  name="expires"
                  value={expires}
                  onChange={(event) => setExpires(event.target.value)}
                />
              )}
            </Field>
            <FormError message={formError} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {messages.common.cancel}
              </Button>
              <Button type="submit" pending={create.isPending}>
                {messages.tokens.create}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
