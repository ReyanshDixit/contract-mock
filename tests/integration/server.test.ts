import { request } from 'node:http';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  compileSpec,
  createMockServer,
  MemoryStore,
  isContractViolation,
} from '../../src/index.js';

const id = 'c7de9c4b-6210-4ba7-9ed5-43112cc9a851';
const anna = { id, name: 'Anna', age: 28, active: true };
const path = '/users/' + id;
const uuid = { type: 'string', format: 'uuid' };
const properties = {
  id: uuid,
  name: { type: 'string' },
  age: { type: 'integer' },
  active: { type: 'boolean' },
};
const input = { type: 'object', additionalProperties: false, properties, required: ['name'] };
const user = { ...input, required: ['id', 'name'] };
const ref = { $ref: '#/components/schemas/User' };
const content = (schema: unknown) => ({ 'application/json': { schema } });
const response = (schema: unknown) => ({ description: 'ok', content: content(schema) });
const body = (schema: unknown) => ({ required: true, content: content(schema) });
const item = { 200: response(ref), 404: { description: 'missing' } };
const profile = {
  type: 'object',
  required: ['who'],
  properties: { who: { type: 'string', example: 'me' } },
};
const query = (name: string, schema: unknown) => ({ name, in: 'query', schema });
const parameter = (name: string) => ({ name, in: 'path', required: true, schema: uuid });
const spec = compileSpec(
  JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'Integration', version: '1' },
    components: {
      schemas: {
        User: user,
        Node: {
          type: 'object',
          required: ['children'],
          properties: {
            children: { type: 'array', items: { $ref: '#/components/schemas/Node' } },
            value: { type: 'integer', minimum: 8, maximum: 10 },
          },
        },
      },
    },
    paths: {
      '/plain': {
        get: {
          responses: {
            200: {
              description: 'plain',
              content: { 'text/plain': { schema: { type: 'string' } } },
            },
          },
        },
      },
      '/ranged': { get: { responses: { '2XX': response({ type: 'boolean', default: true }) } } },
      '/fallback': {
        get: { responses: { default: response({ type: 'string', example: 'default' }) } },
      },
      '/users': {
        post: { requestBody: body(input), responses: { 201: response(ref) } },
        get: {
          parameters: [
            query('active', { type: 'boolean' }),
            query('limit', { type: 'integer', minimum: 0 }),
            query('offset', { type: 'integer' }),
            query('sort', { type: 'string' }),
          ],
          responses: { 200: response({ type: 'array', items: ref }) },
        },
      },
      '/users/{id}': {
        parameters: [parameter('id')],
        get: { responses: item },
        put: { requestBody: body(input), responses: item },
        patch: { requestBody: body({ ...input, required: ['age'] }), responses: item },
        delete: { responses: { 204: { description: 'deleted' } } },
      },
      '/users/me': { get: { responses: { 200: response(profile) } } },
      '/users/{id}/orders/{orderId}': {
        parameters: [parameter('id'), parameter('orderId')],
        get: { responses: { 200: response(profile) } },
      },
      '/private': {
        get: {
          parameters: [
            {
              name: 'X-Token',
              in: 'header',
              required: true,
              schema: { type: 'string', enum: ['valid'] },
            },
          ],
          responses: { 200: response(profile) },
        },
      },
      '/tree': { get: { responses: { 200: response({ $ref: '#/components/schemas/Node' }) } } },
      '/generated': {
        get: {
          responses: {
            200: response({
              type: 'object',
              properties: {
                uuid,
                email: { type: 'string', format: 'email' },
                at: { type: 'string', format: 'date-time' },
                price: { type: 'number', minimum: 0.1, maximum: 0.2 },
                negative: { type: 'integer', maximum: -3 },
                ready: { type: 'boolean' },
                status: { type: 'string', enum: ['ok', 'fail'] },
                chosen: { type: 'string', example: 'winner', default: 'other' },
                flag: { type: 'boolean', default: true },
                names: { type: 'array', minItems: 2, items: { type: 'string', default: 'a' } },
              },
            }),
          },
        },
      },
      '/wrong': {
        get: { responses: { 200: response({ type: 'integer', example: 'not a number' }) } },
      },
      '/pages': {
        get: {
          responses: {
            200: response({
              type: 'object',
              required: ['items', 'total', 'limit', 'offset'],
              properties: {
                items: { type: 'array', items: ref },
                total: { type: 'integer' },
                limit: { type: 'integer' },
                offset: { type: 'integer' },
              },
            }),
          },
        },
      },
      '/jobs': { post: { requestBody: body(input), responses: { 202: response(ref) } } },
      '/v1.0/a+b': { get: { responses: { 200: response(profile) } } },
    },
  }),
  'json',
);

let store: MemoryStore;
let server: ReturnType<typeof createMockServer>;
let base: string;
beforeEach(async () => {
  store = new MemoryStore();
  server = createMockServer(spec, store);
  const address = await server.listen(0, '127.0.0.1');
  base = 'http://127.0.0.1:' + String(address.port);
});
afterEach(async () => {
  await server.close();
});
function call(url: string, method = 'GET', data?: unknown) {
  return fetch(base + url, {
    method,
    ...(data === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
  });
}
async function expectJson(res: Response, status: number, expected: unknown) {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toContain('application/json');
  expect(await res.json()).toEqual(expected);
}

it('performs stateful CRUD and applies filter, typed sort and pagination in order', async () => {
  await expectJson(await call('/users', 'POST', anna), 201, anna);
  await expectJson(await call(path), 200, anna);
  for (const [age, active] of [
    [100, true],
    [50, false],
    [9, true],
  ] as const) {
    const created = await call('/users', 'POST', { name: 'B', age, active });
    expect(created.status).toBe(201);
    await created.text();
  }
  await expectJson(await call('/users?active=true&sort=age:desc&offset=1&limit=1'), 200, [anna]);
  await expectJson(await call('/users?filter=' + encodeURIComponent('{"name":"Anna"}')), 200, [
    anna,
  ]);
  await expectJson(await call('/users?filter[name]=absent'), 200, []);
  await expectJson(await call('/users?limit=0'), 200, []);
  await expectJson(await call(path, 'PUT', { name: 'Grace' }), 200, { name: 'Grace', id });
  await expectJson(await call(path, 'PATCH', { age: 30 }), 200, { name: 'Grace', age: 30, id });
  await expectJson(await call(path), 200, { name: 'Grace', age: 30, id });
  const removed = await call(path, 'DELETE');
  expect(removed.status).toBe(204);
  expect(removed.headers.has('content-type')).toBe(false);
  expect(await removed.text()).toBe('');
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
    const data = method === 'PUT' || method === 'PATCH' ? anna : undefined;
    expect((await call(path, method, data)).status).toBe(404);
  }
});
it('chooses a static path before checking method and escapes regex syntax', async () => {
  await expectJson(await call('/users/me'), 200, { who: 'me' });
  await expectJson(await call('/users/%6De'), 200, { who: 'me' });
  const wrong = await call('/users/me', 'DELETE');
  expect(wrong.status).toBe(405);
  expect(wrong.headers.get('allow')).toBe('GET');
  await expectJson(await call('/v1.0/a+b'), 200, { who: 'me' });
  expect((await call('/v1X0/ab')).status).toBe(404);
});
it('extracts both nested path parameters and uses fallback for a read-only RPC', async () => {
  await expectJson(await call(path + '/orders/' + id), 200, { who: 'me' });
  const invalid = await call(path + '/orders/bad');
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ details: [{ field: 'orderId' }] });
});

it.each([
  ['POST', '/users', {}, 'body', 'name', "must have required property 'name'"],
  ['POST', '/users', { name: 42 }, 'body', 'name', 'must be string'],
  ['POST', '/users', undefined, 'body', '$', 'is required'],
  ['GET', '/users/bad', undefined, 'path', 'id', 'must match format "uuid"'],
  ['GET', '/users?limit=bad', undefined, 'query', 'limit', 'must be integer'],
  ['GET', '/users?limit=-1', undefined, 'query', 'limit', 'must be >= 0'],
  ['GET', '/users?active=yes', undefined, 'query', 'active', 'must be boolean'],
  ['GET', '/private', undefined, 'header', 'x-token', 'is required'],
  [
    'GET',
    '/users?sort=age:invalid',
    undefined,
    'query',
    'sort',
    'expected field:asc or field:desc',
  ],
] as const)(
  'rejects %s %s %j with exact inbound details',
  async (method, url, data, location, field, message) => {
    const res = await call(url, method, data);
    await expectJson(res, 400, {
      error: 'CONTRACT_VIOLATION',
      direction: 'inbound',
      path: url.split('?')[0],
      method,
      details: [{ location, field, message }],
    });
    expect((await store.readCollection('users')).total).toBe(0);
  },
);
it('validates case-insensitive headers', async () => {
  await expectJson(await fetch(base + '/private', { headers: { 'X-TOKEN': 'valid' } }), 200, {
    who: 'me',
  });
  expect((await fetch(base + '/private', { headers: { 'x-token': 'wrong' } })).status).toBe(400);
});
it('rejects a corrupted stored response with an exact outbound error', async () => {
  await store.create('users', { id, name: 42 });
  await expectJson(await call(path), 500, {
    error: 'CONTRACT_VIOLATION',
    direction: 'outbound',
    path,
    method: 'GET',
    details: [{ location: 'body', field: 'name', message: 'must be string' }],
  });
});
it('rejects an invalid mock example before sending it', async () => {
  const res = await call('/wrong');
  expect(res.status).toBe(500);
  const error: unknown = await res.json();
  expect(isContractViolation(error)).toBe(true);
  expect(error).toMatchObject({
    direction: 'outbound',
    details: [{ location: 'body', field: '$', message: 'must be integer' }],
  });
});
it('distinguishes missing paths, unsupported methods and conflicting IDs', async () => {
  expect((await call('/missing')).status).toBe(404);
  const wrong = await call('/users', 'PUT', anna);
  expect(wrong.status).toBe(405);
  expect(wrong.headers.get('allow')).toBe('GET, POST');
  await call('/users', 'POST', anna);
  expect((await call('/users', 'POST', { ...anna, name: 'B' })).status).toBe(409);
  await expectJson(await call(path), 200, anna);
});
it('reports malformed JSON and matches the route before parsing', async () => {
  const bad = {
    method: 'POST',
    body: '{"broken":',
    headers: { 'content-type': 'application/json' },
  };
  await expectJson(await fetch(base + '/users', bad), 400, {
    error: 'CONTRACT_VIOLATION',
    direction: 'inbound',
    path: '/users',
    method: 'POST',
    details: [{ location: 'body', field: '$', message: 'Malformed JSON' }],
  });
  expect((await fetch(base + '/missing', bad)).status).toBe(404);
});
it('allows exactly 1 MiB and rejects one extra byte without writing', async () => {
  const name = 'x'.repeat(1048576 - JSON.stringify({ name: '' }).length);
  const exact = await call('/users', 'POST', { name });
  expect(exact.status).toBe(201);
  await exact.text();
  expect((await call('/users', 'POST', { name: name + 'x' })).status).toBe(413);
  expect((await store.readCollection('users')).total).toBe(1);
});
it('rejects an oversized chunked stream before the sender finishes', async () => {
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(
      base + '/users',
      { method: 'POST', headers: { 'content-type': 'application/json' } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
        req.destroy();
      },
    );
    req.on('error', reject);
    req.write('a'.repeat(524288));
    req.write('b'.repeat(524289));
  });
  expect(status).toBe(413);
  expect((await store.readCollection('users')).total).toBe(0);
});
it('selects a declared success status and collection envelope', async () => {
  await expectJson(await call('/jobs', 'POST', anna), 202, anna);
  await store.create('pages', anna);
  await expectJson(await call('/pages?limit=1'), 200, {
    items: [anna],
    total: 1,
    limit: 1,
    offset: 0,
  });
});
it('produces repeatable format-aware examples and bounds cyclic schemas', async () => {
  const expected = {
    uuid: '00000000-0000-4000-8000-000000000001',
    email: 'user@example.com',
    at: '2000-01-01T00:00:00Z',
    price: 0.1,
    negative: -3,
    ready: false,
    status: 'ok',
    chosen: 'winner',
    flag: true,
    names: ['a', 'a'],
  };
  await expectJson(await call('/generated'), 200, expected);
  await expectJson(await call('/generated'), 200, expected);
  await expectJson(await call('/tree'), 200, { children: [], value: 8 });
});

it('generates a transient empty-store fallback without fabricating filtered or paginated rows', async () => {
  const first = await call('/users');
  expect(first.status).toBe(200);
  const mock: unknown = await first.json();
  expect(mock).toEqual([
    { id: '00000000-0000-4000-8000-000000000001', name: 'string', age: 0, active: false },
  ]);
  await expectJson(await call('/users'), 200, mock);
  await expectJson(await call('/users?limit=0'), 200, []);
  await expectJson(await call('/users?active=true'), 200, []);
  expect((await store.readCollection('users')).total).toBe(0);
  expect((await call(path)).status).toBe(404);
});
it('uses range and default schemas, and fails closed for non-JSON responses', async () => {
  await expectJson(await call('/ranged'), 200, true);
  await expectJson(await call('/fallback'), 200, 'default');
  await expectJson(await call('/plain'), 500, {
    error: 'CONTRACT_VIOLATION',
    direction: 'outbound',
    path: '/plain',
    method: 'GET',
    details: [{ location: 'body', field: '$', message: 'No JSON response media type' }],
  });
});
it('rejects an unsupported request media type, malformed encoding and repeated scalar inputs', async () => {
  const response = await fetch(base + '/users', {
    method: 'POST',
    body: JSON.stringify(anna),
    headers: { 'content-type': 'text/plain' },
  });
  expect(response.status).toBe(400);
  expect((await call('/users/%ZZ')).status).toBe(400);
  expect((await call('/users?limit=1&limit=2')).status).toBe(400);
  expect((await call('/users?filter=bad')).status).toBe(400);
  expect((await store.readCollection('users')).total).toBe(0);
});
it('supports disabling fallback and closing repeatedly', async () => {
  await server.close();
  await server.close();
  server = createMockServer(spec, store, { fallback: false });
  const { port } = await server.listen(0);
  base = 'http://127.0.0.1:' + String(port);
  await expectJson(await call('/users'), 200, []);
  expect((await call('/users/me')).status).toBe(404);
});

it('keeps GET RPC arguments out of collection filtering', async () => {
  const res = await fetch(base + '/private?name=Anna', { headers: { 'X-Token': 'valid' } });
  await expectJson(res, 200, { who: 'me' });
});

it('scopes nested collections to their parent IDs under OpenAPI 3.0', async () => {
  const nested = compileSpec(
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Nested', version: '1' },
      paths: {
        '/teams/{team}/users': {
          parameters: [parameter('team')],
          post: { requestBody: body(input), responses: { 201: response(user) } },
        },
        '/teams/{team}/users/{id}': {
          parameters: [parameter('team'), parameter('id')],
          get: { responses: { 200: response(user), 404: { description: 'absent' } } },
        },
      },
    }),
  );
  await server.close();
  server = createMockServer(nested, store);
  base = 'http://127.0.0.1:' + String((await server.listen(0)).port);
  const teams = [id, '00000000-0000-4000-8000-000000000001'];
  await Promise.all(
    teams.map(async (team) => {
      const url = '/teams/' + team + '/users';
      const member = { ...anna, name: team };
      await expectJson(await call(url, 'POST', member), 201, member);
      await expectJson(await call(url + '/' + id), 200, member);
    }),
  );
  expect(await store.read('users', id)).toBeNull();
});

it('lists only declared operations, reports uptime and absorbs browser icon probes', async () => {
  const routes = Object.keys(spec.operations).map((key) => {
    const [method, path] = key.split(' ');
    return { method, path };
  });
  await expectJson(await call('/'), 200, { status: 'ok', routes });
  const health = await call('/__health');
  expect(health.status).toBe(200);
  const diagnostic: unknown = await health.json();
  expect(diagnostic).toMatchObject({
    status: 'ok',
    routes: routes.length,
    strict: true,
  });
  expect(diagnostic).toHaveProperty('uptimeSeconds', expect.any(Number));
  const icon = await call('/favicon.ico?v=1');
  expect(icon.status).toBe(204);
  expect(await icon.text()).toBe('');
});

it('respects declared root and favicon operations after replacing the router', async () => {
  const page = (example: string) => ({
    get: { responses: { 200: response({ type: 'string', example }) } },
  });
  server.replaceSpec(
    compileSpec(
      JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'Browser', version: '1' },
        paths: { '/': page('home'), '/favicon.ico': page('icon') },
      }),
      'json',
    ),
  );
  await expectJson(await call('/'), 200, 'home');
  await expectJson(await call('/favicon.ico'), 200, 'icon');
});

it('allows preflight before matching and exposes normal and error responses', async () => {
  expect((await call('/users', 'OPTIONS')).status).toBe(204);
  const pre = await fetch(base + '/unknown', {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:5173',
      'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'content-type, x-token',
    },
  });
  expect(pre.status).toBe(204);
  expect(await pre.text()).toBe('');
  expect(pre.headers.get('access-control-allow-origin')).toBe('*');
  expect(pre.headers.get('access-control-allow-methods')).toContain('PATCH');
  expect(pre.headers.get('access-control-allow-headers')).toBe('content-type, x-token');
  for (const [res, status] of [
    [await call('/users'), 200],
    [await call('/users', 'POST', {}), 400],
    [await call('/missing'), 404],
    [await call('/users', 'PUT'), 405],
    [await call('/wrong'), 500],
  ] as const) {
    expect(res.status).toBe(status);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    if (status === 400 || status === 500)
      expect(await res.json()).toMatchObject({
        error: 'CONTRACT_VIOLATION',
        direction: status === 400 ? 'inbound' : 'outbound',
      });
  }
});
