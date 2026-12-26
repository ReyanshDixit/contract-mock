<div align="center">

<img src="docs/banner.svg" width="100%" alt="contract-mock: stateful OpenAPI mock server with bidirectional contract checks">

<img src="assets/logo.svg" width="72" height="72" alt="contract-mock logo">

# contract-mock

**Run a stateful JSON API from an OpenAPI document.** Create a record, read it back, and catch mismatches in both frontend requests and server responses before they reach your application.

<p>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&amp;logo=typescript&amp;logoColor=white">
  <img alt="Node.js 20+" src="https://img.shields.io/badge/Node.js-20%2B-43853D?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white">
  <img alt="OpenAPI 3.0 and 3.1" src="https://img.shields.io/badge/OpenAPI-3.0%20%7C%203.1-527A20?style=flat-square&amp;logo=openapiinitiative&amp;logoColor=white">
  <img alt="AJV" src="https://img.shields.io/badge/AJV-45348F?style=flat-square&amp;logo=ajv&amp;logoColor=white">
  <img alt="Vitest" src="https://img.shields.io/badge/Vitest-486A18?style=flat-square&amp;logo=vitest&amp;logoColor=white">
  <a href="https://github.com/ReyanshDixit/contract-mock/actions/workflows/ci.yml"><img alt="Build" src="https://github.com/ReyanshDixit/contract-mock/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-087B76?style=flat-square"></a>
</p>

<p>
  <a href="#overview">Overview</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#cli-usage">CLI Usage</a> ·
  <a href="#contract-validation">Contract Validation</a> ·
  <a href="#docs">Docs</a>
</p>

</div>

## Overview

`contract-mock` compiles a local OpenAPI 3.0 or 3.1 document and serves the declared operations over HTTP. Collection writes land in an in-memory store. Later reads return those records. Strict mode validates inbound parameters, headers, cookies, and JSON bodies, then validates the outbound payload against the declared response schema.

The CLI binds to `127.0.0.1:4000` by default. State lasts for one process. The server is intended for local development with trusted specs. It does not provide authentication or persistent storage.

| Capability         | Behavior                                                               |
| ------------------ | ---------------------------------------------------------------------- |
| Spec loading       | Local `.yaml`, `.yml`, or `.json` OpenAPI 3.0 and 3.1 documents        |
| Stateful CRUD      | `POST`, `GET`, `PUT`, `PATCH`, and `DELETE` against an in-memory store |
| Collection queries | Exact filters, typed sort, and `offset` / `limit` pagination           |
| Contract checks    | Inbound failures return `400`; outbound failures return `500`          |
| Watch mode         | Reload the entry spec on save and keep stored records                  |
| Browser access     | CORS and preflight handling, with `--no-cors` to disable them          |

## Architecture

Each request is matched, parsed, validated, executed, and checked again before a JSON body is sent.

```mermaid
flowchart TD
  client[Client request] --> route[Match method and path]
  route -->|Unknown path| notFound[404 NOT_FOUND]
  route -->|Unsupported method| notAllowed[405 METHOD_NOT_ALLOWED]
  route --> parse[Parse bounded UTF-8 JSON]
  parse -->|Malformed JSON| inbound[400 CONTRACT_VIOLATION inbound]
  parse -->|Body over 1 MiB| tooLarge[413 PAYLOAD_TOO_LARGE]
  parse --> inboundCheck{Strict inbound validation}
  inboundCheck -->|Schema mismatch| inbound
  inboundCheck -->|Accepted| execute[Execute store operation]
  execute -->|Duplicate ID| conflict[409 CONFLICT]
  execute -->|Missing CRUD item| missing[404]
  execute --> generate[Use stored data or generated fallback]
  generate --> outboundCheck{Strict outbound validation}
  outboundCheck -->|Schema mismatch| outbound[500 CONTRACT_VIOLATION outbound]
  outboundCheck -->|Accepted| send[Send JSON or empty 204]
```

The compiler turns the OpenAPI document into frozen route contracts and Ajv validators. The HTTP server owns routing, body limits, CORS, and diagnostics. The memory store serializes operations per collection and clones records on the way in and out.

## Quick Start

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

Startup prints the resolved spec path, operation count, strict setting, and bound URL:

```text
Spec: /path/to/contract-mock/examples/users.yaml
Routes: 6
Strict: true
Listening: http://127.0.0.1:4000
```

## CLI Usage

```sh
contract-mock --spec <file> [options]
```

After a local build, the same flags work with `npx --yes . --spec examples/users.yaml` or `dist/cli/index.js --help` on Unix.

| Flag                     | Default     | Behavior                                                                         |
| ------------------------ | ----------- | -------------------------------------------------------------------------------- |
| `--spec <file>`          | Required    | Load a local OpenAPI 3.0 or 3.1 document in YAML, YML, or JSON.                  |
| `--port <number>`        | `4000`      | Accept integers from 0 to 65535. Use 0 to select an available port.              |
| `--host <address>`       | `127.0.0.1` | Set the bind address. Keep the loopback default for local development.           |
| `--strict [true\|false]` | `true`      | Enforce inbound and outbound schemas. Use `--strict=false` to relax both checks. |
| `--watch`                | Off         | Reload the entry spec on save and keep in-memory records.                        |
| `--no-cors`              | Off         | Disable automatic CORS headers and preflight handling.                           |
| `--quiet`                | Off         | Suppress startup and successful request logs. Errors still go to stderr.         |
| `--help`                 | Off         | Print usage and exit without loading a spec.                                     |
| `--version`              | Off         | Print the package version and exit.                                              |

Each request logs the method, matched template, status, and elapsed milliseconds. Set `NO_COLOR=1` for plain output. Redirected output is always plain. With `--quiet`, choose a known port if you need to discover the URL.

Invalid flags, startup file errors, broken references, and bind failures exit nonzero. For `EADDRINUSE`, select a different port or pass `--port 0`. SIGINT and SIGTERM stop accepting connections, allow active requests up to 1.5 seconds to finish, then close remaining connections.

<details>
<summary>CLI option notes</summary>

- Duplicate flags are rejected.
- `--strict` without a value is treated as `--strict=true`. `--strict` also accepts a following `true` or `false`.
- `--spec` cannot contain parent traversal (`..`). Relative entry paths stay inside the working directory. Absolute paths select the entry directory explicitly.
- `--host` rejects empty values and addresses that contain whitespace, slashes, or NUL.
- `--watch` groups saves to the entry file over 200 ms, including editor file replacements. New requests use the updated contract on the same port. Invalid edits print a diagnostic and leave the last valid contract active. After editing an external reference, save the entry file to reload it.

</details>

<details>
<summary>Watch mode example</summary>

```sh
npx --yes . --spec examples/users.yaml --watch
```

Create a record, edit the spec, and save. Existing records remain available if the item route is still declared. A broken edit keeps the previous valid contract and the stored rows.

</details>

## Contract Validation

Strict mode is the default. Inbound checks cover path and query parameters, headers, cookies, and JSON bodies. Outbound checks use the exact response status, then a matching status range, then the default schema.

### Catch a frontend mistake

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

Relaxed mode still requires a valid spec, valid JSON, bounded request bodies, valid pagination, and object-shaped CRUD writes. Declared numeric and Boolean path and query strings can be decoded. JSON bodies retain their original types.

<details>
<summary>OpenAPI request and response examples</summary>

The bundled [examples/users.yaml](examples/users.yaml) document is OpenAPI 3.1.0. `POST /users` requires `name`. Successful creates return `201` with a `User` schema that requires `id` and `name`. Item reads use a UUID path parameter.

```yaml
openapi: 3.1.0
info:
  title: Users
  version: 1.0.0
paths:
  /users:
    post:
      requestBody:
        required: true
        content:
          application/json:
            schema:
              allOf:
                - $ref: '#/components/schemas/Fields'
                - required: [name]
      responses:
        '201':
          description: A user
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
```

A valid create:

```sh
curl -i http://127.0.0.1:4000/users \
  -H 'Content-Type: application/json' \
  -d '{"name":"Ada","email":"ada@example.org"}'
```

A missing required field returns `400` with `must have required property 'name'`. An unsupported request media type is also an inbound violation.

</details>

<details>
<summary>OpenAPI support and boundaries</summary>

The compiler handles `allOf`, `oneOf`, `anyOf`, enums, required fields, and formats. Use `nullable` in OpenAPI 3.0 and a type union containing `"null"` in 3.1. OpenAPI 3.0 arrays require `items`. RE2JS evaluates schema patterns with a 4,096-character limit. Lookaround and backreferences are unsupported.

JSON Pointer references may load relative files inside the entry file's directory. Network references, symlink escapes, and reference cycles without data descent fail during compilation. Recursive models such as a tree of children are allowed. File loading is bounded to 64 documents of 8 MiB each.

Generated fallback data prefers `example`, `default`, and `const`, then the first enum value, then type-based values. The generator has a finite recursion budget and cannot satisfy every schema. Strict mode reports incompatible results. Generated values are never saved. Filter misses and empty pages stay empty.

</details>

## Stateful behavior

| Request              | Behavior                                                                          |
| -------------------- | --------------------------------------------------------------------------------- |
| `POST /users`        | Create a record with a supplied string ID or a UUID v4. Duplicate IDs return 409. |
| `GET /users/{id}`    | Read a record. A missing CRUD item returns 404.                                   |
| `GET /users`         | Return an array, or a page object when the schema declares an `items` property.   |
| `PUT /users/{id}`    | Replace all fields except the stored ID.                                          |
| `PATCH /users/{id}`  | Merge top-level fields while preserving the ID.                                   |
| `DELETE /users/{id}` | Remove the record and return an empty 204.                                        |

Collections process operations in arrival order. Inputs and outputs are cloned to isolate callers. Nested collections are scoped by parent IDs. State lasts for one server process.

- **Filter** with exact top-level matches such as `?name=Ada`, `?filter[name]=Ada`, or a URL-encoded JSON object in `filter`. Declared scalar query parameters use their OpenAPI types.
- **Sort** with `?sort=name:asc` or `?sort=name:desc`. Ties retain insertion order and missing values sort last.
- **Page** with `?offset=10&limit=5`. The page total counts matches before slicing. A zero limit returns no rows. HTTP pagination requires non-negative safe integers.

Read-only operations and unseeded, unfiltered collections can receive deterministic fallback data when a JSON response schema is declared. A declared `GET /users/{id}` that is part of a CRUD resource still returns 404 for a missing ID.

## Request and response pipeline

1. **Route** by segment, preferring static paths over parameters. Unknown paths return 404 and unsupported methods return 405 with an `Allow` header.
2. **Parse** UTF-8 JSON on POST, PUT, and PATCH. Invalid JSON returns 400. Requests over 1 MiB return 413, including chunked uploads.
3. **Validate inputs** against compiled Ajv schemas for path and query parameters, headers, cookies, and JSON bodies.
4. **Execute** the appropriate operation against the in-memory store.
5. **Generate** deterministic fallback data for read-only operations or unseeded, unfiltered collections.
6. **Validate outputs** against the selected response schema. The generator cannot satisfy every schema.
7. **Send** JSON with its content type, or an empty response for a body-free contract.

## Docs

### Browser access and diagnostics

- Open `GET /` to see the server status and each registered method and path. A declared `GET /` takes precedence.
- `GET /__health` reports listener uptime and the active contract, for example `{"status":"ok","routes":6,"strict":true,"uptimeSeconds":12}`.
- An undeclared `GET /favicon.ico` returns a silent `204`. An explicit favicon path uses normal routing.
- Local browser clients can read successes and errors from any origin without credentials. CORS preflights return `204` and allow requested headers. Use `--no-cors` to turn off this behavior.

### Library entry points

For source-level use, `src/index.ts` exports `loadSpec`, `compileSpec`, `MemoryStore`, `createMockServer`, `isContractViolation`, and `SpecError`. The npm artifact ships the executable. The source tree contains the reusable TypeScript modules. This repository is not published to the npm registry; build from source or pack a local tarball.

<details>
<summary>Project structure</summary>

```text
assets/logo.svg          Project mark
docs/banner.svg          Animated README banner
examples/users.yaml      Sample OpenAPI 3.1 users API
src/cli/                 Argument parsing, logging, and spec watch
src/parser/              OpenAPI loading, references, and schema compilation
src/server/              HTTP routing, validation, and mock generation
src/store/               In-memory CRUD, query, and snapshot isolation
src/types/               Compiled contract and violation types
tests/unit/              Parser, store, and contract tests
tests/integration/       CLI, file loading, and HTTP server tests
```

</details>

<details>
<summary>Develop and verify</summary>

```sh
npm ci
npm run build
npm run typecheck
npm run lint
npm test
npm pack --dry-run
```

The build runs strict TypeScript compilation and bundles the executable and its dependencies into `dist/`. Tests rebuild the binary and launch it as a child process against real ephemeral HTTP ports. CI runs typecheck, lint, tests, and `npm pack --dry-run` on Node.js 20, 22, and 24.

To verify the tarball locally without publishing, run the following from the checkout.

```sh
archive=$(npm pack --silent)
npx --yes --package="./$archive" contract-mock --spec examples/users.yaml --port 0
```

</details>

## License

[MIT](LICENSE). Bundled dependency licenses are included in `dist/THIRD_PARTY_LICENSES.txt` after a build.
