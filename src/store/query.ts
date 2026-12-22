import { isDeepStrictEqual } from 'node:util';
import type { CollectionQueryOptions, CollectionResult, ResourceRecord } from '../types/store.js';

function fieldValue(record: ResourceRecord, field: string): unknown {
  return Object.hasOwn(record, field) ? record[field] : undefined;
}

function rank(value: unknown): number {
  if (typeof value === 'boolean') return 0;
  if (typeof value === 'number' && !Number.isNaN(value)) return 1;
  if (typeof value === 'string') return 2;
  return 3;
}

// Non-sortable values always follow scalars. Stable sort retains insertion order for ties.
function compare(left: unknown, right: unknown, direction: number): number {
  const a = rank(left),
    b = rank(right);
  if (a === 3 || b === 3) return a - b;
  if (a !== b) return (a - b) * direction;
  if (typeof left === 'string' && typeof right === 'string') {
    return left === right ? 0 : left < right ? -direction : direction;
  }
  if (left === right) return 0;
  return Number(left) < Number(right) ? -direction : direction;
}

function pageValue(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value)) throw new RangeError('Pagination requires safe integers');
  return Math.max(0, value);
}

export function queryCollection(
  records: Iterable<ResourceRecord>,
  options: CollectionQueryOptions,
): CollectionResult<ResourceRecord> {
  const filters = Object.entries(options.filter ?? {});
  const matches = Array.from(records).filter((record) =>
    filters.every(
      ([key, value]) => Object.hasOwn(record, key) && isDeepStrictEqual(record[key], value),
    ),
  );
  const total = matches.length;
  if (options.sort) {
    const { field, order } = options.sort;
    const direction = order === 'asc' ? 1 : -1;
    matches.sort((a, b) => compare(fieldValue(a, field), fieldValue(b, field), direction));
  }
  const offset = pageValue(options.offset, 0);
  const limit = pageValue(options.limit, total);
  return { items: matches.slice(offset, offset + limit), total, limit, offset };
}
