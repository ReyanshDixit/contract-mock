<p align="center">
  <img src="assets/logo.svg" width="112" height="112" alt="contract-mock logo">
</p>
<h1 align="center">contract-mock</h1>
<p align="center">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&amp;logo=typescript&amp;logoColor=white">
  <img alt="Node.js 20+" src="https://img.shields.io/badge/Node.js-20%2B-43853D?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white">
  <img alt="OpenAPI 3.0 and 3.1" src="https://img.shields.io/badge/OpenAPI-3.0%20%7C%203.1-527A20?style=flat-square&amp;logo=openapiinitiative&amp;logoColor=white">
  <img alt="AJV" src="https://img.shields.io/badge/AJV-45348F?style=flat-square&amp;logo=ajv&amp;logoColor=white">
  <img alt="Vitest" src="https://img.shields.io/badge/Vitest-486A18?style=flat-square&amp;logo=vitest&amp;logoColor=white">
  <a href="https://github.com/ReyanshDixit/contract-mock/actions/workflows/ci.yml"><img alt="Build" src="https://github.com/ReyanshDixit/contract-mock/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-087B76?style=flat-square"></a>
</p>

Run a stateful JSON API from an OpenAPI document. Create a record, read it back, and catch mismatches in both frontend requests and server responses before they reach your application.

<h2 align="center">30-second quickstart</h2>

Use Node.js 20.19+ and npm to build from source. The compiled CLI runs on Node.js 20 or later. These commands run the local package with `npx` and require no global installation.

```sh
git clone https://github.com/ReyanshDixit/contract-mock.git
cd contract-mock
npm ci
npm run build
npx --yes . --spec examples/users.yaml
```

In another terminal, create a user and fetch the collection. Both calls use the same in-memory store.

```sh
curl -i http://127.0.0.1:4000/users \
  -H 'Content-Type: application/json' \
  -d '{"name":"Ada","email":"ada@example.org"}'

curl -s 'http://127.0.0.1:4000/users?sort=name:asc&limit=10'
```

The first call returns `201` with a generated UUID. The second returns an array containing Ada. Replace [examples/users.yaml](examples/users.yaml) with your own local spec. Press Ctrl+C to stop the server and discard its data.

<h2 align="center">CLI reference</h2>

| Flag                     | Default     | Behavior                                                                         |
| ------------------------ | ----------- | -------------------------------------------------------------------------------- |
| `--spec <file>`          | Required    | Load a local OpenAPI 3.0 or 3.1 document in YAML, YML or JSON.                   |
| `--port <number>`        | `4000`      | Accept integers from 0 to 65535. Use 0 to select an available port.              |
| `--host <address>`       | `127.0.0.1` | Set the bind address. Keep the loopback default for local development.           |
| `--strict [true\|false]` | `true`      | Enforce inbound and outbound schemas. Use `--strict=false` to relax both checks. |
| `--watch`                | Off         | Reload the entry spec on save and keep in-memory records.                        |
| `--no-cors`              | Off         | Disable automatic CORS headers and preflight handling.                           |
| `--quiet`                | Off         | Suppress startup and successful request logs. Errors still go to stderr.         |
| `--help`                 | Off         | Print usage and exit without loading a spec.                                     |
| `--version`              | Off         | Print the package version and exit.                                              |

Startup shows the resolved spec path, operation count, strict setting and bound URL. Each request logs the method, matched template, status and elapsed milliseconds. Set `NO_COLOR=1` for plain output. Redirected output is always plain. With `--quiet`, choose a known port if you need to discover the URL.

Invalid flags, startup file errors, broken references and bind failures exit nonzero. For `EADDRINUSE`, select a different port or pass `--port 0`. SIGINT and SIGTERM stop accepting connections, allow active requests up to 1.5 seconds to finish, then close remaining connections.

With `--watch`, saves to the entry file are grouped over 200 ms, including editor file replacements. New requests use the updated contract on the same port. Invalid edits print a diagnostic and leave the last valid contract active. After editing an external reference, save the entry file to reload it.

<h2 align="center">Browser access and diagnostics</h2>

- Open `GET /` to see the server status and each registered method and path. A declared `GET /` takes precedence.
- `GET /__health` reports listener uptime and the active contract, for example `{"status":"ok","routes":6,"strict":true,"uptimeSeconds":12}`.
- An undeclared `GET /favicon.ico` returns a silent `204`. An explicit favicon path uses normal routing.
- Local browser clients can read successes and errors from any origin without credentials. CORS preflights return `204` and allow requested headers. Use `--no-cors` to turn off this behavior.

<h2 align="center">Catch a frontend mistake</h2>

The example API requires a string for `name`. Sending a number from a frontend produces HTTP `400 Bad Request` before any write occurs.

```js
const response = await fetch('http://127.0.0.1:4000/users', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 42 }),
});
console.log(response.status, await response.json());
```

```json
{
  "error": "CONTRACT_VIOLATION",
  "direction": "inbound",
  "path": "/users",
  "method": "POST",
  "details": [
    {
      "location": "body",
      "field": "name",
      "message": "must be string"
    }
  ]
}
```

The terminal includes the same reason alongside the request timing.

```text
POST /users 400 1.24 ms
  CONTRACT_VIOLATION (inbound)
  - body name: must be string
```

A stored record or generated response that fails validation returns HTTP `500` with `"direction": "outbound"`. Writes happen before response validation and are not rolled back.

<h2 align="center">Stateful behavior</h2>

| Request              | Behavior                                                                          |
| -------------------- | --------------------------------------------------------------------------------- |
| `POST /users`        | Create a record with a supplied string ID or a UUID v4. Duplicate IDs return 409. |
| `GET /users/{id}`    | Read a record. A missing CRUD item returns 404.                                   |
| `GET /users`         | Return an array or a page object when the schema declares an `items` property.    |
| `PUT /users/{id}`    | Replace all fields except the stored ID.                                          |
| `PATCH /users/{id}`  | Merge top-level fields while preserving the ID.                                   |
| `DELETE /users/{id}` | Remove the record and return an empty 204.                                        |

Collections process operations in arrival order. Inputs and outputs are cloned to isolate callers. Nested collections are scoped by parent IDs. State lasts for one server process.

- **Filter** with exact top-level matches such as `?name=Ada`, `?filter[name]=Ada` or a URL-encoded JSON object in `filter`. Declared scalar query parameters use their OpenAPI types.
- **Sort** with `?sort=name:asc` or `?sort=name:desc`. Ties retain insertion order and missing values sort last.
- **Page** with `?offset=10&limit=5`. The page total counts matches before slicing. A zero limit returns no rows. HTTP pagination requires non-negative safe integers.

<h2 align="center">Request and response pipeline</h2>

1. **Route** by segment, preferring static paths over parameters. Unknown paths return 404 and unsupported methods return 405 with an `Allow` header.
2. **Parse** UTF-8 JSON on POST, PUT and PATCH. Invalid JSON returns 400. Requests over 1 MiB return 413, including chunked uploads.
3. **Validate inputs** against compiled Ajv schemas for path and query parameters, headers, cookies and JSON bodies. Declared numeric and Boolean path and query strings can be decoded. JSON bodies retain their original types.
4. **Execute** the appropriate operation against the in-memory store.
5. **Generate** deterministic fallback data for read-only operations or unseeded, unfiltered collections. Examples and defaults take priority, followed by enum and type-based values. Generated values are never saved. Filter misses and empty pages stay empty.
6. **Validate outputs** against the exact response status, then a matching status range or the default schema. The generator has a finite recursion budget and cannot satisfy every schema. Strict mode reports incompatible results.
7. **Send** JSON with its content type or an empty response for a body-free contract.

Relaxed mode still requires a valid spec, valid JSON, bounded request bodies, valid pagination and object-shaped CRUD writes. The server is intended for development with trusted local specs. It does not provide authentication or persistent storage.

<h2 align="center">OpenAPI support and boundaries</h2>

The compiler handles `allOf`, `oneOf`, `anyOf`, enums, required fields and formats. Use `nullable` in OpenAPI 3.0 and a type union containing `"null"` in 3.1. RE2JS evaluates schema patterns with a 4,096-character limit. Lookaround and backreferences are unsupported.

The CLI rejects parent traversal in `--spec`. Relative entry paths stay inside the working directory. Absolute paths explicitly select the entry directory. JSON Pointer references may load relative files inside the entry file’s directory. Network references, symlink escapes and reference cycles without data descent fail during compilation. Recursive models such as a tree of children are allowed. File loading is bounded to 64 documents of 8 MiB each.

<h2 align="center">Develop and verify</h2>

```sh
npm ci
npm run build
npm run typecheck
npm run lint
npm test
npm pack --dry-run
```

The build runs strict TypeScript compilation and bundles the executable and its dependencies into `dist/`. Run `dist/cli/index.js --help` directly on Unix. Tests rebuild the binary and launch it as a child process against real ephemeral HTTP ports. The package includes the CLI, license notices, example spec, logo and README.

To verify the tarball locally without publishing, run the following from the checkout.

```sh
archive=$(npm pack --silent)
npx --yes --package="./$archive" contract-mock --spec examples/users.yaml --port 0
```

For source-level use, `src/index.ts` exports `loadSpec`, `compileSpec`, `MemoryStore` and `createMockServer`. The npm artifact ships the executable. The source tree contains the reusable TypeScript modules.

<h2 align="center">License</h2>

[MIT](LICENSE). Bundled dependency licenses are included in `dist/THIRD_PARTY_LICENSES.txt`.
