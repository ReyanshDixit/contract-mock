import type { Validator, Parameter, CompiledSchema } from '../types/index.js';
import { child, isObject, type Documents, type Located } from './documents.js';

// Keep Ajv's mutable validation state private. Each public validator exposes
// only a read-only snapshot of its own last error list.
export function validator(check: Validator, decode?: (value: unknown) => unknown): Validator {
  let errors: Validator['errors'] = null;
  function validate(input: unknown): boolean {
    const ok = check(decode ? decode(input) : input);
    errors = ok ? null : freeze(structuredClone(check.errors ?? []));
    return ok;
  }
  return Object.freeze(Object.defineProperty(validate, 'errors', { get: () => errors }));
}

export function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value) as unknown[]) freeze(child);
  }
  return value;
}

function scalarTypes(docs: Documents, source: Located): Set<string> {
  const types = new Set<string>();
  const visited = new Set<string>();
  const pending = [source];
  for (const node of pending) {
    if (visited.has(node.uri) || !isObject(node.value)) continue;
    visited.add(node.uri);
    const schema = node.value;
    if ('$ref' in schema) {
      pending.push(docs.resolve(node, schema.$ref));
      const version = isObject(docs.root.value) ? docs.root.value.openapi : undefined;
      if (typeof version === 'string' && version.startsWith('3.0.')) continue;
    }
    const declared: unknown[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    for (const type of declared) if (typeof type === 'string') types.add(type);
    for (const key of ['allOf', 'oneOf', 'anyOf']) {
      const group = child(node, key);
      if (Array.isArray(group.value))
        for (let i = 0; i < group.value.length; i++) pending.push(child(group, String(i)));
    }
  }
  return types;
}

export function parameterValidator(
  docs: Documents,
  node: Located,
  location: Parameter['in'],
  compiled: CompiledSchema,
): Pick<Parameter, 'decode' | 'validate'> {
  const types =
    location === 'path' || location === 'query' ? scalarTypes(docs, node) : new Set<string>();
  const numeric = types.has('integer') || types.has('number');
  function decode(value: unknown): unknown {
    if (typeof value !== 'string' || value.length > 1024 * 1024) return value;
    if (types.has('string') && compiled.validate(value)) return value;
    if (types.has('boolean') && (value === 'true' || value === 'false')) return value === 'true';
    if (numeric && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) {
      const number = Number(value);
      if (Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number)))
        return number;
    }
    return value;
  }
  return { decode: Object.freeze(decode), validate: validator(compiled.validate, decode) };
}
