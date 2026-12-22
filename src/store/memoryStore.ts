import { snapshot } from './snapshot.js';
import { randomUUID } from 'node:crypto';
import type {
  CollectionQueryOptions,
  CollectionResult,
  IResourceStore,
  ResourceRecord,
} from '../types/store.js';
import { queryCollection } from './query.js';

export class ConflictError extends Error {
  readonly resourceType: string;
  readonly id: string;

  constructor(resourceType: string, id: string) {
    super(`Resource ${resourceType} with id ${id} already exists`);
    this.name = 'ConflictError';
    this.resourceType = resourceType;
    this.id = id;
  }
}

export class MemoryStore implements IResourceStore {
  private readonly collections = new Map<string, Map<string, ResourceRecord>>();
  private readonly tails = new Map<string, Promise<void>>();
  private reset = Promise.resolve();

  // Queue reads too, so they observe all earlier calls for their collection.
  // A rejected operation rejects only its caller. Release idle queues by identity.
  private enqueue<T>(type: string, task: () => T): Promise<T> {
    const result = (this.tails.get(type) ?? this.reset).then(task);
    const release = () => {
      if (this.tails.get(type) === tail) this.tails.delete(type);
    };
    const tail = result.then(release, release);
    this.tails.set(type, tail);
    return result;
  }

  async create<T extends ResourceRecord>(
    resourceType: string,
    data: Omit<T, 'id'> & { id?: string },
  ): Promise<T> {
    // Snapshot before enqueueing so callers can immediately reuse the input.
    const input = snapshot(data);
    return this.enqueue(resourceType, () => {
      const records = this.collections.get(resourceType) ?? new Map<string, ResourceRecord>();
      const id = input.id ?? randomUUID();
      if (records.has(id)) throw new ConflictError(resourceType, id);
      const record: ResourceRecord = { ...input, id };
      records.set(id, record);
      this.collections.set(resourceType, records);
      return structuredClone(record) as T;
    });
  }

  read<T extends ResourceRecord>(resourceType: string, id: string): Promise<T | null> {
    return this.enqueue(resourceType, () => {
      const record = this.collections.get(resourceType)?.get(id);
      return record ? (structuredClone(record) as T) : null;
    });
  }

  async readCollection<T extends ResourceRecord>(
    resourceType: string,
    options: CollectionQueryOptions = {},
  ): Promise<CollectionResult<T>> {
    const query = snapshot(options);
    return this.enqueue(resourceType, () => {
      const records = this.collections.get(resourceType)?.values() ?? [];
      return structuredClone(queryCollection(records, query)) as CollectionResult<T>;
    });
  }

  update<T extends ResourceRecord>(
    resourceType: string,
    id: string,
    data: Omit<T, 'id'>,
  ): Promise<T | null> {
    return this.write<T>(resourceType, id, data, 'replace');
  }

  patch<T extends ResourceRecord>(
    resourceType: string,
    id: string,
    data: Partial<Omit<T, 'id'>>,
  ): Promise<T | null> {
    return this.write<T>(resourceType, id, data, 'merge');
  }

  private async write<T extends ResourceRecord>(
    type: string,
    id: string,
    data: Partial<Omit<T, 'id'>>,
    mode: 'replace' | 'merge',
  ): Promise<T | null> {
    const input = snapshot(data);
    return this.enqueue(type, () => {
      const records = this.collections.get(type);
      const current = records?.get(id);
      if (!records || !current) return null;
      const record: ResourceRecord = { ...(mode === 'merge' ? current : {}), ...input, id };
      records.set(id, record);
      return structuredClone(record) as T;
    });
  }

  delete(resourceType: string, id: string): Promise<boolean> {
    return this.enqueue(resourceType, () => {
      const records = this.collections.get(resourceType);
      if (!records) return false;
      const deleted = records.delete(id);
      if (!records.size) this.collections.delete(resourceType);
      return deleted;
    });
  }

  clear(resourceType?: string): Promise<void> {
    if (resourceType !== undefined) {
      return this.enqueue(resourceType, () => {
        this.collections.delete(resourceType);
      });
    }
    // Start a new queue generation behind a barrier covering all earlier calls.
    this.reset = Promise.all([this.reset, ...this.tails.values()]).then(() => {
      this.collections.clear();
    });
    this.tails.clear();
    return this.reset;
  }
}
