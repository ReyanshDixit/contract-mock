import { openapiV3, openapiV31 } from '@apidevtools/openapi-schemas';
import Draft4 from 'ajv-draft-04';
import { Ajv2020 } from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import { RE2JS } from 're2js';
import { object, isObject } from './documents.js';

const options = { strict: false, validateFormats: false, ownProperties: true };
// The bundled 2021 OAS schema uses a dynamic dialect slot. Bind it to the
// document's schema definition and validate each extracted schema separately.
// Its paths map also needs to accept the existing Path Item reference variant.
function bindDialect(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(bindDialect);
  if (!isObject(value)) return value;
  if (value.$dynamicRef === '#meta') return { $ref: '#/$defs/schema' };
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      key === '^/' && isObject(field) && field.$ref === '#/$defs/path-item'
        ? { $ref: '#/$defs/path-item-or-reference' }
        : bindDialect(field),
    ]),
  );
}
// The bundled 3.0 document schema only recognizes single-digit patches.
const check30 = new Draft4.default(options).compile({
  ...openapiV3,
  properties: {
    ...openapiV3.properties,
    openapi: { type: 'string', pattern: String.raw`^3\.0\.\d+(-.+)?$` },
  },
});
const check31 = new Ajv2020(options).compile(
  object(bindDialect(openapiV31), 'OpenAPI 3.1 meta-schema'),
);

export function validateDocument(value: unknown): string {
  const version = object(value, 'root').openapi;
  if (typeof version !== 'string' || !/^3\.[01]\.\d+(?:-[\w.-]+)?$/.test(version))
    throw new Error('Expected OpenAPI 3.0 or 3.1');
  const check = version.startsWith('3.0.') ? check30 : check31;
  if (!check(value)) {
    const details = check.errors
      ?.slice(0, 5)
      .map((e) => `${e.instancePath || '/'} ${e.message ?? e.keyword}`)
      .join('; ');
    throw new Error(`Invalid OpenAPI ${version} document: ${details ?? 'validation failed'}`);
  }
  return version;
}

export const safePattern = Object.assign(
  (pattern: string) => {
    if (pattern.length > 4096) throw new Error('Pattern exceeds 4096 characters');
    return RE2JS.compile(RE2JS.translateRegExp(pattern));
  },
  { code: 'safePattern' },
);

// Check input once at the compiled schema boundary, before recursive Ajv
// calls or pattern matching. Repeated object identities on an active path
// indicate a cycle; shared subtrees on separate paths remain valid.
function boundedInput(data: unknown, depth = 0, active = new Set<object>()): boolean {
  if (depth > 128) return false;
  if (typeof data === 'string') return Buffer.byteLength(data) <= 1024 * 1024;
  if (data === null || typeof data !== 'object') return true;
  if (active.has(data)) return false;
  active.add(data);
  const valid = Array.isArray(data)
    ? data.every((item: unknown) => boundedInput(item, depth + 1, active))
    : isObject(data) &&
      Object.keys(data).every(
        (key) =>
          Buffer.byteLength(key) <= 1024 * 1024 && boundedInput(data[key], depth + 1, active),
      );
  active.delete(data);
  return valid;
}

export function validatorEngine(legacy: boolean) {
  const opts = {
    strict: false,
    strictNumbers: true,
    logger: false as const,
    ownProperties: true,
    inlineRefs: false,
    code: { regExp: safePattern },
  };
  const ajv = legacy ? new Draft4.default(opts) : new Ajv2020(opts);
  ajv.addKeyword({
    keyword: 'contractMockBoundedInput',
    schemaType: 'boolean',
    errors: false,
    validate: (_enabled: boolean, data: unknown) => boundedInput(data),
    error: { message: 'must be acyclic with at most 128 levels and strings and keys up to 1 MiB' },
  });
  formats.default(ajv, { mode: 'fast', keywords: false });
  for (const name of ['date', 'time', 'date-time'] as const)
    ajv.addFormat(name, formats.default.get(name));
  // Avoid the backtracking URL expression in the optional legacy url format.
  ajv.addFormat(
    'url',
    (input: string) => /^(?:https?|ftp):\/\//i.test(input) && URL.canParse(input),
  );
  ajv.addFormat('regex', (pattern: string) => {
    try {
      safePattern(pattern);
      return true;
    } catch {
      return false;
    }
  });
  return ajv;
}
