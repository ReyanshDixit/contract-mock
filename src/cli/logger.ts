import type { RequestReport } from '../server/server.js';

function printable(text: string): string {
  return JSON.stringify(text).slice(1, -1).replaceAll('\\"', '"');
}

function write(stream: NodeJS.WriteStream, text: string, error = false) {
  const color = stream.isTTY && process.env.NO_COLOR === undefined;
  const line = printable(text);
  stream.write(color ? `\x1b[${error ? '31' : '36'}m${line}\x1b[0m\n` : line + '\n');
}

export function logError(error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);
  write(process.stderr, 'contract-mock: ' + reason, true);
}

export function logger(quiet: boolean) {
  return {
    start(spec: string, url: string, routes: number, strict: boolean) {
      if (quiet) return;
      for (const line of [
        `Spec: ${spec}`,
        `Routes: ${String(routes)}`,
        `Strict: ${String(strict)}`,
        `Listening: ${url}`,
      ])
        write(process.stdout, line);
    },
    reloaded(path: string, routes: number) {
      if (!quiet) write(process.stdout, `Reloaded ${path} (${String(routes)} routes)`);
    },
    request({ method, path, status, durationMs, violation }: RequestReport) {
      const error = status >= 400;
      if (quiet && !error) return;
      const stream = error ? process.stderr : process.stdout;
      write(stream, `${method} ${path} ${String(status)} ${durationMs.toFixed(2)} ms`, error);
      if (violation) {
        write(stream, `  CONTRACT_VIOLATION (${violation.direction})`, true);
        for (const { location, field, message } of violation.details)
          write(stream, `  - ${location} ${field}: ${message}`, true);
      }
    },
  };
}
