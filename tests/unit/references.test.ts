import { expect, it } from 'vitest';
import { compileSpec } from '../../src/index.js';

const base = { openapi: '3.1.0', info: { title: 'Nodes', version: '1' }, paths: {} };
const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });
function models(schemas: Record<string, unknown>, openapi = '3.1.0') {
  return compileSpec(JSON.stringify({ ...base, openapi, components: { schemas } })).schemas;
}
it.each(['3.0.3', '3.1.1'])(
  'accepts recursion through an array and checks nested leaves in %s',
  (version) => {
    const tree = models(
      {
        Tree: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' }, children: { type: 'array', items: ref('Tree') } },
        },
      },
      version,
    ).Tree;
    expect(tree?.validate({ name: 'root', children: [{ name: 'leaf' }] })).toBe(true);
    expect(tree?.validate({ name: 'root', children: [{ name: 4 }] })).toBe(false);
    expect(tree?.validate.errors?.[0]?.instancePath).toBe('/children/0/name');
  },
);
it('allows mutual recursion and shared targets', () => {
  const nodes = models({
    A: { type: 'object', properties: { left: ref('B'), right: ref('B') } },
    B: { type: 'object', properties: { next: ref('A') } },
  });
  expect(nodes.A?.validate({ left: { next: { right: {} } }, right: {} })).toBe(true);
  expect(nodes.B?.validate({ next: { left: 1 } })).toBe(false);
});
it.each([
  { A: ref('A') },
  { A: ref('B'), B: ref('A') },
  { A: { oneOf: [{ type: 'string' }, ref('B')] }, B: { allOf: [ref('A')] } },
  { A: { not: ref('A') } },
])('rejects cycles at the same instance', (schemas) => {
  expect(() => models(schemas)).toThrow(/Circular schema without data descent/);
});
it('resolves RFC 6901 and percent escapes without treating examples as references', () => {
  const nodes = models({
    A: {
      $defs: { 'a/b~ c': { type: 'integer' } },
      $ref: '#/components/schemas/A/$defs/a~1b~0%20c',
      examples: [{ $ref: 'unrelated' }],
    },
  });
  expect(nodes.A?.validate(42)).toBe(true);
  expect(nodes.A?.validate('42')).toBe(false);
});
it('uses array indices and honors 3.1 reference siblings', () => {
  const nodes = models({
    A: { anyOf: [{ type: 'string' }, { type: 'integer' }] },
    B: { ...ref('A/anyOf/0'), minLength: 3 },
  });
  expect(nodes.B?.validate('abc')).toBe(true);
  expect(nodes.B?.validate('x')).toBe(false);
  expect(nodes.B?.validate(1)).toBe(false);
});
it.each([
  '#/missing',
  '#/constructor',
  '#/components/schemas/no~2',
  '#anchor',
  '#/%zz',
  'https://example.com/spec.yaml',
  'file:///etc/example.json',
  './missing.yaml',
])('rejects invalid or unavailable pointer %s', (pointer) => {
  expect(() => models({ A: { $ref: pointer } })).toThrow(/INVALID_REFERENCE/);
});
it('rejects a parameter reference cycle before compiling the operation', () => {
  const alias = { $ref: '#/components/parameters/A' };
  expect(() =>
    compileSpec(
      JSON.stringify({
        ...base,
        paths: { '/': { get: { parameters: [alias], responses: { 200: { description: 'ok' } } } } },
        components: { parameters: { A: alias } },
      }),
    ),
  ).toThrow(/Circular reference/);
});
it('checks dangling references in unused components', () => {
  expect(() =>
    compileSpec(
      JSON.stringify({
        ...base,
        components: { responses: { Broken: { $ref: '#/components/responses/Missing' } } },
      }),
    ),
  ).toThrow(/Unresolved/);
});
it('limits cyclic YAML aliases before schema validation', () => {
  expect(() => compileSpec('openapi: 3.1.0\ninfo: &info { title: *info }')).toThrow(
    /nesting|alias/i,
  );
});
it('rejects excessively deep non-consuming reference chains', () => {
  const chain = Object.fromEntries(
    Array.from({ length: 150 }, (_, index) => [
      'Node' + String(index),
      index === 149 ? {} : ref('Node' + String(index + 1)),
    ]),
  );
  expect(() => models(chain)).toThrow(/reference depth/);
});

it('bounds a reference chain even when its suffix was already compiled', () => {
  const chain = Object.fromEntries(
    Array.from({ length: 129 }, (_, i) => [
      'A' + String(i).padStart(3, '0'),
      i === 0 ? {} : ref('A' + String(i - 1).padStart(3, '0')),
    ]),
  );
  expect(() => models(chain)).toThrow(/reference depth/);
});
it('bounds non-schema reference chains', () => {
  const responses = Object.fromEntries(
    Array.from({ length: 130 }, (_, i) => [
      'R' + String(i),
      i === 129 ? { description: 'ok' } : { $ref: '#/components/responses/R' + String(i + 1) },
    ]),
  );
  expect(() => compileSpec(JSON.stringify({ ...base, components: { responses } }))).toThrow(
    /Reference depth/,
  );
});
it('limits in-memory documents by UTF-8 bytes', () => {
  expect(() => compileSpec('é'.repeat(4194305))).toThrow(/8 MiB/);
});
it('bounds distinct references even when the chain descends through properties', () => {
  const chain = Object.fromEntries(
    Array.from({ length: 129 }, (_, i) => [
      'R' + String(i),
      i === 128 ? {} : { properties: { next: ref('R' + String(i + 1)) } },
    ]),
  );
  expect(() => models(chain)).toThrow(/reference depth/);
});
it('stops cyclic and too-deep values before recursive Ajv calls', () => {
  const check = models({ Node: { properties: { next: ref('Node') } } }).Node?.validate;
  const cycle: Record<string, unknown> = {};
  cycle.next = cycle;
  expect(check?.(cycle)).toBe(false);
  let input: unknown = {};
  for (let i = 0; i < 128; i++) input = { next: input };
  expect(check?.(input)).toBe(true);
  expect(check?.({ next: input })).toBe(false);
  expect(check?.errors?.[0]?.keyword).toBe('contractMockBoundedInput');
});
