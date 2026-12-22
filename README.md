# contract-mock

Zero-config, OpenAPI-driven stateful mock server with strict bi-directional request/response contract validation.

## Run the HTTP server from TypeScript

```ts
import { createMockServer, loadSpec, MemoryStore } from './src/index.js';

const store = new MemoryStore();
const server = createMockServer(loadSpec('./openapi.yaml'), store);
const address = await server.listen(4000, '127.0.0.1');
console.log(address.port);
```

Use port `0` for an ephemeral test port. Call `await server.close()` during teardown. Each request follows seven steps.

1. Match the path by segment with RE2JS, preferring static segments, then check the method. Missing paths return 404. Unsupported methods return 405 and an `Allow` header.
2. Stream POST, PUT and PATCH bodies with a 1,048,576-byte ceiling. Oversized requests return 413 and invalid JSON returns 400.
3. Check parameters, headers and JSON bodies with the compiled validators. Inbound failures return 400.
4. Run the store operation. POST normally returns 201, duplicate IDs return 409, and successful DELETE returns an empty 204. Nested collections use parent IDs in their store keys.
5. Generate transient JSON for read-only routes and unseeded collections. The generator prefers examples and defaults, then enum values and type-based data. It bounds expansion to 32 levels and 2,048 visits. Filter misses, zero limits and out-of-range pages remain empty. Pass `{ fallback: false }` as the third factory argument to disable generated success data.
6. Validate the selected response payload using the exact status, status range or default schema. An invalid stored result or generated example returns 500 with outbound details. Writes precede response validation and are not rolled back.
7. Serialize JSON with its content type. Responses declared without content have no body.

For `/users/{id}`, missing records return 404 when the item supports writes, the collection supports POST, or the operation declares 404. Otherwise a read-only item may use fallback. Collection endpoints return arrays or a page object if the schema declares an `items` property. Query options include `?active=true&sort=age:desc&limit=10&offset=0`, `filter[name]=Anna` and a JSON object in `filter`. Declared query parameters use their OpenAPI types.

## Parser and schema compiler

The parser and HTTP server are exported from `src/index.ts`.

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

Ajv checks decoded values for cycles, nesting beyond 128 levels, and individual strings or keys over 1 MiB in UTF-8 before schema matching. This per-value check cannot enforce a total HTTP body size. The HTTP server separately enforces the total byte limit while reading the request stream.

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
- `tests/unit/` covers the store, compilation, references, tooling and the shared error schema. `tests/integration/` exercises file loading, directory confinement and real HTTP requests.

The HTTP layer in `src/server/` uses the same `ContractViolation` envelope for inbound (400) and outbound (500) failures.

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
