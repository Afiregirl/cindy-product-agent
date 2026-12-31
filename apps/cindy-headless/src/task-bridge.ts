import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { readProfile } from './profile.js';
import { runTask } from './host.js';

export type BridgeTaskStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface BridgeTask {
  id: string;
  status: BridgeTaskStatus;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  resultUrl: string;
  error?: string;
}

interface StoredTask extends BridgeTask {
  result?: Record<string, unknown>;
}

export interface TaskBridgeOptions {
  host: string;
  port: number;
  token: string;
  profilePath: string;
  workingDir: string;
  outputDir: string;
  timeoutMs: number;
  execute?: typeof runTask;
}

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TASK_CHARS = 20_000;

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function authorized(request: IncomingMessage, token: string): boolean {
  const header = request.headers.authorization ?? '';
  const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';
  const left = Buffer.from(supplied);
  const right = Buffer.from(token);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error('request body exceeds 64 KiB');
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function publicTask(task: StoredTask): BridgeTask {
  const { result: _result, input: _input, ...summary } = task;
  return summary;
}

export function createTaskBridgeServer(options: TaskBridgeOptions): Server {
  const tasks = new Map<string, StoredTask>();
  const queue: string[] = [];
  let active = false;
  const execute = options.execute ?? runTask;\n  const loadProfile = options.loadProfile ?? readProfile;

  const pump = (): void => {
    if (active) return;
    const id = queue.shift();
    if (!id) return;
    const task = tasks.get(id);
    if (!task || task.status !== 'queued') {
      pump();
      return;
    }
    active = true;
    task.status = 'running';
    task.startedAt = new Date().toISOString();
    void (async () => {
      try {
        const resolved = await loadProfile(options.profilePath);
        const taskOutputDir = path.join(options.outputDir, id);
        await mkdir(taskOutputDir, { recursive: true });
        task.result = await execute(resolved, task.input, options.workingDir, taskOutputDir, options.timeoutMs);
        task.status = 'completed';
      } catch (error) {
        task.status = 'failed';
        task.error = error instanceof Error ? error.message : String(error);
      } finally {
        task.completedAt = new Date().toISOString();
        active = false;
        pump();
      }
    })();
  };

  return createServer(async (request, response) => {
    if (!authorized(request, options.token)) {
      sendJson(response, 401, { error: 'unauthorized' });
      return;
    }

    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'POST' && url.pathname === '/v1/tasks') {
      let body: unknown;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : 'invalid JSON body' });
        return;
      }
      const taskText = body && typeof body === 'object' ? (body as { task?: unknown }).task : undefined;
      if (typeof taskText !== 'string' || taskText.trim().length === 0 || taskText.length > MAX_TASK_CHARS) {
        sendJson(response, 400, { error: `task must be a non-empty string of at most ${MAX_TASK_CHARS} characters` });
        return;
      }
      if (tasks.size >= 1_000) {\n        sendJson(response, 429, { error: 'task_capacity_reached' });\n        return;\n      }\n      const id = randomUUID();
      const task: StoredTask = {
        id,
        status: 'queued',
        createdAt: new Date().toISOString(),
        startedAt: null,
        completedAt: null,
        resultUrl: `/v1/tasks/${id}/result`,
      };
      // Store the task text separately from the public task summary.
      task.error = undefined;
      tasks.set(id, task);
      (task as StoredTask & { input?: string }).input = taskText;
      queue.push(id);
      sendJson(response, 202, publicTask(task));
      pump();
      return;
    }

    const match = url.pathname.match(/^\/v1\/tasks\/([0-9a-f-]+)(\/result)?$/i);
    if (!match || (request.method !== 'GET')) {
      sendJson(response, 404, { error: 'not_found' });
      return;
    }
    const task = tasks.get(match[1]);
    if (!task) {
      sendJson(response, 404, { error: 'task_not_found' });
      return;
    }
    if (match[2] === '/result') {
      if (task.status === 'queued' || task.status === 'running') {
        sendJson(response, 409, { error: 'task_not_completed', status: task.status });
        return;
      }
      if (task.status === 'failed') {
        sendJson(response, 500, { error: task.error ?? 'task_failed', task: publicTask(task) });
        return;
      }
      sendJson(response, 200, { task: publicTask(task), result: task.result ?? null });
      return;
    }
    sendJson(response, 200, publicTask(task));
  });
}

export async function startTaskBridge(): Promise<void> {
  const token = process.env.CINDY_BRIDGE_TOKEN;
  const profilePath = process.env.CINDY_BRIDGE_PROFILE;
  if (!token || token.length < 24) throw new Error('CINDY_BRIDGE_TOKEN must be set and contain at least 24 characters');
  if (!profilePath) throw new Error('CINDY_BRIDGE_PROFILE must point to a Headless profile JSON file');
  const host = process.env.CINDY_BRIDGE_HOST ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new Error('CINDY_BRIDGE_HOST must be loopback-only in this release');
  }
  const rawPort = Number(process.env.CINDY_BRIDGE_PORT ?? '8765');
  if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) throw new Error('CINDY_BRIDGE_PORT must be between 1 and 65535');
  const rawTimeout = Number(process.env.CINDY_BRIDGE_TIMEOUT_MS ?? '1800000');
  if (!Number.isSafeInteger(rawTimeout) || rawTimeout < 1 || rawTimeout > 2_147_483_647) {
    throw new Error('CINDY_BRIDGE_TIMEOUT_MS must be between 1 and 2147483647');
  }
  const workingDir = path.resolve(process.env.CINDY_BRIDGE_WORKING_DIR ?? process.cwd());
  const outputDir = path.resolve(process.env.CINDY_BRIDGE_OUTPUT_DIR ?? './bridge-results');
  await mkdir(outputDir, { recursive: true });
  const server = createTaskBridgeServer({
    host, port: rawPort, token, profilePath: path.resolve(profilePath),
    workingDir, outputDir, timeoutMs: rawTimeout,
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(rawPort, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  process.stdout.write(JSON.stringify({ ok: true, service: 'cindy-task-bridge', host, port: rawPort }) + '\\n');
}
