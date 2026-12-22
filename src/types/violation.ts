import { Ajv, type JSONSchemaType } from 'ajv';
import type { ContractViolation } from './index.js';

const violationSchema: JSONSchemaType<ContractViolation> = {
  type: 'object',
  additionalProperties: false,
  required: ['error', 'direction', 'path', 'method', 'details'],
  properties: {
    error: { type: 'string', const: 'CONTRACT_VIOLATION' },
    direction: { type: 'string', enum: ['inbound', 'outbound'] },
    path: { type: 'string' },
    method: { type: 'string' },
    details: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['location', 'field', 'message'],
        properties: {
          location: { type: 'string', enum: ['path', 'query', 'header', 'body'] },
          field: { type: 'string' },
          message: { type: 'string' },
        },
      },
    },
  },
};

export const isContractViolation = new Ajv({ ownProperties: true }).compile(violationSchema);
