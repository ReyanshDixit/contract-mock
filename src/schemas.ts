import type { ValidateFunction } from 'ajv';
import { child, entries, object, type Fields, type Located, type Documents } from './documents.js';
import { safePattern, validatorEngine } from './dialects.js';

export interface CompiledSchema {
  readonly schema: boolean | Fields;
  readonly validate: ValidateFunction;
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
}

export class Schemas {
  private readonly engine;
  private readonly resources = new Map<string, Resource>();
  private readonly checked = new Set<Resource>();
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
    };
    this.resources.set(source.uri, resource);
    pending.push(resource);
    return resource;
  }

  private normalize(node: Located, pending: Resource[], owner?: Resource): boolean | Fields {
    if (typeof node.value === 'boolean') return node.value;
    const raw = object(node.value, node.uri);
    const result = { ...raw };
    if ('$async' in raw || '$dynamicRef' in raw || '$recursiveRef' in raw)
      throw new Error(`Unsupported asynchronous or dynamic schema at ${node.uri}`);
    if ('$ref' in raw) {
      const target = this.register(this.docs.resolve(node, raw.$ref), pending);
      owner?.sameInstanceRefs.add(target);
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
      const context = sameInstance.has(key) ? owner : undefined;
      if (maps.has(key)) {
        result[key] = Object.fromEntries(
          entries(part).map(([name, item]) => {
            if (key === 'patternProperties') safePattern(name);
            return [name, this.normalize(item, pending, context)];
          }),
        );
      } else if (lists.has(key)) {
        if (!Array.isArray(part.value)) throw new Error(`Expected schema array at ${part.uri}`);
        result[key] = part.value.map((_, i) =>
          this.normalize(child(part, String(i)), pending, context),
        );
      } else if (singles.has(key)) {
        result[key] = this.normalize(part, pending, context);
      }
    }
    return result;
  }

  // A cycle through properties/items consumes data. A cycle through allOf or aliases
  // re-enters the same validator on the same input and can never make progress.
  private assertProductive(resource: Resource, active: Set<Resource>) {
    if (this.checked.has(resource)) return;
    if (active.has(resource))
      throw new Error(`Circular schema without data descent: ${resource.source.uri}`);
    if (active.size >= 128) throw new Error('Schema reference depth exceeds 128');
    active.add(resource);
    for (const next of resource.sameInstanceRefs) this.assertProductive(next, active);
    active.delete(resource);
    this.checked.add(resource);
  }

  compile(node: Located): CompiledSchema {
    const pending: Resource[] = [];
    const root = this.register(node, pending);
    try {
      // Iterating the growing queue also visits files discovered during normalization.
      for (const resource of pending) {
        const schema = this.normalize(resource.source, pending, resource);
        this.engine.addSchema(schema, resource.id);
      }
      for (const resource of pending) this.assertProductive(resource, new Set());
      const validate = this.engine.getSchema(root.id);
      if (!validate) throw new Error('Schema registration failed');
      return {
        schema: typeof node.value === 'boolean' ? node.value : object(node.value, node.uri),
        validate,
      };
    } catch (error) {
      throw new Error(
        `Invalid schema at ${node.uri}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
}
