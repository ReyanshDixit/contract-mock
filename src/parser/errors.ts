export type SpecErrorCode =
  | 'INVALID_JSON'
  | 'INVALID_YAML'
  | 'INVALID_REFERENCE'
  | 'INVALID_SCHEMA'
  | 'INVALID_SPEC'
  | 'FILE_ERROR';

export class SpecError extends Error {
  readonly code: SpecErrorCode;
  readonly source: string;
  readonly reference?: string;

  constructor(code: SpecErrorCode, source: string, cause: unknown, reference?: string) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`${code} at ${source}: ${reason}`, { cause });
    this.name = 'SpecError';
    this.code = code;
    this.source = source;
    if (reference !== undefined) this.reference = reference;
  }
}

export function withContext<T>(
  code: SpecErrorCode,
  source: string,
  run: () => T,
  reference?: string,
): T {
  try {
    return run();
  } catch (cause) {
    if (cause instanceof SpecError) throw cause;
    throw new SpecError(code, source, cause, reference);
  }
}
