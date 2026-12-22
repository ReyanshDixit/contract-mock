import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { compileSpec, loadSpec } from '../src/index.js';

const base = { openapi: '3.1.0', info: { title: 'Nodes', version: '1' }, paths: {} };
const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });
function models(schemas: Record<string, unknown>, openapi = '3.1.0') {
  return compileSpec(JSON.stringify({ ...base, openapi, components: { schemas } })).schemas;
}
const roots: string[] = [];
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'contract-mock-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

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
  expect(() => models({ A: { $ref: pointer } })).toThrow(/Invalid schema/);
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
it.each(['3.0.3', '3.1.0'])(
  'loads YAML and JSON files with equivalent results for %s',
  (version) => {
    const root = workspace();
    const yaml = join(root, 'api.yaml'),
      json = join(root, 'api.json');
    writeFileSync(
      yaml,
      `openapi: ${version}
info:
  title: Nodes
  version: "1"
paths:
  /nodes:
    get:
      responses:
        200:
          description: OK
`,
    );
    writeFileSync(
      json,
      JSON.stringify({
        ...base,
        openapi: version,
        paths: { '/nodes': { get: { responses: { 200: { description: 'OK' } } } } },
      }),
    );
    expect(loadSpec(yaml)).toEqual(loadSpec(json));
    expect(loadSpec(yaml).operations['GET /nodes']?.responses['200']).toBeDefined();
  },
);
it('scopes file references to their containing file and supports cycles across files', () => {
  const root = workspace();
  mkdirSync(join(root, 'models'));
  const path = join(root, 'spec.json');
  writeFileSync(
    path,
    JSON.stringify({ ...base, components: { schemas: { A: { $ref: 'models/a.yml' } } } }),
  );
  writeFileSync(
    join(root, 'models/a.yml'),
    `type: object
properties:
  child:
    $ref: ./b.json#/B
`,
  );
  writeFileSync(
    join(root, 'models/b.json'),
    JSON.stringify({ B: { type: 'array', items: { $ref: '../spec.json#/components/schemas/A' } } }),
  );
  const a = loadSpec(path).schemas.A;
  expect(a?.validate({ child: [{ child: [] }] })).toBe(true);
  expect(a?.validate({ child: [{ child: 'no' }] })).toBe(false);
});
it('rejects parent directory traversal and symlink escapes after canonicalization', () => {
  const root = workspace();
  const dir = join(root, 'api');
  mkdirSync(dir);
  writeFileSync(join(root, 'external.json'), '{}');
  symlinkSync(join(root, 'external.json'), join(dir, 'alias.json'));
  for (const pointer of ['../external.json', 'alias.json']) {
    const path = join(dir, 'spec.json');
    writeFileSync(
      path,
      JSON.stringify({ ...base, components: { schemas: { A: { $ref: pointer } } } }),
    );
    expect(() => loadSpec(path)).toThrow(/outside spec directory/);
  }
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
