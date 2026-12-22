# contract-mock

Zero-config, OpenAPI-driven stateful mock server with strict bi-directional request/response contract validation.

The planned CLI will use an OpenAPI document to validate incoming requests, maintain state across calls, and check outgoing responses against the same contract.

## Project status

Phase 0 sets up the TypeScript toolchain and continuous integration. The CLI is not yet available.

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
