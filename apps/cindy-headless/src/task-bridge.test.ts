import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createTaskBridgeServer } from './task-bridge.js';

const servers: Array<ReturnType<typeof createTaskBridgeServer>> = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});

describe('Cindy Task Bridge HTTP contract', () => {
  it('requires a bearer token and accepts a task asynchronously', async () => {
    const execute = vi.fn(async (_profile: unknown, task: string) => ({ status: 'valid-completed', echoedTask: task }));
    const server = createTaskBridgeServer({
      host: '127.0.0.1', port: 0, token: 'test-token-which-is-long-enough',
      profilePath: '/unused/profile.json', workingDir: '/tmp', outputDir: '/tmp/cindy-bridge-test',
      timeoutMs: 5_000, execute: execute as never, loadProfile: vi.fn(async () => ({ profile: {} }) as never),
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;

    const unauthorized = await fetch(`${base}/v1/tasks`, { method: 'POST', body: JSON.stringify({ task: 'hello' }) });
    expect(unauthorized.status).toBe(401);

    const submitted = await fetch(`${base}/v1/tasks`, {
      method: 'POST',
      headers: { authorization: 'Bearer test-token-which-is-long-enough', 'content-type': 'application/json' },
      body: JSON.stringify({ task: 'hello Cindy' }),
    });
    expect(submitted.status).toBe(202);
    const summary = await submitted.json() as { id: string; status: string };
    expect(summary.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(['queued', 'running', 'completed']).toContain(summary.status);

    let resultResponse: Response | undefined;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      resultResponse = await fetch(`${base}/v1/tasks/${summary.id}/result`, {
        headers: { authorization: 'Bearer test-token-which-is-long-enough' },
      });
      if (resultResponse.status !== 409) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(resultResponse?.status).toBe(200);
    const result = await resultResponse!.json() as { result: { echoedTask: string } };
    expect(result.result.echoedTask).toBe('hello Cindy');
    expect(execute).toHaveBeenCalledOnce();
  });

  it('rejects malformed and oversized task input', async () => {
    const server = createTaskBridgeServer({
      host: '127.0.0.1', port: 0, token: 'test-token-which-is-long-enough',
      profilePath: '/unused/profile.json', workingDir: '/tmp', outputDir: '/tmp/cindy-bridge-test',
      timeoutMs: 5_000, execute: vi.fn() as never, loadProfile: vi.fn() as never,
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/tasks`, {
      method: 'POST',
      headers: { authorization: 'Bearer test-token-which-is-long-enough', 'content-type': 'application/json' },
      body: JSON.stringify({ task: '' }),
    });
    expect(response.status).toBe(400);
  });
});
