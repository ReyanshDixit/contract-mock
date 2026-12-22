import { SpecError } from './errors.js';
import { validator } from './validation.js';
import type { CompiledSchema } from '../types/index.js';
import { child, entries, object, type Fields, type Located, type Documents } from './documents.js';
import { safePattern, validatorEngine } from './dialects.js';

// Keep resolved targets available to schema consumers without turning
// the public, serializable schema metadata into a circular object graph.
const targets = new WeakMap<object, unknown>();
export function referenceTarget(schema: object): unknown {
  return targets.get(schema);
}

const maps = new Set([
  'properties',
  'patternProperties',
  'dependentSchemas',
  '$defs',
  'definitions',
]);
const lists = new Set(['allOf', 'oneOf', 'anyOf', 'prefixItems']);
const singles = new Set([
  'items',
  'contains',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
  'contentSchema',
]);
const sameInstance = new Set([
  'allOf',
  'oneOf',
  'anyOf',
  'not',
  'if',
  'then',
  'else',
  'dependentSchemas',
]);

interface Resource {
  source: Located;
  id: string;
  sameInstanceRefs: Set<Resource>;
  references: Set<Resource>;
  validator?: CompiledSchema;
}

export class Schemas {
  private readonly engine;
  private readonly resources = new Map<string, Resource>();
  private readonly depths = new Map<string, number>();
  private readonly docs: Documents;
  private readonly legacy: boolean;

  constructor(docs: Documents, legacy: boolean) {
    this.docs = docs;
    this.legacy = legacy;
    this.engine = validatorEngine(legacy);
  }

  // Register identity before walking children. Recursive edges stay as Ajv references.
  private register(source: Located, pending: Resource[]): Resource {
    const known = this.resources.get(source.uri);
    if (known) return known;
    const resource = {
      source,
      id: `https://contract-mock.invalid/schema/${String(this.resources.size)}`,
      sameInstanceRefs: new Set<Resource>(),
      references: new Set<Resource>(),
    };
    this.resources.set(source.uri, resource);
    pending.push(resource);
    return resource;
  }

  private normalize(
    node: Located,
    pending: Resource[],
    owner: Resource,
    sameData = true,
  ): boolean | Fields {
    if (typeof node.value === 'boolean') return node.value;
    const raw = object(node.value, node.uri);
    const result = { ...raw };
    if ('$async' in raw || '$dynamicRef' in raw || '$recursiveRef' in raw)
      throw new Error(`Unsupported asynchronous or dynamic schema at ${node.uri}`);
    if ('$ref' in raw) {
      const target = this.register(this.docs.resolve(node, raw.$ref), pending);
      targets.set(raw, target.source.value);
      owner.references.add(target);
      if (sameData) owner.sameInstanceRefs.add(target);
      if (this.legacy) return { $ref: target.id };
      result.$ref = target.id;
    }
    if (this.legacy && raw.type === 'array' && !('items' in raw))
      throw new Error(`OpenAPI 3.0 arrays require items at ${node.uri}`);
    // References have already been scoped to the file containing the schema.
    delete result.$id;
    delete result.id;
    if (result.$schema === 'https://spec.openapis.org/oas/3.1/dialect/base') delete result.$schema;
    if (!this.legacy) delete result.nullable;
    if (typeof raw.pattern === 'string') safePattern(raw.pattern);
    for (const [key, part] of entries(node)) {
      const context = sameData && sameInstance.has(key);
      if (maps.has(key)) {
        result[key] = Object.fromEntries(
          entries(part).map(([name, item]) => {
            if (key === 'patternProperties') safePattern(name);
            return [name, this.normalize(item, pending, owner, context)];
          }),
        );
      } else if (lists.has(key)) {
        if (!Array.isArray(part.value)) throw new Error(`Expected schema array at ${part.uri}`);
        result[key] = part.value.map((_, i) =>
          this.normalize(child(part, String(i)), pending, owner, context),
        );
      } else if (singles.has(key)) {
        result[key] = this.normalize(part, pending, owner, context);
      }
    }
    return result;
  }

  // A cycle through properties/items consumes data. A cycle through allOf or aliases
  // re-enters the same validator on the same input and can never make progress.
  private referenceDepth(resource: Resource, active: Set<string>): number {
    const uri = resource.source.uri;
    if (active.has(uri)) throw new Error(`Circular schema without data descent: ${uri}`);
    const cached = this.depths.get(uri);
    if (cached !== undefined) return cached;
    if (active.size >= 128) throw new Error('Schema reference depth exceeds 128');
    active.add(uri);
    let depth = 1;
    for (const next of resource.sameInstanceRefs) {
      depth = Math.max(depth, 1 + this.referenceDepth(next, active));
    }
    active.delete(uri);
    if (depth > 128) throw new Error('Schema reference depth exceeds 128');
    this.depths.set(uri, depth);
    return depth;
  }

  // Stop before Ajv follows a long chain of distinct schemas through
  // properties/items. Productive back-edges are safe to leave in place.
  private checkTraversal(resource: Resource, visited: Set<string>, depth = 1): void {
    if (visited.has(resource.source.uri)) return;
    if (depth > 128) throw new Error('Schema reference depth exceeds 128');
    visited.add(resource.source.uri);
    for (const next of resource.references) this.checkTraversal(next, visited, depth + 1);
  }

  compile(node: Located): CompiledSchema {
    const pending: Resource[] = [];
    const root = this.register(node, pending);
    if (root.validator) return root.validator;
    try {
      // Iterating the growing queue also visits files discovered during normalization.
      for (const resource of pending) {
        const schema = this.normalize(resource.source, pending, resource);
        this.engine.addSchema(schema, resource.id);
      }
      for (const resource of pending) this.referenceDepth(resource, new Set());
      this.checkTraversal(root, new Set());
      const validate = this.engine.compile({
        allOf: [{ contractMockBoundedInput: true }, { $ref: root.id }],
      });
      root.validator = {
        schema: typeof node.value === 'boolean' ? node.value : object(node.value, node.uri),
        validate: validator(validate),
      };
      return root.validator;
    } catch (error) {
      if (error instanceof SpecError) throw error;
      throw new SpecError('INVALID_SCHEMA', node.uri, error);
    }
  }
}
