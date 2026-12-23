#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { loadSpec } from '../parser/index.js';
import { isObject } from '../parser/documents.js';
import { createMockServer } from '../server/server.js';
import { MemoryStore } from '../store/memoryStore.js';
import { watchSpec } from './watch.js';
import { logger, logError } from './logger.js';

const usage = `Usage: contract-mock --spec <file> [options]

  --spec <file>          Required local OpenAPI .yaml, .yml or .json file
  --port <number>        Port 0–65535 (default 4000, 0 selects a free port)
  --host <address>       Bind address (default 127.0.0.1)
  --strict [true|false]  Enforce request and response schemas (default true)
  --watch                Reload the spec on save, preserving stored records
  --no-cors              Disable default browser CORS and preflight handling
  --quiet                Only report errors
  --help                 Print this help
  --version              Print the package version`;

function version() {
  const root = new URL('../../package.json', import.meta.url);
  const local = new URL('../package.json', import.meta.url);
  for (const file of [root, local]) {
    if (!existsSync(file)) continue;
    const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (isObject(pkg) && pkg.name === 'contract-mock' && typeof pkg.version === 'string')
      return pkg.version;
  }
  throw new Error('Missing package version');
}

function args(argv: string[]) {
  const normalized = argv.map((arg, i) =>
    arg === '--strict' && !['true', 'false'].includes(argv[i + 1] ?? '') ? '--strict=true' : arg,
  );
  const { values, tokens } = parseArgs({
    args: normalized,
    tokens: true,
    options: {
      spec: { type: 'string' },
      port: { type: 'string', default: '4000' },
      host: { type: 'string', default: '127.0.0.1' },
      strict: { type: 'string', default: 'true' },
      watch: { type: 'boolean', default: false },
      'no-cors': { type: 'boolean', default: false },
      quiet: { type: 'boolean', default: false },
      help: { type: 'boolean' },
      version: { type: 'boolean' },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens)
    if (token.kind === 'option') {
      if (seen.has(token.name)) throw new Error('Duplicate option --' + token.name);
      seen.add(token.name);
    }
  return values;
}

async function main() {
  const opts = args(process.argv.slice(2));
  if (opts.help) {
    console.log(usage);
    return;
  }
  if (opts.version) {
    console.log(version());
    return;
  }
  if (!opts.spec?.trim()) throw new Error('Missing required --spec <file>. See --help.');
  if (!/^\d+$/.test(opts.port) || Number(opts.port) > 65535)
    throw new Error('--port must be an integer from 0 to 65535');
  if (!opts.host || /[\s/\\\0]/.test(opts.host)) throw new Error('Invalid --host address');
  if (opts.strict !== 'true' && opts.strict !== 'false')
    throw new Error('--strict requires true or false');
  const strict = opts.strict === 'true';
  if (opts.spec.split(/[/\\]/).includes('..'))
    throw new Error('--spec cannot contain parent traversal (..)');
  const root = isAbsolute(opts.spec) ? undefined : process.cwd();
  const path = root === undefined ? resolve(opts.spec) : resolve(root, opts.spec);
  const spec = loadSpec(path, root);
  const resolved = realpathSync(path);
  const log = logger(opts.quiet);
  let stopWatching: (() => void) | undefined;
  let closing = false;
  const server = createMockServer(spec, new MemoryStore(), {
    strict,
    cors: !opts['no-cors'],
    onRequestComplete: (report) => {
      log.request(report);
    },
    onError: fail,
  });
  function fail(error: Error) {
    logError(error);
    process.exitCode = 1;
    shutdown();
  }
  function shutdown() {
    if (closing) return;
    closing = true;
    stopWatching?.();
    void server.close().catch((error: unknown) => {
      logError(error);
      process.exitCode = 1;
    });
  }
  const address = await server.listen(Number(opts.port), opts.host);
  if (opts.watch) {
    try {
      stopWatching = watchSpec(
        resolved,
        () => {
          try {
            const next = loadSpec(path, root);
            server.replaceSpec(next);
            log.reloaded(resolved, Object.keys(next.operations).length);
          } catch (error) {
            logError(
              `Reload failed for ${resolved}. Keeping the last valid spec. ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        },
        (error) => {
          logError(`Watch stopped for ${resolved}. Restart to resume watching. ${error.message}`);
        },
      );
    } catch (error) {
      await server.close();
      throw error;
    }
  }
  // A closed log consumer should not leave a background server running.
  process.stdout.on('error', fail);
  process.stderr.on('error', () => {
    process.exitCode = 1;
    shutdown();
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  const host = address.family === 'IPv6' ? '[' + address.address + ']' : address.address;
  log.start(
    resolved,
    `http://${host}:${String(address.port)}`,
    Object.keys(spec.operations).length,
    strict,
  );
}

void main().catch((error: unknown) => {
  if (isObject(error) && error.code === 'EADDRINUSE')
    logError('EADDRINUSE: Address already in use. Choose another --port or use --port 0.');
  else logError(error);
  process.exitCode = 1;
});
