import type { IncomingMessage } from 'node:http';
import { isObject } from '../parser/documents.js';
import type {
  CollectionQueryOptions,
  CompiledSchema,
  ValidationErrorDetail,
  Validator,
} from '../types/index.js';
import type { MatchedRoute } from './router.js';
import { resolveSchema } from './mockGenerator.js';

type Location = ValidationErrorDetail['location'];
export const MAX_BODY_BYTES = 1048576;

export class InvalidInput extends Error {
  readonly details: ValidationErrorDetail[];
  constructor(location: Location, field: string, message: string) {
    super(message);
    this.details = [{ location, field, message }];
  }
}
export class PayloadTooLarge extends Error {}

export async function readBody(req: IncomingMessage): Promise<unknown> {
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) throw new PayloadTooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  // Leave the socket writable long enough to send 413 on a chunked request.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) throw new Error('Expected a byte stream');
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new PayloadTooLarge();
    chunks.push(chunk);
  }
  if (!size) return undefined;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    throw new InvalidInput('body', '$', 'Malformed JSON');
  }
}

export function validate(
  check: Validator,
  value: unknown,
  location: Location,
  field: string,
): ValidationErrorDetail[] {
  if (check(value)) return [];
  const errors = check.errors;
  if (!errors?.length) return [{ location, field, message: 'Invalid value' }];
  return errors.map((error) => {
    const parts = error.instancePath
      .split('/')
      .slice(1)
      .map((p) => p.replaceAll('~1', '/').replaceAll('~0', '~'));
    const extra: unknown = error.params.missingProperty ?? error.params.additionalProperty;
    if (typeof extra === 'string') parts.push(extra);
    if (location !== 'body') parts.unshift(field);
    return { location, field: parts.join('.') || field, message: error.message ?? 'Invalid value' };
  });
}

export function jsonSchema(
  content: Readonly<Record<string, CompiledSchema>>,
): CompiledSchema | undefined {
  return (
    content['application/json'] ??
    Object.entries(content).find(([key]) => key.endsWith('+json'))?.[1] ??
    content['*/*']
  );
}

export function inbound(
  req: IncomingMessage,
  match: MatchedRoute,
  query: URLSearchParams,
  body: unknown,
  strict = true,
) {
  const details: ValidationErrorDetail[] = [];
  const decoded = new Map<string, unknown>();
  for (const [key, value] of query) decoded.set(key, value);
  if (!strict) {
    for (const p of match.route.parameters) {
      if (p.in === 'query' && decoded.has(p.name))
        decoded.set(p.name, p.decode(decoded.get(p.name)));
    }
    return { details, decoded };
  }
  const cookies = new URLSearchParams((req.headers.cookie ?? '').replace(/; */g, '&'));
  for (const p of match.route.parameters) {
    const location = p.in === 'cookie' ? 'header' : p.in;
    let value: unknown;
    if (p.in === 'path')
      value = Object.hasOwn(match.params, p.name) ? match.params[p.name] : undefined;
    if (p.in === 'header') value = req.headers[p.name];
    if (p.in === 'cookie') value = cookies.get(p.name) ?? undefined;
    if (p.in === 'query') {
      const values = query.getAll(p.name);
      if (values.length)
        value = values.length > 1 || resolveSchema(p.schema).type === 'array' ? values : values[0];
    }
    if (value === undefined) {
      if (p.required) details.push({ location, field: p.name, message: 'is required' });
      continue;
    }
    const issues = validate(p.validate, value, location, p.name);
    details.push(...issues);
    if (p.in === 'query' && !issues.length) decoded.set(p.name, p.decode(value));
  }
  const request = match.route.requestBody;
  if (body === undefined) {
    if (request?.required) details.push({ location: 'body', field: '$', message: 'is required' });
  } else if (request) {
    const media =
      req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? 'application/json';
    const schema = Object.hasOwn(request.content, media)
      ? request.content[media]
      : request.content['*/*'];
    if (schema) details.push(...validate(schema.validate, body, 'body', '$'));
    else
      details.push({
        location: 'header',
        field: 'content-type',
        message: 'Unsupported request media type',
      });
  }
  return { details, decoded };
}

export function collectionOptions(query: Map<string, unknown>): CollectionQueryOptions {
  const options: CollectionQueryOptions = {};
  const filters = new Map<string, unknown>();
  for (const [key, value] of query) {
    if (key === 'limit' || key === 'offset') {
      const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)
        throw new InvalidInput('query', key, 'must be a non-negative integer');
      options[key] = n;
    } else if (key === 'sort') {
      const [field, order, ...rest] = typeof value === 'string' ? value.split(':') : [];
      if (!field || rest.length || (order !== 'asc' && order !== 'desc'))
        throw new InvalidInput('query', key, 'expected field:asc or field:desc');
      options.sort = { field, order };
    } else if (key === 'filter') {
      let filter: unknown = value;
      if (typeof value === 'string') {
        try {
          filter = JSON.parse(value);
        } catch {
          throw new InvalidInput('query', key, 'expected a JSON object');
        }
      }
      if (!isObject(filter)) throw new InvalidInput('query', key, 'expected a JSON object');
      for (const [name, v] of Object.entries(filter)) filters.set(name, v);
    } else filters.set(/^filter\[([^\]]+)\]$/.exec(key)?.[1] ?? key, value);
  }
  if (filters.size) options.filter = Object.fromEntries(filters);
  return options;
}
