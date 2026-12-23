import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { isObject } from '../../src/parser/documents.js';

const bin = resolve('dist/cli/index.js');
const spec = resolve('examples/users.yaml');
const env = { ...process.env, NO_COLOR: '1' };
const dirs: string[] = [];
function fixture(name: string, source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'contract mock '));
  dirs.push(dir);
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}
function run(...args: string[]) {
  const result = spawnSync(bin, args, { env, encoding: 'utf8', timeout: 8000 });
  if (result.error) throw result.error;
  return result;
}
function launch(...args: string[]) {
  return launchIn(process.cwd(), ...args);
}
function launchIn(cwd: string, ...args: string[]) {
  const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const output = { stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    output.stdout += text;
  });
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    output.stderr += text;
  });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('close', (code, signal) => {
      resolve({ code, signal });
    });
  });
  const processInfo = { child, done, output };
  children.add(processInfo);
  return processInfo;
}
const children = new Set<ReturnType<typeof launch>>();
afterEach(async () => {
  for (const { child, done } of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await done;
  }
  children.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
async function start(file = spec, ...flags: string[]) {
  const app = launch('--spec', file, '--port', '0', ...flags);
  return ready(app);
}
async function ready(app: ReturnType<typeof launch>) {
  const url = await vi.waitFor(
    () => {
      const match = /Listening: (http:\/\/127\.0\.0\.1:\d+)/.exec(app.output.stdout);
      if (!match?.[1]) throw new Error(app.output.stderr || 'Waiting for CLI');
      return match[1];
    },
    { timeout: 7000 },
  );
  return { ...app, url };
}
function call(url: string, method = 'GET', body?: unknown) {
  return fetch(url, {
    method,
    signal: AbortSignal.timeout(4000),
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
}
const invalid = JSON.stringify({
  openapi: '3.1.0',
  info: { title: 'CLI', version: '1' },
  paths: {
    '/broken': {
      get: {
        responses: {
          200: {
            description: 'wrong',
            content: { 'application/json': { schema: { type: 'integer', example: 'oops' } } },
          },
        },
      },
    },
  },
});
it('runs a shebang executable and reports help and the actual package version', () => {
  expect(readFileSync(bin, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
  expect(statSync(bin).mode & 0o111).toBe(0o111);
  const help = run('--help');
  expect(help.status).toBe(0);
  for (const flag of [
    'spec',
    'host',
    'port',
    'strict',
    'watch',
    'no-cors',
    'quiet',
    'help',
    'version',
  ])
    expect(help.stdout).toContain('--' + flag);
  expect(help.stdout).toContain('127.0.0.1');
  expect(help.stdout).toContain('4000');
  const manifest: unknown = JSON.parse(readFileSync('package.json', 'utf8'));
  const version = run('--version');
  expect(version.status).toBe(0);
  expect(isObject(manifest) && manifest.version).toBe(version.stdout.trim());
});

it('serves CRUD, reports the matched template, rejects drift and drains on SIGTERM', async () => {
  const { url, child, output, done } = await start();
  expect(output.stdout).toContain('Spec: ' + spec);
  expect(output.stdout).toContain('Routes: 6');
  expect(output.stdout).toContain('Strict: true');
  const collection = url + '/users';
  const bad = await call(collection, 'POST', { name: 42 });
  expect(bad.status).toBe(400);
  expect(await bad.json()).toEqual({
    error: 'CONTRACT_VIOLATION',
    direction: 'inbound',
    path: '/users',
    method: 'POST',
    details: [{ location: 'body', field: 'name', message: 'must be string' }],
  });
  const created = await call(collection, 'POST', { name: 'Ada' });
  expect(created.status).toBe(201);
  const row: unknown = await created.json();
  if (!isObject(row) || typeof row.id !== 'string') throw new Error('Missing generated ID');
  const item = collection + '/' + row.id;
  expect(await (await call(item)).json()).toEqual(row);
  expect(await (await call(collection + '?limit=1')).json()).toEqual([row]);
  const replaced = { id: row.id, name: 'Grace' };
  expect(await (await call(item, 'PUT', { name: 'Grace' })).json()).toEqual(replaced);
  expect(await (await call(item, 'PATCH', { email: 'a@example.org' })).json()).toEqual({
    ...replaced,
    email: 'a@example.org',
  });
  expect((await call(item, 'DELETE')).status).toBe(204);
  expect((await call(item)).status).toBe(404);
  child.kill('SIGTERM');
  expect(await done).toEqual({ code: 0, signal: null });
  expect(output.stderr).toContain('POST /users 400');
  expect(output.stderr).toContain('CONTRACT_VIOLATION (inbound)');
  expect(output.stderr).toContain('body name: must be string');
  expect(output.stdout).toMatch(/GET \/users\/\{id\} 200 \d+\.\d{2} ms/);
  expect(output.stdout + output.stderr).not.toContain('\x1b');
});
it('reports outbound validation errors from a JSON spec', async () => {
  const app = await start(fixture('api.json', invalid), '--strict');
  expect((await call(app.url + '/broken')).status).toBe(500);
  app.child.kill('SIGINT');
  expect(await app.done).toEqual({ code: 0, signal: null });
  expect(app.output.stderr).toContain('CONTRACT_VIOLATION (outbound)');
  expect(app.output.stderr).toContain('body $: must be integer');
});
it('disables inbound and outbound schema enforcement only when requested', async () => {
  const app = await start(spec, '--strict=false', '--host', '127.0.0.1');
  expect(app.output.stdout).toContain('Strict: false');
  const res = await call(app.url + '/users', 'POST', { name: 42 });
  expect(res.status).toBe(201);
  expect(await res.json()).toMatchObject({ name: 42 });
  expect((await fetch(app.url + '/users', { method: 'POST', body: '{' })).status).toBe(400);
});
it('reports bind conflicts with a port hint and non-zero exit', async () => {
  const app = await start();
  const conflict = run('--spec', spec, '--port', new URL(app.url).port);
  expect(conflict.status).toBe(1);
  expect(conflict.stderr).toContain('EADDRINUSE');
  expect(conflict.stderr).toContain('--port');
});
it('keeps errors visible in quiet mode without startup or successful request logs', async () => {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  reservation.close();
  await once(reservation, 'close');
  if (!address || typeof address === 'string') throw new Error('Missing TCP port');
  const app = launch('--spec', spec, '--port', String(address.port), '--quiet');
  const url = 'http://127.0.0.1:' + String(address.port) + '/users';
  await vi.waitFor(
    async () => {
      expect((await call(url)).status).toBe(200);
    },
    { timeout: 5000 },
  );
  expect((await call(url, 'POST', {})).status).toBe(400);
  app.child.kill('SIGTERM');
  expect((await app.done).code).toBe(0);
  expect(app.output.stdout).toBe('');
  expect(app.output.stderr).toContain("must have required property 'name'");
});
it('bounds shutdown with an unfinished upload', async () => {
  const app = await start();
  const socket = createConnection(Number(new URL(app.url).port), '127.0.0.1');
  try {
    await once(socket, 'connect');
    socket.write('POST /users HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n{');
    app.child.kill('SIGTERM');
    expect(await app.done).toEqual({ code: 0, signal: null });
  } finally {
    socket.destroy();
  }
}, 10000);
it.each([
  [[], /--spec/],
  [['--spec', 'absent.yaml'], /ENOENT/],
  [['--spec', '../outside.yaml'], /traversal/],
  [['--spec', spec, '--strict=maybe'], /--strict/],
  [['--wat'], /Unknown option/],
  [['--spec', spec, '--port=1', '--port=2'], /Duplicate/],
] as const)('rejects invalid arguments %j', (args, reason) => {
  const result = run(...args);
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(reason);
});
it.each(['-1', '65536', '1.1', '1e2', '0x10', ''])('rejects invalid port %s', (port) => {
  const result = run('--spec', spec, '--port=' + port);
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/--port.*65535/);
});
it.each([
  ['bad.yaml', 'openapi: [', 'INVALID_YAML'],
  ['bad.json', '{', 'INVALID_JSON'],
  [
    'ref.yaml',
    'openapi: 3.1.0\ninfo: {title: Test, version: "1"}\ncomponents: {schemas: {A: {$ref: "#/missing"}}}',
    'INVALID_REFERENCE',
  ],
  [
    'cycle.yaml',
    'openapi: 3.1.0\ninfo: {title: Test, version: "1"}\ncomponents: {schemas: {A: {$ref: "#/components/schemas/A"}}}',
    'Circular schema',
  ],
])('diagnoses invalid %s', (name, source, reason) => {
  const path = fixture(name, source);
  const result = run('--spec', path);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(reason);
  expect(result.stderr).toContain(name);
});

it('rejects empty hosts', () => {
  const result = run('--spec', spec, '--host=');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('--host');
});

it('allows an invalid outbound example only in relaxed mode', async () => {
  const app = await start(fixture('bad-example.json', invalid), '--strict', 'false');
  const res = await call(app.url + '/broken');
  expect(res.status).toBe(200);
  expect(await res.json()).toBe('oops');
});

it('runs from another working directory with silent favicon handling and plain logs', async () => {
  const app = await ready(
    launchIn(dirname(spec), '--spec', 'users.yaml', '--port', '0', '--strict=false'),
  );
  expect((await call(app.url + '/favicon.ico')).status).toBe(204);
  expect(await (await call(app.url + '/__health')).json()).toMatchObject({
    strict: false,
    routes: 6,
  });
  app.child.kill('SIGTERM');
  expect(await app.done).toEqual({ code: 0, signal: null });
  expect(app.output.stderr).toBe('');
  expect(app.output.stdout).not.toContain('favicon');
  expect(app.output.stdout).not.toContain('\x1b');
});

it('disables automatic preflight and origin headers with --no-cors', async () => {
  const { url } = await start(spec, '--no-cors');
  const pre = await fetch(url + '/users', {
    method: 'OPTIONS',
    headers: { 'Access-Control-Request-Method': 'POST' },
  });
  expect(pre.status).toBe(405);
  const bad = await call(url + '/users', 'POST', {});
  expect(bad.status).toBe(400);
  for (const res of [pre, bad, await call(url + '/')])
    expect(res.headers.has('access-control-allow-origin')).toBe(false);
});

it('survives malformed HTTP and interrupted uploads', async () => {
  const app = await start();
  for (const payload of [
    'BAD REQUEST\r\n\r\n',
    'POST /users HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n{',
  ]) {
    const socket = createConnection(Number(new URL(app.url).port), '127.0.0.1');
    await once(socket, 'connect');
    socket.resume();
    const closed = once(socket, 'close');
    socket.end(payload);
    await closed;
  }
  expect((await call(app.url + '/users/%zz')).status).toBe(400);
  expect((await call(app.url + '/users')).status).toBe(200);
  app.child.kill('SIGTERM');
  expect(await app.done).toEqual({ code: 0, signal: null });
  expect(app.output.stderr).not.toMatch(/Unhandled|uncaught|Error: aborted/i);
});

it('reloads atomic saves, keeps state through invalid edits and recovers on the same socket', async () => {
  const original = readFileSync(spec, 'utf8');
  const file = fixture('api.yaml', original);
  const app = await start(file, '--watch');
  const created = await call(app.url + '/users', 'POST', { name: 'Ada' });
  expect(created.status).toBe(201);
  const row: unknown = await created.json();
  if (!isObject(row) || typeof row.id !== 'string') throw new Error('Missing generated ID');
  const item = app.url + '/users/' + row.id;
  const added = app.url + '/added';
  expect((await call(added)).status).toBe(404);
  const next = original.replace(
    'paths:',
    `paths:
  /added:
    get:
      responses:
        '200':
          description: Greeting
          content:
            application/json:
              schema: {type: string, example: hello}`,
  );
  function save(text: string) {
    writeFileSync(file + '.tmp', text);
    renameSync(file + '.tmp', file);
  }
  const wait = { timeout: 5000 };
  save(next);
  await vi.waitFor(async () => {
    expect(await (await call(added)).json()).toBe('hello');
  }, wait);
  expect(await (await call(item)).json()).toEqual(row);
  expect(await (await call(app.url + '/__health')).json()).toMatchObject({ routes: 7 });
  for (const [text, reason] of [
    ['openapi: [', 'INVALID_YAML'],
    [
      next.replace('#/components/schemas/User', '#/components/schemas/Missing'),
      'INVALID_REFERENCE',
    ],
  ] as const) {
    writeFileSync(file, text);
    await vi.waitFor(() => {
      expect(app.output.stderr).toContain(reason);
    }, wait);
    expect(app.output.stderr).toContain('Keeping the last valid spec');
    expect(await (await call(added)).json()).toBe('hello');
    expect(await (await call(item)).json()).toEqual(row);
  }
  save(original);
  await vi.waitFor(async () => {
    expect((await call(added)).status).toBe(404);
  }, wait);
  expect(await (await call(item)).json()).toEqual(row);
  app.child.kill('SIGTERM');
  expect(await app.done).toEqual({ code: 0, signal: null });
}, 20000);
