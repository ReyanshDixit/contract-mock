import { describe, expect, it } from 'vitest';
import { compileSpec } from '../../src/index.js';

const info = { title: 'Orders', version: '1' };
const json = 'application/json';
const order = { $ref: '#/components/schemas/Order' };
const content = { [json]: { schema: order }, 'text/plain': { schema: { type: 'string' } } };
const size = { in: 'query', name: 'size', schema: { type: 'integer', maximum: 100 } };
const pathParam = {
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'integer', minimum: 1 },
};
const response = {
  description: 'ok',
  content,
  headers: { 'X-Count': { schema: { type: 'integer' } } },
};
const responses = {
  '200': { $ref: '#/components/responses/Order' },
  '4XX': { description: 'bad' },
  default: { description: 'unknown' },
};
const post = {
  operationId: 'createOrder',
  parameters: [
    { ...size, schema: { type: 'integer', maximum: 5 } },
    { in: 'header', name: 'X-Key', required: true, schema: { type: 'string', pattern: '^key-' } },
  ],
  requestBody: { $ref: '#/components/requestBodies/NewOrder' },
  responses,
};
function fixture(openapi: string) {
  return {
    openapi,
    info,
    paths: {
      '/orders/{id}': {
        parameters: [{ $ref: '#/components/parameters/Id' }, size],
        post,
        get: { responses },
      },
    },
    components: {
      schemas: {
        Order: {
          type: 'object',
          required: ['items', 'email'],
          additionalProperties: false,
          properties: {
            items: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                required: ['amount'],
                properties: { amount: { type: 'number', minimum: 1 } },
              },
            },
            email: { type: 'string', format: 'email' },
            notes: openapi.startsWith('3.0.')
              ? { type: 'string', nullable: true }
              : { type: ['string', 'null'] },
          },
        },
      },
      parameters: { Id: pathParam },
      responses: { Order: response },
      requestBodies: { NewOrder: { required: true, content } },
    },
  };
}
const valid = { items: [{ amount: 3 }], email: 'a@example.org', notes: null };
describe.each(['3.0.3', '3.1.0'])('%s', (version) => {
  const spec = compileSpec(JSON.stringify(fixture(version)), 'json');
  const op = spec.operations['POST /orders/{id}'];
  it('inherits and overrides parameters per operation without coercion', () => {
    expect(op?.operationId).toBe('createOrder');
    expect(op?.parameters.map((p) => [p.in, p.name, p.required])).toEqual([
      ['header', 'x-key', true],
      ['path', 'id', true],
      ['query', 'size', false],
    ]);
    const [header, id, size] = op?.parameters ?? [];
    expect(header?.validate('key-ok')).toBe(true);
    expect(header?.validate('bad')).toBe(false);
    expect(id?.validate(1)).toBe(true);
    expect(id?.validate('1')).toBe(false);
    expect(id?.validate(0)).toBe(false);
    expect(size?.validate(6)).toBe(false);
    expect(spec.operations['GET /orders/{id}']?.parameters[1]?.validate(6)).toBe(true);
  });
  it('checks nested request schemas, nullability, additional properties, and formats', () => {
    expect(op?.requestBody?.required).toBe(true);
    const check = op?.requestBody?.content[json]?.validate;
    expect(check?.(valid)).toBe(true);
    expect(check?.({ ...valid, items: [{ amount: 0 }] })).toBe(false);
    expect(check?.errors?.[0]?.instancePath).toBe('/items/0/amount');
    for (const invalid of [
      {},
      { ...valid, extra: 1 },
      { ...valid, notes: 3 },
      { ...valid, email: 'invalid' },
      { ...valid, items: [] },
    ]) {
      expect(check?.(invalid)).toBe(false);
    }
  });
  it('retains exact, range and default responses with headers and distinct media types', () => {
    expect(Object.keys(op?.responses ?? {})).toEqual(['200', '4XX', 'default']);
    const ok = op?.responses['200'];
    expect(ok?.headers['x-count']?.validate(1)).toBe(true);
    expect(ok?.headers['x-count']?.validate('1')).toBe(false);
    expect(ok?.content[json]?.validate(valid)).toBe(true);
    expect(ok?.content[json]?.validate('text')).toBe(false);
    expect(ok?.content['text/plain']?.validate('text')).toBe(true);
    expect(op?.responses.default?.content).toEqual({});
  });
});

function model(schema: unknown, openapi = '3.1.0') {
  const spec = compileSpec(
    JSON.stringify({ openapi, info, paths: {}, components: { schemas: { Model: schema } } }),
  );
  const validator = spec.schemas.Model?.validate;
  if (!validator) throw new Error('Missing model validator');
  return validator;
}

it('applies allOf, exclusive oneOf and inclusive anyOf', () => {
  const pair = [{ type: 'integer' }, { type: 'number', minimum: 1 }];
  const all = model({ allOf: pair }),
    one = model({ oneOf: pair }),
    anyOf = model({ anyOf: pair });
  expect([0, 1, 1.5, 'x'].map((v) => all(v))).toEqual([false, true, false, false]);
  expect([0, 1, 1.5, 'x'].map((v) => one(v))).toEqual([true, false, true, false]);
  expect([0, 1, 1.5, 'x'].map((v) => anyOf(v))).toEqual([true, true, true, false]);
});
it('distinguishes draft-04 exclusive bounds and 2020-12 keywords', () => {
  expect(model({ type: 'number', minimum: 1, exclusiveMinimum: true }, '3.0.3')(1)).toBe(false);
  expect(model({ exclusiveMinimum: 1 })(1)).toBe(false);
  expect(model({ prefixItems: [{ const: 1 }], items: false })([1, 2])).toBe(false);
  expect(model(false)(null)).toBe(false);
  expect(model(true)('ok')).toBe(true);
});
it('validates dates and UUIDs', () => {
  const date = model({ type: 'string', format: 'date' });
  expect(date('2024-02-29')).toBe(true);
  expect(date('2023-02-29')).toBe(false);
  expect(model({ type: 'string', format: 'uuid' })('bad')).toBe(false);
});
it('runs nested quantifiers with RE2 and rejects unsupported constructs', () => {
  const check = model({ type: 'string', pattern: '^(a+)+$' });
  expect(check('aaa')).toBe(true);
  expect(check('a'.repeat(50000) + '!')).toBe(false);
  expect(() => model({ pattern: '(?=a)' })).toThrow();
  expect(() => model({ patternProperties: { '[': {} } })).toThrow();
  expect(() => model({ pattern: 'a'.repeat(4097) })).toThrow(/4096/);
});
it('uses safe matching for patternProperties', () => {
  const check = model({
    type: 'object',
    patternProperties: { '^x-': { type: 'integer' } },
    additionalProperties: false,
  });
  expect(check({ 'x-value': 2 })).toBe(true);
  expect(check({ 'x-value': 'bad' })).toBe(false);
  expect(check({ other: 1 })).toBe(false);
});
it('produces stable metadata regardless of key order, whitespace or validator state', () => {
  const a = fixture('3.1.0');
  const b = { ...a, paths: { '/z': { get: { responses } }, ...a.paths } };
  const c = { ...a, paths: { ...a.paths, '/z': { get: { responses } } } };
  const first = compileSpec(JSON.stringify(b));
  first.schemas.Order?.validate(null);
  expect(JSON.stringify(first)).toEqual(JSON.stringify(compileSpec(JSON.stringify(c, null, 2))));
});
it.each([
  ['version', { openapi: '2.0', info, paths: {} }],
  ['info', { openapi: '3.0.3', paths: {} }],
  ['path key', { openapi: '3.1.0', info, paths: { oops: {} } }],
  ['response', { openapi: '3.0.3', info, paths: { '/': { get: { responses: { 200: {} } } } } }],
  ['invalid type', { openapi: '3.1.0', info, components: { schemas: { A: { type: 'bad' } } } }],
  [
    'missing path parameter',
    {
      openapi: '3.1.0',
      info,
      paths: { '/{id}': { get: { responses: { 200: { description: 'ok' } } } } },
    },
  ],
  [
    'duplicate id',
    {
      openapi: '3.1.0',
      info,
      paths: {
        '/': {
          get: { operationId: 'x', responses: { 200: { description: 'ok' } } },
          post: { operationId: 'x', responses: { 200: { description: 'ok' } } },
        },
      },
    },
  ],
])('rejects malformed %s', (_, doc) => {
  expect(() => compileSpec(JSON.stringify(doc))).toThrow();
});

it.each(['openapi: [', 'openapi: 3.1.0\nopenapi: 3.0.3', 'null', '!unrecognized value'])(
  'rejects invalid YAML %s',
  (source) => {
    expect(() => compileSpec(source)).toThrow();
  },
);
it('enforces strict JSON syntax', () => {
  expect(() => compileSpec('openapi: 3.0.3', 'json')).toThrow();
});

const ok = { 200: { description: 'ok' } };
function operation(fields: Record<string, unknown>) {
  return compileSpec(
    JSON.stringify({
      openapi: '3.1.0',
      info,
      paths: { '/': { post: { responses: ok, ...fields } } },
    }),
  );
}
it('handles content parameters, cookies and unconstrained media', () => {
  const op = operation({
    parameters: [
      { name: 'filter', in: 'query', content: { [json]: { schema: { type: 'object' } } } },
      { name: 'sid', in: 'cookie', schema: { type: 'string' } },
    ],
    requestBody: { content: { [json]: {} } },
  }).operations['POST /'];
  expect(op?.parameters[0]?.validate(3)).toBe(false);
  expect(op?.parameters[1]?.mediaType).toBe(json);
  expect(op?.parameters[1]?.validate({})).toBe(true);
  expect(op?.parameters[1]?.validate('bad')).toBe(false);
  expect(op?.requestBody?.content[json]?.validate(null)).toBe(true);
});
it.each([
  { parameters: [size, size] },
  { parameters: [pathParam] },
  {
    parameters: [
      { name: 'x', in: 'header', schema: {} },
      { name: 'X', in: 'header', schema: {} },
    ],
  },
  { parameters: [{ in: 'query', schema: {} }] },
  { requestBody: { content: {} } },
  { responses: {} },
  { responses: { '2X0': { description: 'bad' } } },
])('rejects invalid operation metadata %j', (fields) => {
  expect(() => operation(fields)).toThrow();
});
it('rejects optional path parameters', () => {
  const spec = fixture('3.1.0');
  spec.components.parameters.Id.required = false;
  expect(() => compileSpec(JSON.stringify(spec))).toThrow();
});
it('compiles a referenced Path Item and a referenced response header', () => {
  const spec = compileSpec(
    JSON.stringify({
      openapi: '3.1.0',
      info,
      paths: { '/items': { $ref: '#/components/pathItems/Items' } },
      components: {
        pathItems: {
          Items: {
            get: {
              responses: {
                200: { description: 'ok', headers: { ETag: { $ref: '#/components/headers/Tag' } } },
              },
            },
          },
        },
        headers: { Tag: { schema: { type: 'string' } } },
      },
    }),
  );
  const tag = spec.operations['GET /items']?.responses['200']?.headers.etag;
  expect(tag?.validate('abc')).toBe(true);
  expect(tag?.validate(42)).toBe(false);
});

it('requires items in OpenAPI 3.0 arrays while allowing unconstrained arrays in 3.1', () => {
  expect(() => model({ type: 'array' }, '3.0.3')).toThrow(/require items/);
  expect(model({ type: 'array' })([1, 'a'])).toBe(true);
});
it('rejects backreferences and asynchronous validation extensions', () => {
  expect(() => model({ pattern: '(a)\\1' })).toThrow();
  expect(() => model({ $async: true })).toThrow(/asynchronous/);
});
it('keeps request values unchanged when validation fails', () => {
  const payload = { value: '7', extra: true };
  expect(
    model({
      type: 'object',
      properties: { value: { type: 'integer' }, other: { default: 0 } },
      additionalProperties: false,
    })(payload),
  ).toBe(false);
  expect(payload).toEqual({ value: '7', extra: true });
});
it('bounds UTF-8 string and property name lengths before pattern matching', () => {
  const check = model({ type: 'string', pattern: '^é' });
  const max = 'é'.repeat(524288);
  expect(check(max)).toBe(true);
  expect(check(max + 'x')).toBe(false);
  expect(model({ type: 'object' })({ [max + 'x']: true })).toBe(false);
});
