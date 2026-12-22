import { types } from 'node:util';

// structuredClone copies normal buffers but preserves the backing memory of
// SharedArrayBuffer. Reject shared memory before it can enter a collection.
export function snapshot<T>(input: T): T {
  const copy = structuredClone(input);
  const seen = new Set<object>();
  const pending: unknown[] = [copy];
  while (pending.length) {
    const value = pending.pop();
    if (value === null || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (
      types.isSharedArrayBuffer(value) ||
      (ArrayBuffer.isView(value) && types.isSharedArrayBuffer(value.buffer))
    ) {
      throw new TypeError('Store snapshots cannot contain shared memory');
    }
    if (ArrayBuffer.isView(value)) continue;
    if (types.isMap(value)) {
      for (const [key, item] of value) pending.push(key, item);
    } else if (types.isSet(value)) {
      for (const item of value) pending.push(item);
    } else {
      for (const key of Object.getOwnPropertyNames(value)) pending.push(Reflect.get(value, key));
    }
  }
  return copy;
}
