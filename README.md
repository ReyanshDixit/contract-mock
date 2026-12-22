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

Use `loadSpec(filename)` for local `.yaml`, `.yml` and `.json` files. For in-memory text, use `compileSpec(source, 'yaml')` or `compileSpec(source, 'json')`. Compilation is synchronous and throws on invalid input.

- `CompiledSpec.schemas` contains named component schemas. `operations` uses uppercase method and path keys. Each operation exposes effective parameters, optional request body content and responses by exact status, range or `default`.
- Each compiled schema pairs its original schema with an Ajv validator. Pass decoded values. Validation never coerces data, removes properties or inserts defaults. The caller selects a media type and enforces the exposed required flags. Read `validate.errors` immediately after a failure.
- Header names are lowercase. Operation parameters override path-level parameters by location and name. Maps are sorted deterministically and arrays inside schemas retain their declared order. JSON serialization captures metadata and omits validator functions.
- OpenAPI 3.0 uses Draft 4 semantics with `nullable`. OpenAPI 3.1 uses JSON Schema 2020-12. Include `"null"` in a 3.1 type union to allow null. Known formats use `ajv-formats` with fast checks and full calendar and time checks. Custom formats are annotations.

### Reference and pattern limits

JSON Pointer references resolve within a document or to relative files under the entry file's directory. In-memory specs accept only same-document references. Network loading, absolute paths, symlink escapes, dynamic references and named anchors are unsupported. References are scoped by file, without rebasing on nested `$id` values.

Recursive schemas may descend through properties and array items. Cycles that revisit the same data without descending fail at compilation. File loading allows up to 64 documents of 8 MiB each. Document nesting and active same-instance reference traversal are bounded at 128 levels.

Schema patterns run on RE2JS with a 4,096-character limit. Unsupported expressions such as lookahead and backreferences fail during compilation.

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
