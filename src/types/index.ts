import type { ValidateFunction } from 'ajv';
export interface CompiledSchema {
  readonly schema: boolean | Record<string, unknown>;
  readonly validate: ValidateFunction;
}
type Table<T> = Readonly<Record<string, T>>;
type Content = Table<CompiledSchema>;
type Location = 'query' | 'path' | 'header' | 'cookie';

export interface Parameter extends CompiledSchema {
  readonly name: string;
  readonly in: Location;
  readonly required: boolean;
  readonly mediaType?: string;
}

export interface RouteDefinition {
  readonly operationId?: string;
  readonly parameters: readonly Parameter[];
  readonly requestBody?: { required: boolean; content: Content };
  readonly responses: Table<{ content: Content; headers: Table<Parameter> }>;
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
