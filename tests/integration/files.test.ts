import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { loadSpec } from '../../src/index.js';

const base = { openapi: '3.1.0', info: { title: 'Nodes', version: '1' }, paths: {} };
const roots: string[] = [];
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'contract-mock-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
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

it('checks the entry path against the caller root before reading', () => {
  const root = workspace();
  const dir = join(root, 'specs');
  mkdirSync(dir);
  const path = join(root, 'outside.json');
  writeFileSync(path, JSON.stringify(base));
  expect(() => loadSpec(path, dir)).toThrow(/outside spec directory/);
  symlinkSync(path, join(dir, 'entry.json'));
  expect(() => loadSpec(join(dir, 'entry.json'))).toThrow(/outside spec directory/);
  writeFileSync(join(dir, 'ok.json'), JSON.stringify(base));
  expect(loadSpec(join(dir, 'ok.json'), dir).openapi).toBe('3.1.0');
});
