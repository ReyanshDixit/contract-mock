import { withContext } from './errors.js';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseDocument } from 'yaml';

export type Fields = Record<string, unknown>;
export type Located = { value: unknown; uri: string };

export function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function object(value: unknown, where: string): Fields {
  if (!isObject(value)) throw new Error(`Expected object at ${where}`);
  return value;
}

export function child(parent: Located, key: string): Located {
  const token = key.replaceAll('~', '~0').replaceAll('/', '~1');
  const container = parent.value;
  const value: unknown = Array.isArray(container)
    ? container[Number(key)]
    : object(container, parent.uri)[key];
  return { value, uri: parent.uri + '/' + encodeURIComponent(token) };
}

export function entries(parent: Located): [string, Located][] {
  if (parent.value === undefined) return [];
  return Object.keys(object(parent.value, parent.uri))
    .sort()
    .map((key) => [key, child(parent, key)]);
}

// Sort maps without changing the order of arrays (notably oneOf and prefixItems).
function canonical(value: unknown, depth = 0): unknown {
  if (depth > 128) throw new Error('Document nesting exceeds 128 levels');
  if (Array.isArray(value)) return value.map((item: unknown) => canonical(item, depth + 1));
  if (isObject(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k], depth + 1)]),
    );
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite number');
  return value;
}

export function parseDocumentText(
  source: string,
  format: 'json' | 'yaml',
  sourceName = 'memory:///openapi',
): unknown {
  return withContext(format === 'json' ? 'INVALID_JSON' : 'INVALID_YAML', sourceName, () => {
    if (Buffer.byteLength(source) > maxDocumentBytes) throw new Error('Document exceeds 8 MiB');
    const json: unknown = format === 'json' ? JSON.parse(source) : undefined;
    const doc = parseDocument(source, { strict: true, uniqueKeys: true, stringKeys: true });
    const issue = doc.errors[0] ?? doc.warnings[0];
    if (issue) throw issue;
    if (format === 'json') return canonical(json);
    const value: unknown = doc.toJS({ maxAliasCount: 50 });
    return canonical(value);
  });
}

const maxDocumentBytes = 8 * 1024 * 1024;

function confinedPath(filename: string, directory: string): string {
  const path = resolve(directory, filename);
  function check(candidate: string) {
    const rel = relative(directory, candidate);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))
      throw new Error(`Reference outside spec directory: ${filename}`);
  }
  check(path);
  const canonicalPath = realpathSync(path);
  check(canonicalPath);
  return canonicalPath;
}

export class Documents {
  readonly root: Located;
  private readonly documents = new Map<string, Located>();
  private readonly directory?: string;

  constructor(value: unknown, path?: string) {
    if (path) this.directory = dirname(path);
    this.root = { value, uri: (path ? pathToFileURL(path).href : 'memory:///openapi') + '#' };
    this.documents.set(this.root.uri, this.root);
  }

  static load(filename: string, rootDirectory?: string): Documents {
    const entry = resolve(rootDirectory ?? '.', filename);
    const directory = rootDirectory === undefined ? dirname(entry) : resolve(rootDirectory);
    const canonicalDirectory = realpathSync(directory);
    const path = confinedPath(relative(directory, entry), canonicalDirectory);
    return new Documents(Documents.read(path), path);
  }

  private static read(path: string): unknown {
    const ext = extname(path).toLowerCase();
    if (!['.json', '.yaml', '.yml'].includes(ext))
      throw new Error(`Unsupported file extension: ${ext}`);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > maxDocumentBytes)
      throw new Error(`Expected regular file up to 8 MiB: ${path}`);
    return parseDocumentText(readFileSync(path, 'utf8'), ext === '.json' ? 'json' : 'yaml', path);
  }

  resolve(from: Located, ref: unknown): Located {
    return withContext(
      'INVALID_REFERENCE',
      from.uri,
      () => this.resolvePointer(from, ref),
      typeof ref === 'string' ? ref : undefined,
    );
  }

  private resolvePointer(from: Located, ref: unknown): Located {
    if (typeof ref !== 'string') throw new Error(`Invalid $ref at ${from.uri}`);
    const [file = '', ...fragments] = ref.split('#');
    if (fragments.length > 1) throw new Error(`Invalid $ref: ${ref}`);
    let uri = from.uri.slice(0, from.uri.indexOf('#') + 1);
    if (file) {
      if (!this.directory || /^(?:[a-z][a-z0-9+.-]*:|[/\\])|[?\\]/i.test(file))
        throw new Error(`Only relative local file references are allowed: ${ref}`);
      const path = confinedPath(fileURLToPath(new URL(file, from.uri)), this.directory);
      uri = pathToFileURL(path).href + '#';
      if (!this.documents.has(uri)) {
        if (this.documents.size >= 64) throw new Error('Too many referenced documents');
        this.documents.set(uri, { value: Documents.read(path), uri });
      }
    }
    let target = this.documents.get(uri);
    if (!target) throw new Error(`Unknown document: ${uri}`);
    const pointer = decodeURIComponent(fragments[0] ?? '');
    if (!pointer) return target;
    if (!pointer.startsWith('/') || /~(?![01])/.test(pointer))
      throw new Error(`Invalid JSON Pointer: ${ref}`);
    for (const part of pointer.slice(1).split('/')) {
      const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
      const data: unknown = target.value;
      if (
        (!isObject(data) && !Array.isArray(data)) ||
        (Array.isArray(data) && !/^(0|[1-9][0-9]*)$/.test(key)) ||
        !Object.hasOwn(data, key)
      )
        throw new Error(`Unresolved $ref: ${ref} at ${from.uri}`);
      target = child(target, key);
    }
    return target;
  }

  dereference(node: Located): Located {
    const visited = new Set<string>();
    while (isObject(node.value) && Object.hasOwn(node.value, '$ref')) {
      if (visited.has(node.uri)) throw new Error(`Circular reference: ${node.uri}`);
      if (visited.size >= 128) throw new Error('Reference depth exceeds 128');
      visited.add(node.uri);
      node = this.resolve(node, node.value.$ref);
    }
    object(node.value, node.uri);
    return node;
  }
}
