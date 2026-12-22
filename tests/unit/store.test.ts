import { describe, expect, it } from 'vitest';
import {
  ConflictError,
  MemoryStore,
  type IResourceStore,
  type ResourceRecord,
} from '../../src/index.js';

type User = ResourceRecord & { name: string; profile: { tags: string[] } };
const users = 'users';
const batch = Array.from({ length: 80 }, (_, i) => i);

describe('MemoryStore', () => {
  it('creates a UUID v4, reads, replaces, shallow patches and deletes', async () => {
    const store: IResourceStore = new MemoryStore();
    const first = await store.create(users, { name: 'Ada', old: true });
    expect(first.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const { id } = first;
    expect(await store.read(users, id)).toEqual(first);
    expect(
      await store.update(users, id, { id: 'wrong', name: 'Grace', profile: { old: true } }),
    ).toEqual({ id, name: 'Grace', profile: { old: true } });
    const final = { id, name: 'Grace', profile: { active: true } };
    expect(await store.patch(users, id, { id: 'wrong', profile: { active: true } })).toEqual(final);
    expect(await store.read(users, id)).toEqual(final);
    expect(await store.read(users, 'wrong')).toBeNull();
    expect(await store.delete(users, id)).toBe(true);
    expect(await store.delete(users, id)).toBe(false);
    expect(await store.read(users, id)).toBeNull();
    expect(await store.readCollection(users)).toEqual({ items: [], total: 0, offset: 0, limit: 0 });
  });

  it('scopes IDs by collection and exposes conflict information without overwriting', async () => {
    const store = new MemoryStore();
    const first = await store.create(users, { id: 'known', v: 1 });
    await store.create('other', { id: 'known', v: 2 });
    const duplicate = store.create(users, { id: 'known', v: 3 });
    await expect(duplicate).rejects.toBeInstanceOf(ConflictError);
    await expect(duplicate).rejects.toMatchObject({ id: 'known', resourceType: users });
    expect(await store.read(users, 'known')).toEqual(first);
    expect(await store.read('other', 'known')).toEqual({ id: 'known', v: 2 });
  });

  it('snapshots all writes synchronously and isolates every returned nested value', async () => {
    const store = new MemoryStore();
    const input = { id: 'u', name: 'A', profile: { tags: ['one'] } };
    const pending = store.create<User>(users, input);
    input.profile.tags.push('after call');
    const created = await pending;
    input.profile.tags.push('after await');
    created.profile.tags.push('response');
    const read = await store.read<User>(users, 'u');
    expect(read?.profile.tags).toEqual(['one']);
    read?.profile.tags.push('read');
    const list = await store.readCollection<User>(users);
    expect(list.items[0]?.profile.tags).toEqual(['one']);
    list.items[0]?.profile.tags.push('collection');
    expect((await store.read<User>(users, 'u'))?.profile.tags).toEqual(['one']);
    for (const method of ['update', 'patch'] as const) {
      const change: Pick<User, 'name' | 'profile'> = { name: 'B', profile: { tags: [method] } };
      const result = store[method]<User>(users, 'u', change);
      change.profile.tags.push('input');
      const saved = await result;
      expect(saved?.profile.tags).toEqual([method]);
      saved?.profile.tags.push('output');
      expect((await store.read<User>(users, 'u'))?.profile.tags).toEqual([method]);
    }
  });

  it.each([users, 'unseen'])('returns null or false for missing IDs in %s', async (type) => {
    const store = new MemoryStore();
    await store.create(users, { id: 'exists' });
    expect(await store.read(type, 'missing')).toBeNull();
    expect(await store.update(type, 'missing', { name: 'A' })).toBeNull();
    expect(await store.patch(type, 'missing', { name: 'A' })).toBeNull();
    expect(await store.delete(type, 'missing')).toBe(false);
    expect((await store.readCollection(users)).total).toBe(1);
  });

  it('serializes 80 creates, replacements, patches and deletes in a single collection', async () => {
    const store = new MemoryStore();
    const records = await Promise.all(batch.map((i) => store.create(users, { i })));
    expect(new Set(records.map((r) => r.id)).size).toBe(80);
    expect((await store.readCollection(users)).items).toEqual(records);
    await Promise.all(records.map(({ id }, i) => store.update(users, id, { v: i })));
    await Promise.all(records.map(({ id }, i) => store.patch(users, id, { active: i % 2 === 0 })));
    expect((await store.readCollection(users)).items).toEqual(
      records.map(({ id }, i) => ({ id, v: i, active: i % 2 === 0 })),
    );
    expect(await Promise.all(records.map(({ id }) => store.delete(users, id)))).toEqual(
      batch.map(() => true),
    );
    expect((await store.readCollection(users)).total).toBe(0);
  });

  it('orders same-ID read/modify/write calls and recovers after concurrent conflicts', async () => {
    const store = new MemoryStore();
    const results = await Promise.allSettled(batch.map((i) => store.create(users, { id: 'u', i })));
    expect(results[0]).toEqual({ status: 'fulfilled', value: { id: 'u', i: 0 } });
    for (const result of results.slice(1)) {
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(ConflictError);
    }
    await Promise.all(batch.map((i) => store.patch(users, 'u', { [String(i)]: true, last: i })));
    expect(await store.read(users, 'u')).toEqual({
      id: 'u',
      i: 0,
      last: 79,
      ...Object.fromEntries(batch.map((i) => [String(i), true])),
    });
    const writes = batch.map((i) => store.update(users, 'u', { i }));
    const read = store.read(users, 'u');
    const deletes = batch.map(() => store.delete(users, 'u'));
    await Promise.all(writes);
    expect(await read).toEqual({ id: 'u', i: 79 });
    expect((await Promise.all(deletes)).filter(Boolean)).toHaveLength(1);
    expect(await store.read(users, 'u')).toBeNull();
  });

  it('orders scoped and global clears with outstanding operations', async () => {
    const store = new MemoryStore();
    await Promise.all([
      store.create('', { id: 'a' }),
      store.create(users, { id: 'u' }),
      store.clear(''),
    ]);
    expect(await store.read('', 'a')).toBeNull();
    expect(await store.read(users, 'u')).toEqual({ id: 'u' });
    await Promise.all([
      ...batch.map((i) => store.create('other', { i })),
      store.clear(),
      store.create(users, { id: 'u' }),
      store.clear(),
      store.create('other', { id: 'last' }),
    ]);
    expect((await store.readCollection(users)).total).toBe(0);
    expect((await store.readCollection('other')).items).toEqual([{ id: 'last' }]);
  });
});

describe('collection queries', () => {
  const rows = [
    { id: 'a', score: 10, name: 'B', enabled: true, meta: { region: 'in' } },
    { id: 'b', score: 2, name: 'A', enabled: false, meta: { region: 'in' } },
    { id: 'c', score: 2, name: 'C', enabled: true, meta: { region: 'in' } },
    { id: 'd', name: 'D', enabled: false },
    { id: 'e', score: undefined, name: 'E', enabled: true },
  ];
  async function seed() {
    const store = new MemoryStore();
    await Promise.all(rows.map((row) => store.create(users, row)));
    return store;
  }
  it('filters by all own fields before counting, sorting and slicing', async () => {
    const store = await seed();
    const filter = { enabled: true, meta: { region: 'in' } };
    const pending = store.readCollection(users, {
      filter,
      sort: { field: 'score', order: 'asc' },
      offset: 1,
      limit: 1,
    });
    filter.meta.region = 'changed';
    expect(await pending).toEqual({ items: [rows[0]], total: 2, offset: 1, limit: 1 });
    expect((await store.readCollection(users, { filter: { score: '2' } })).total).toBe(0);
    expect((await store.readCollection(users, { filter: { score: undefined } })).items).toEqual([
      rows[4],
    ]);
    expect((await store.readCollection(users, { filter: { 'meta.region': 'in' } })).total).toBe(0);
  });

  it.each([
    ['score', 'asc', 'bcade'],
    ['score', 'desc', 'abcde'],
    ['name', 'asc', 'bacde'],
    ['name', 'desc', 'edcab'],
    ['enabled', 'asc', 'bdace'],
    ['enabled', 'desc', 'acebd'],
    ['absent', 'desc', 'abcde'],
  ] as const)(
    'sorts %s %s with stable ties and missing values last',
    async (field, order, expected) => {
      const store = await seed();
      const page = await store.readCollection(users, { sort: { field, order } });
      expect(page.items.map((row) => row.id).join('')).toBe(expected);
      expect((await store.readCollection(users)).items).toEqual(rows);
    },
  );

  it('handles heterogeneous keys and non-sortable values without string coercion', async () => {
    const store = new MemoryStore();
    const values = [null, 'a', 2, true, false, Number.NaN, {}, [], undefined];
    await Promise.all(values.map((key, i) => store.create(users, { id: String(i), key })));
    const page = await store.readCollection(users, { sort: { field: 'key', order: 'asc' } });
    expect(page.items.map((row) => row.id)).toEqual(['4', '3', '2', '1', '0', '5', '6', '7', '8']);
  });

  it('preserves totals for omitted, zero, negative and out-of-range page values', async () => {
    const store = await seed();
    expect(await store.readCollection(users)).toEqual({
      items: rows,
      total: 5,
      limit: 5,
      offset: 0,
    });
    expect(await store.readCollection(users, { offset: 6 })).toEqual({
      items: [],
      total: 5,
      limit: 5,
      offset: 6,
    });
    expect(await store.readCollection(users, { limit: 0, filter: { enabled: true } })).toEqual({
      items: [],
      total: 3,
      limit: 0,
      offset: 0,
    });
    expect(await store.readCollection(users, { limit: -1, offset: -3 })).toEqual({
      items: [],
      total: 5,
      limit: 0,
      offset: 0,
    });
    expect((await store.readCollection(users, { offset: 4, limit: 10 })).items).toEqual(
      rows.slice(4),
    );
    for (const invalid of [1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(store.readCollection(users, { offset: invalid })).rejects.toThrow(RangeError);
      await expect(store.readCollection(users, { limit: invalid })).rejects.toThrow(RangeError);
    }
    expect((await store.readCollection(users)).total).toBe(5);
  });
});

it('rejects shared backing memory without changing state and copies ordinary typed arrays', async () => {
  const store = new MemoryStore();
  const bytes = new Uint8Array([1, 2]);
  await store.create(users, { id: 'u', bytes });
  bytes[0] = 9;
  const shared = new SharedArrayBuffer(8);
  await expect(store.patch(users, 'u', { bytes: new Uint8Array(shared) })).rejects.toThrow(
    /shared memory/,
  );
  await expect(
    store.create(users, { id: 'v', data: new Map([['key', new Set([shared])]]) }),
  ).rejects.toThrow(/shared memory/);
  expect(await store.read(users, 'u')).toEqual({ id: 'u', bytes: new Uint8Array([1, 2]) });
  expect(await store.read(users, 'v')).toBeNull();
});

it('keeps collection and instance boundaries intact for special keys', async () => {
  const store = new MemoryStore();
  const record = await store.create('__proto__', { id: 'constructor', v: 1 });
  expect(await store.read('__proto__', 'constructor')).toEqual(record);
  expect(await new MemoryStore().read('__proto__', 'constructor')).toBeNull();
  expect((await store.readCollection('__proto__', { filter: { toString: undefined } })).total).toBe(
    0,
  );
});
