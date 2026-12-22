import { expect, it } from 'vitest';
import { isContractViolation, type ContractViolation } from '../../src/index.js';

const violation: ContractViolation = {
  error: 'CONTRACT_VIOLATION',
  direction: 'inbound',
  path: '/orders',
  method: 'POST',
  details: [{ location: 'body', field: 'amount', message: 'must be a number' }],
};

it.each(['inbound', 'outbound'])('accepts all supported detail locations for %s', (direction) => {
  const details = ['path', 'query', 'header', 'body'].map((location) => ({
    location,
    field: 'id',
    message: 'required',
  }));
  expect(isContractViolation({ ...violation, direction, details })).toBe(true);
});

it.each([
  { error: 'INVALID' },
  { direction: 'other' },
  { path: 1 },
  { method: null },
  { details: {} },
  { details: [{ location: 'cookie', field: 'sid', message: 'missing' }] },
  { details: [{ location: 'body', field: 'id' }] },
  { extra: true },
])('rejects an invalid contract envelope %j', (change) => {
  expect(isContractViolation({ ...violation, ...change })).toBe(false);
});
