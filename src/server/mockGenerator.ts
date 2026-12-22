import { isObject, type Fields } from '../parser/documents.js';
import { referenceTarget } from '../parser/schemas.js';
import type { CompiledSchema } from '../types/index.js';

const formats: Readonly<Record<string, string>> = {
  uuid: '00000000-0000-4000-8000-000000000001',
  email: 'user@example.com',
  'date-time': '2000-01-01T00:00:00Z',
  date: '2000-01-01',
  time: '00:00:00Z',
  uri: 'https://example.com/',
  hostname: 'example.com',
  ipv4: '127.0.0.1',
  ipv6: '::1',
};

export function resolveSchema(value: unknown): Fields {
  const seen = new Set<object>();
  let schema: Fields = {};
  while (isObject(value) && !seen.has(value) && seen.size < 128) {
    seen.add(value);
    schema = { ...value, ...schema };
    value = referenceTarget(value);
  }
  return schema;
}

function numberValue(s: Fields) {
  const integer = s.type === 'integer';
  const step = typeof s.multipleOf === 'number' ? s.multipleOf : 1;
  const low = typeof s.minimum === 'number' ? s.minimum : -Infinity;
  const high = typeof s.maximum === 'number' ? s.maximum : Infinity;
  const above =
    typeof s.exclusiveMinimum === 'number'
      ? s.exclusiveMinimum
      : s.exclusiveMinimum === true
        ? low
        : -Infinity;
  const below =
    typeof s.exclusiveMaximum === 'number'
      ? s.exclusiveMaximum
      : s.exclusiveMaximum === true
        ? high
        : Infinity;
  const min = Math.max(low, above),
    max = Math.min(high, below);
  if (!integer && s.multipleOf === undefined) {
    if (0 >= min && 0 <= max && 0 > above && 0 < below) return 0;
    if (Number.isFinite(min) && min > above) return min;
    if (Number.isFinite(max) && max < below) return max;
    if (Number.isFinite(min) && Number.isFinite(max)) return min / 2 + max / 2;
    return Number.isFinite(min) ? min + 1 : max - 1;
  }
  const lower = Math.max(Math.ceil(low / step), Math.floor(above / step) + 1);
  const upper = Math.min(Math.floor(high / step), Math.ceil(below / step) - 1);
  return Math.max(lower, Math.min(0, upper)) * step;
}

// Bound both recursion and total expansion, including wide recursive schemas.
export function generateMock(compiled: CompiledSchema): unknown {
  let remaining = 2048;
  const active = new Set<object>();
  function visit(value: unknown, depth: number): unknown {
    if (depth > 32 || --remaining < 0) return undefined;
    const s = resolveSchema(value);
    for (const key of ['example', 'default', 'const'])
      if (Object.hasOwn(s, key)) return structuredClone(s[key]);
    if (Array.isArray(s.enum)) return structuredClone(s.enum[0]);
    const target = isObject(value) ? (referenceTarget(value) ?? value) : value;
    if (!isObject(target)) return target === false ? undefined : null;
    if (active.has(target))
      return s.nullable === true || (Array.isArray(s.type) && s.type.includes('null'))
        ? null
        : undefined;
    active.add(target);
    try {
      const alternatives = s.oneOf ?? s.anyOf;
      if (Array.isArray(alternatives)) {
        for (const branch of alternatives) {
          const candidate = visit(branch, depth + 1);
          if (candidate !== undefined && (depth !== 0 || compiled.validate(candidate)))
            return candidate;
        }
      }
      if (Array.isArray(s.allOf)) {
        let combined: Fields = { ...s };
        delete combined.allOf;
        for (const branch of s.allOf) {
          const part = resolveSchema(branch);
          const properties = {
            ...(isObject(combined.properties) ? combined.properties : {}),
            ...(isObject(part.properties) ? part.properties : {}),
          };
          combined = { ...combined, ...part };
          if (Object.keys(properties).length) combined.properties = properties;
        }
        return visit(combined, depth + 1);
      }
      const type: unknown = Array.isArray(s.type)
        ? s.type.find((t: unknown) => t !== 'null')
        : s.type;
      switch (type ?? (s.properties ? 'object' : s.items ? 'array' : 'null')) {
        case 'string': {
          const text =
            typeof s.format === 'string' && Object.hasOwn(formats, s.format)
              ? (formats[s.format] ?? 'string')
              : 'string';
          const min = typeof s.minLength === 'number' ? Math.min(s.minLength, 65536) : 0;
          return text
            .padEnd(min, 'x')
            .slice(0, typeof s.maxLength === 'number' ? s.maxLength : undefined);
        }
        case 'integer':
        case 'number':
          return numberValue(s);
        case 'boolean':
          return false;
        case 'array': {
          const size = typeof s.minItems === 'number' ? s.minItems : s.maxItems === 0 ? 0 : 1;
          const items: unknown[] = [];
          for (let i = 0; i < size && remaining > 0; i++) {
            const item = visit(s.items, depth + 1);
            if (item === undefined) break;
            items.push(item);
          }
          return items;
        }
        case 'object': {
          const fields: [string, unknown][] = [];
          for (const [name, child] of Object.entries(isObject(s.properties) ? s.properties : {})) {
            if (remaining <= 0) break;
            const item = visit(child, depth + 1);
            if (item !== undefined) fields.push([name, item]);
          }
          return Object.fromEntries(fields);
        }
        default:
          return null;
      }
    } finally {
      active.delete(target);
    }
  }
  return visit(compiled.schema, 0);
}
