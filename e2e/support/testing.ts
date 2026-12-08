import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { callFrom, uniqueKey } from './cards.ts';
import type { Call } from './seed.ts';

/**
 * Builds for the browser tests of Testing, posted through the REST API by an
 * agent with a token, as `post_test_steps` and `turnkeel post-steps` do. The names are
 * made up for the tests; they are not the demo's content.
 */

/** Calls the API with an agent token, as the CLI does. */
export function callAsAgent(page: Page, token: string): Call {
  return async (method, path, body) => {
    const origin = new URL(page.url()).origin;
    const response = await page.request.fetch(`${origin}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      ...(body === undefined ? {} : { data: body }),
    });
    if (!response.ok()) {
      throw new Error(`${method} ${path} answered ${response.status()}: ${await response.text()}`);
    }
    const text = await response.text();
    return text === '' ? null : (JSON.parse(text) as unknown);
  };
}

/** The steps of the build the tests post: two features, three steps. */
export function buildBody(runFileId?: string) {
  return {
    build: {
      title: 'Share sheet build',
      note: 'Try it on a slow network.',
      platform: 'ios',
      version: '1.4.0 (46)',
    },
    features: [
      {
        key: 'share',
        title: 'Share a note',
        steps: [
          {
            key: 'open',
            text: 'Open the share sheet from a note',
            expect: 'The sheet stays open until you choose where to send it.',
            ...(runFileId === undefined
              ? {}
              : {
                  agentRun: {
                    result: 'fail',
                    note: 'The sheet closed by itself on the simulator.',
                    fileIds: [runFileId],
                  },
                }),
          },
          { key: 'send', text: 'Send the note to yourself by mail' },
        ],
      },
      {
        key: 'export',
        title: 'Export as PDF',
        steps: [{ key: 'pdf', text: 'Export a note with a picture as PDF' }],
      },
    ],
  };
}

export interface SeededBuild {
  project: { id: string; key: string };
  agent: { id: string; name: string };
  token: string;
  agentCall: Call;
  build: { id: string; key: string };
}

/**
 * A project, an agent with a token that posts and reads builds there, and a build it
 * posted, with its own failed run of the first step and a screenshot. The project has
 * no Tester, so the build is to be tested by the agent's owner: the local owner.
 */
export async function seedBuild(page: Page, key = uniqueKey()): Promise<SeededBuild> {
  const call = callFrom(page);
  const project = (await call('POST', '/workspaces/my-workspace/projects', {
    name: `Harbor ${key}`,
    key,
    slug: key.toLowerCase(),
    kind: 'app',
  })) as { id: string; key: string };
  const agent = (await call('POST', '/workspaces/my-workspace/agents', {
    name: `runner-${key.toLowerCase()}`,
    kind: 'script',
  })) as { id: string; name: string };
  const token = (await call('POST', `/agents/${agent.id}/tokens`, {
    name: 'Testing',
    scopes: ['testing:post', 'testing:read', 'testing:reply'],
    projectIds: [project.id],
  })) as { value: string };
  const agentCall = callAsAgent(page, token.value);

  // The agent's screenshot of its run: a picture of the page as it is.
  const bytes = await page.screenshot({ clip: { x: 0, y: 0, width: 240, height: 420 } });
  const declared = (await agentCall('POST', `/workspaces/my-workspace/projects/${key}/files`, {
    name: 'share-sheet.png',
    mime: 'image/png',
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    purpose: 'step_run',
  })) as { fileId: string; upload: { url: string; headers: Record<string, string> } };
  const origin = new URL(page.url()).origin;
  const put = await page.request.fetch(new URL(declared.upload.url, origin).toString(), {
    method: 'PUT',
    headers: declared.upload.headers,
    data: bytes,
  });
  if (!put.ok()) throw new Error(`The upload answered ${put.status()}.`);
  await agentCall('POST', `/files/${declared.fileId}/complete`, {});

  const view = (await agentCall(
    'PUT',
    `/workspaces/my-workspace/projects/${key}/builds/tf-46`,
    buildBody(declared.fileId),
  )) as { build: { id: string; key: string } };
  return {
    project,
    agent: { id: agent.id, name: agent.name },
    token: token.value,
    agentCall,
    build: { id: view.build.id, key: view.build.key },
  };
}
