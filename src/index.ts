import { realpathSync } from 'node:fs';
import { Documents, child, entries, object, parseDocumentText, type Located } from './documents.js';
import { validateDocument } from './dialects.js';
import { Schemas, type CompiledSchema } from './schemas.js';

export type { CompiledSchema } from './schemas.js';
type Table<T> = Readonly<Record<string, T>>;
type Content = Table<CompiledSchema>;
type Location = 'query' | 'path' | 'header' | 'cookie';

export interface Parameter extends CompiledSchema {
  readonly name: string;
  readonly in: Location;
  readonly required: boolean;
  readonly mediaType?: string;
}

export interface Operation {
  readonly operationId?: string;
  readonly parameters: readonly Parameter[];
  readonly requestBody?: { required: boolean; content: Content };
  readonly responses: Table<{ content: Content; headers: Table<Parameter> }>;
}

export interface CompiledSpec {
  readonly openapi: string;
  readonly schemas: Table<CompiledSchema>;
  readonly operations: Table<Operation>;
}

const methods = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'];

function table<T>(node: Located, build: (value: Located, key: string) => T): Table<T> {
  return Object.fromEntries(
    entries(node)
      .filter(([key]) => !key.startsWith('x-'))
      .map(([key, value]) => [key, build(value, key)]),
  );
}

function compile(docs: Documents): CompiledSpec {
  const openapi = validateDocument(docs.root.value);
  const schemas = new Schemas(docs, openapi.startsWith('3.0.'));
  const ids = new Set<string>();
  const operations: [string, Operation][] = [];
  const components = child(docs.root, 'components');
  const models: Table<CompiledSchema> =
    components.value === undefined
      ? {}
      : Object.fromEntries(
          entries(child(components, 'schemas')).map(([name, item]) => [
            name,
            schemas.compile(item),
          ]),
        );

  function content(parent: Located): Content {
    return table(child(parent, 'content'), (media) => {
      const schema = child(media, 'schema');
      return schemas.compile(schema.value === undefined ? { ...schema, value: {} } : schema);
    });
  }

  function parameter(source: Located, header?: string): Parameter {
    const node = docs.dereference(source);
    const fields = object(node.value, node.uri);
    const location = header === undefined ? fields.in : 'header';
    const name = header ?? fields.name;
    if (
      typeof name !== 'string' ||
      !name ||
      (location !== 'path' &&
        location !== 'query' &&
        location !== 'header' &&
        location !== 'cookie')
    )
      throw new Error(`Invalid parameter at ${node.uri}`);
    if (location === 'path' && fields.required !== true)
      throw new Error(`Path parameter ${name} must be required`);
    const base = {
      name: location === 'header' ? name.toLowerCase() : name,
      in: location,
      required: fields.required === true,
    } as const;
    if ('content' in fields) {
      const media = Object.entries(content(node));
      const first = media[0];
      if (!first || media.length !== 1 || 'schema' in fields)
        throw new Error(`Expected one parameter media type at ${node.uri}`);
      return { ...base, mediaType: first[0], ...first[1] };
    }
    return { ...base, ...schemas.compile(child(node, 'schema')) };
  }

  function parameters(path: string, item: Located, op: Located): Parameter[] {
    const effective = new Map<string, Parameter>();
    for (const parent of [item, op]) {
      const list = child(parent, 'parameters');
      if (list.value === undefined) continue;
      if (!Array.isArray(list.value)) throw new Error(`Expected parameters array at ${list.uri}`);
      const seen = new Set<string>();
      for (let i = 0; i < list.value.length; i++) {
        const p = parameter(child(list, String(i)));
        const key = p.in + ':' + p.name;
        if (seen.has(key)) throw new Error(`Duplicate parameter ${key}`);
        seen.add(key);
        effective.set(key, p);
      }
    }
    const names = new Set(Array.from(path.matchAll(/\{([^{}]+)\}/g), (match) => match[1]));
    for (const name of names)
      if (!effective.has('path:' + String(name)))
        throw new Error(`Missing path parameter ${String(name)} in ${path}`);
    for (const p of effective.values())
      if (p.in === 'path' && !names.has(p.name))
        throw new Error(`Unexpected path parameter ${p.name} in ${path}`);
    return [...effective].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => p);
  }

  function response(source: Located, status?: string) {
    if (status !== undefined && !/^(?:default|[1-5](?:[0-9]{2}|XX))$/.test(status))
      throw new Error(`Invalid response status: ${status}`);
    const node = docs.dereference(source);
    if (typeof object(node.value, node.uri).description !== 'string')
      throw new Error(`Missing response description at ${node.uri}`);
    const headers = Object.fromEntries(
      entries(child(node, 'headers')).map(([name, value]) => [
        name.toLowerCase(),
        parameter(value, name),
      ]),
    );
    return { headers, content: content(node) };
  }

  function requestBody(source: Located) {
    const body = docs.dereference(source);
    const fields = object(body.value, body.uri);
    const media = content(body);
    if (!Object.keys(media).length) throw new Error(`Missing request body content at ${body.uri}`);
    return { required: fields.required === true, content: media };
  }

  // Unused components still belong to the contract. Check their references
  // and schemas even when no path currently consumes them.
  if (components.value !== undefined) {
    for (const [, node] of entries(child(components, 'parameters'))) parameter(node);
    for (const [name, node] of entries(child(components, 'headers'))) parameter(node, name);
    for (const [, node] of entries(child(components, 'requestBodies'))) requestBody(node);
    for (const [, node] of entries(child(components, 'responses'))) response(node);
    for (const [, node] of entries(child(components, 'pathItems'))) docs.dereference(node);
  }

  for (const [path, source] of entries(child(docs.root, 'paths'))) {
    if (path.startsWith('x-')) continue;
    const item = docs.dereference(source);
    for (const method of methods) {
      const op = child(item, method);
      if (op.value === undefined) continue;
      const fields = object(op.value, op.uri);
      const id = fields.operationId;
      if (id !== undefined) {
        if (typeof id !== 'string' || ids.has(id))
          throw new Error(`Invalid or duplicate operationId at ${op.uri}`);
        ids.add(id);
      }

      const responses = table(child(op, 'responses'), response);
      if (!Object.keys(responses).length) throw new Error(`Missing responses at ${op.uri}`);
      operations.push([
        method.toUpperCase() + ' ' + path,
        {
          ...(typeof id === 'string' ? { operationId: id } : {}),
          parameters: parameters(path, item, op),
          ...('requestBody' in fields
            ? { requestBody: requestBody(child(op, 'requestBody')) }
            : {}),
          responses,
        },
      ]);
    }
  }
  return { openapi, schemas: models, operations: Object.fromEntries(operations) };
}

export function compileSpec(source: string, format: 'json' | 'yaml' = 'yaml'): CompiledSpec {
  return compile(new Documents(parseDocumentText(source, format)));
}

export function loadSpec(filename: string): CompiledSpec {
  const path = realpathSync(filename);
  return compile(new Documents(Documents.read(path), path));
}
