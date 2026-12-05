import { readFileSync } from 'node:fs';
import { expect, test } from './support/fixtures.ts';
import { callFrom } from './support/cards.ts';

/**
 * Agent sessions and Agents and tokens, in Settings: sessions built from recorded Claude
 * Code hook events, Dismiss, a Session line in Your turn with the Agents count, and
 * making an agent and a token whose value is shown once.
 */

function hookEvent(name: string, sessionId: string): Record<string, unknown> {
  const body = JSON.parse(
    readFileSync(
      new URL(`../apps/server/src/testing/fixtures/claude-code/${name}.json`, import.meta.url),
      'utf8',
    ),
  ) as Record<string, unknown>;
  return { ...body, session_id: sessionId };
}

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'The tab is checked at desktop width here.');
});

test('a session that needs you shows under Needs you and in Your turn, and Dismiss moves it on', async ({
  page,
  enter,
}) => {
  await enter(page);
  await expect(page).toHaveURL(/\/w\/my-workspace\/turn$/);
  const call = callFrom(page);
  const project = (await call('POST', '/workspaces/my-workspace/projects', {
    name: 'Lighthouse',
    key: 'LHS',
    slug: 'lhs',
    kind: 'app',
  })) as { id: string };
  const agent = (await call('POST', '/workspaces/my-workspace/agents', {
    name: 'claude',
    kind: 'claude-code',
  })) as { id: string };
  const token = (await call('POST', `/agents/${agent.id}/tokens`, {
    name: 'Hooks',
    scopes: ['sessions:write'],
    projectIds: [project.id],
  })) as { value: string };
  const origin = new URL(page.url()).origin;
  for (const name of ['user-prompt-submit', 'pre-tool-use', 'notification-permission']) {
    const response = await page.request.post(`${origin}/hooks/claude-code`, {
      headers: { authorization: `Bearer ${token.value}` },
      data: hookEvent(name, 'e2e-session'),
    });
    expect(response.status()).toBe(204);
  }

  // The sessions are in Settings, opened from the workspace menu.
  const bar = page.getByRole('navigation', { name: 'Project' });
  await page.getByRole('button', { name: /^Workspace / }).click();
  await page.getByRole('menuitem', { name: 'Agent sessions' }).click();
  await expect(page.getByRole('heading', { name: 'Agent sessions', level: 1 })).toBeVisible();
  const needsYou = page.getByRole('region', { name: /Needs you/ });
  // The title was cleaned of the email address and the path.
  await expect(
    needsYou.getByRole('heading', { name: 'Fix the share sheet crash for in' }),
  ).toBeVisible();
  await expect(needsYou.getByText('Needs your permission to continue')).toBeVisible();
  await expect(needsYou.getByText('Claude Code')).toBeVisible();
  // The session line counts in Your turn; Agents is no tab with a count of its own.
  await expect(bar.getByRole('link', { name: 'Your turn, 1 waiting on you' })).toBeVisible();

  // Your turn has the Session line, and its pane is the session's row with Dismiss.
  await page.goto('/w/my-workspace/turn');
  const line = page
    .getByRole('list', { name: 'Your turn' })
    .getByRole('link', { name: /Fix the share sheet crash/ });
  await expect(line).toContainText('Session');
  await expect(line).toContainText('Needs your permission to continue');
  await line.click();
  await expect(page).toHaveURL(/item=session%3A|item=session:/);
  const pane = page.getByRole('region', { name: 'Open item' });
  await pane.getByRole('button', { name: /^Dismiss/ }).click();
  await expect(page.getByText('Moved to Idle and finished.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Your turn' })).toHaveCount(0);

  await page.goto('/w/my-workspace/settings/sessions');
  await expect(
    page.getByRole('region', { name: /Needs you/ }).getByText('Nothing here.'),
  ).toBeVisible();
  await page.getByRole('button', { name: /Idle and finished/ }).click();
  await expect(page.getByText('Dismissed')).toBeVisible();
});

test('Agents and tokens: make an agent and a token, shown once; the MCP configuration names TURNKEEL_TOKEN', async ({
  page,
  enter,
}) => {
  await enter(page);
  await callFrom(page)('POST', '/workspaces/my-workspace/projects', {
    name: 'Beacon',
    key: 'BCN',
    slug: 'bcn',
    kind: 'app',
  });
  await page.goto('/w/my-workspace/settings/agents');
  await expect(page.getByRole('heading', { name: 'Agents and tokens', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New agent' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('releaser');
  await dialog.getByLabel('Kind').selectOption('script');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'releaser' })).toBeVisible();

  await page.getByRole('button', { name: 'New token for releaser' }).click();
  const tokenDialog = page.getByRole('dialog');
  await tokenDialog.getByLabel('Name').fill('CI');
  // A token starts from a preset: Reporter, with the full list closed under Advanced.
  const presets = tokenDialog.getByRole('group', { name: 'What it may do' });
  await expect(presets.getByRole('radio', { name: 'Reporter' })).toBeChecked();
  await expect(tokenDialog.getByText('gates:sync', { exact: true })).toBeHidden();
  await presets.getByRole('radio', { name: 'Builder' }).check();
  await expect(presets.getByText(/^Scopes: /)).toContainText('cards:write');
  // Advanced shows every scope, and a scope of one's own leaves no preset picked.
  await tokenDialog.getByRole('button', { name: 'Advanced: every scope' }).click();
  await tokenDialog.getByText('gates:sync', { exact: true }).click();
  await expect(presets.getByRole('radio', { name: 'Builder' })).not.toBeChecked();
  await expect(presets.getByText('Your own choice of scopes, under Advanced.')).toBeVisible();
  await tokenDialog.getByRole('button', { name: 'Create' }).click();
  const value = tokenDialog.getByRole('textbox', { name: 'Copy the token now' });
  await expect(value).toHaveValue(/^tk_[A-Za-z0-9_-]{43}$/);
  const shown = await value.inputValue();
  await tokenDialog.getByRole('button', { name: 'Done' }).click();
  // The token is in that answer and nowhere else: not on the page, not after a reload.
  await expect(page.getByText(/^tk_[A-Za-z0-9_-]{8}…$/)).toBeVisible();
  await page.reload();
  expect(await page.content()).not.toContain(shown);

  // Copy MCP config puts a configuration that names the variable on the clipboard.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy MCP config' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('${TURNKEEL_TOKEN}');
  expect(copied).not.toContain(shown);

  // Revoke, with a confirm.
  await page.getByRole('button', { name: 'Revoke the token CI' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText(/^Revoked /).first()).toBeVisible();
});
