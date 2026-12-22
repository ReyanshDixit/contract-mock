import type { ErrorObject } from 'ajv';
export interface Validator {
  (value: unknown): boolean;
  readonly errors?: readonly Readonly<ErrorObject>[] | null | undefined;
}
export interface CompiledSchema {
  readonly schema: boolean | Readonly<Record<string, unknown>>;
  readonly validate: Validator;
}
type Table<T> = Readonly<Record<string, T>>;
type Content = Table<CompiledSchema>;
type Location = 'query' | 'path' | 'header' | 'cookie';

export interface Parameter extends CompiledSchema {
  readonly decode: (value: unknown) => unknown;
  readonly name: string;
  readonly in: Location;
  readonly required: boolean;
  readonly mediaType?: string;
}

export interface RouteDefinition {
  readonly operationId?: string;
  readonly parameters: readonly Parameter[];
  readonly requestBody?: { readonly required: boolean; readonly content: Content };
  readonly responses: Table<{ readonly content: Content; readonly headers: Table<Parameter> }>;
}

export interface CompiledSpec {
  readonly openapi: string;
  readonly schemas: Table<CompiledSchema>;
  readonly operations: Table<RouteDefinition>;
}

export type Operation = RouteDefinition;

export interface ValidationErrorDetail {
  readonly location: 'path' | 'query' | 'header' | 'body';
  readonly field: string;
  readonly message: string;
}

export interface ContractViolation {
  readonly error: 'CONTRACT_VIOLATION';
  readonly direction: 'inbound' | 'outbound';
  readonly path: string;
  readonly method: string;
  readonly details: readonly ValidationErrorDetail[];
}
export type * from './store.js';
