# contract-mock

Zero-config, OpenAPI-driven stateful mock server with strict bi-directional request/response contract validation.

The planned CLI will use an OpenAPI document to validate incoming requests, maintain state across calls, and check outgoing responses against the same contract.

## Parser and schema compiler

Phase 1 exposes a TypeScript API in `src/index.ts`. The HTTP server and CLI are still in development.

```ts
import { loadSpec } from './src/index.js';

const spec = loadSpec('./openapi.yaml');
const operation = spec.operations['POST /orders'];
const body = operation?.requestBody?.content['application/json'];

if (body && !body.validate({ items: [] })) {
  console.error(body.validate.errors);
}
```

Use `loadSpec(filename, rootDirectory?)` for local `.yaml`, `.yml` and `.json` files. For untrusted entry filenames, pass a trusted root directory. Relative filenames resolve from that root. Without one, the entry file’s parent is the trust boundary. The loader checks both the resolved path and symlink target before reading. For in-memory text, use `compileSpec(source, 'yaml')` or `compileSpec(source, 'json')`. Compilation is synchronous. A `SpecError` carries a stable `code`, the source file or URI, the original `cause` and, for broken pointers, the offending `reference`. Syntax errors use `INVALID_JSON` or `INVALID_YAML`. Resolution errors use `INVALID_REFERENCE`.

- `CompiledSpec.schemas` contains named component schemas. `operations` uses uppercase method and path keys. Each operation exposes effective parameters, optional request body content and responses by exact status, range or `default`.
- Each compiled schema pairs its original schema with an Ajv validator. Pass decoded values. Path and query parameters convert declared numbers and booleans before validation. Use `parameter.validate(raw)` to check the value and `parameter.decode(raw)` to retrieve the converted scalar. Numeric strings follow JSON number syntax and must produce finite numbers with safe integer values. Boolean strings must be lowercase `true` or `false`. Valid string alternatives retain the original text. Headers, cookies, content parameters and JSON bodies stay strict. Validation never mutates the caller’s input or inserts defaults. The caller selects a media type and enforces the exposed required flags. Read `validate.errors` immediately after a failure.
- Header names are lowercase. Operation parameters override path-level parameters by location and name. Maps are sorted deterministically and arrays inside schemas retain their declared order. Compiled metadata is recursively frozen. JSON serialization captures metadata and omits validator functions.
- OpenAPI 3.0 uses Draft 4 semantics with `nullable`. OpenAPI 3.1 uses JSON Schema 2020-12. Include `"null"` in a 3.1 type union to allow null. Known formats use `ajv-formats` with fast checks and full calendar and time checks. Custom formats are annotations.

### Reference and pattern limits

JSON Pointer references resolve within a document or to relative files under the entry file's directory. In-memory specs accept only same-document references. Network loading, absolute paths, symlink escapes, dynamic references and named anchors are unsupported. References are scoped by file, without rebasing on nested `$id` values.

Recursive schemas may descend through properties and array items. Cycles that revisit the same data without descending fail at compilation. File loading allows up to 64 documents of 8 MiB each. In-memory specs also have an 8 MiB limit. Document nesting, active schema traversal and reference chains are bounded at 128 levels.

Schema patterns run on RE2JS with a 4,096-character limit. Unsupported expressions such as lookahead and backreferences fail during compilation.

Ajv checks decoded values for cycles, nesting beyond 128 levels, and individual strings or keys over 1 MiB in UTF-8 before schema matching. This per-value check cannot enforce a total HTTP body size. The server phase must enforce a 1 MiB limit while reading the request stream.

## In-memory resource store

Create a `MemoryStore` per independent data set. It implements `IResourceStore` and keeps state for the lifetime of that instance.

```ts
import { MemoryStore } from './src/index.js';

const store = new MemoryStore();
const order = await store.create('orders', { status: 'pending', amount: 25 });
await store.patch('orders', order.id, { status: 'paid' });
const page = await store.readCollection('orders', {
  filter: { status: 'paid' },
  sort: { field: 'amount', order: 'desc' },
  limit: 10,
  offset: 0,
});
```

- Creates generate a UUID v4 when the ID is absent. A duplicate ID within one collection raises `ConflictError`. Updates replace all fields and patches merge top-level fields. Both preserve the stored ID.
- Missing reads, updates and patches return `null`. Deleting an absent record returns `false`. Use `clear(type)` for one collection or `clear()` for all collections.
- Each collection processes calls in invocation order. Inputs are cloned before queueing and results are cloned before returning. Use structured-cloneable data without shared memory.
- Filters match all supplied top-level fields by strict equality, including structural equality for nested values. Sorting is stable. Ascending order places booleans before numbers and strings, with strings compared by UTF-16 code unit. Missing and non-sortable values come last in either direction.
- `total` counts matches before pagination. Defaults are offset zero and limit equal to the filtered total. Negative integers clamp to zero. Fractions, non-finite values and unsafe integers raise `RangeError`.

## Architecture

- `src/parser/` loads documents, resolves references and compiles Ajv validators.
- `src/types/` defines `CompiledSpec`, `RouteDefinition`, `ValidationErrorDetail` and `ContractViolation`. The public entry point exports `isContractViolation` to validate the shared error envelope.
- `src/store/` implements the collection queues, snapshots and query operations.
- `tests/unit/` covers the store, compilation, references, tooling and the shared error schema. `tests/integration/` exercises file loading and directory confinement.

The future HTTP layer must return status 400 with a `ContractViolation` body for inbound and outbound validation errors. The server and CLI belong in `src/server/` and `src/cli/` when those phases begin.

## Local development

Use Node.js 22.13+ or 24 LTS with npm. From the repository root, run

```sh
npm ci
npm run typecheck
npm run lint
npm test
```

Run `npm run format` to apply Prettier. Vitest discovers `*.test.ts` under `tests/` and `src/`.
GitHub Actions runs the checks on Node.js 22 and 24 for every pull request and push to `main`.

## License

[MIT](LICENSE)
