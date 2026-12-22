export type ResourceRecord = Record<string, unknown> & { id: string };

export interface CollectionQueryOptions {
  filter?: Record<string, unknown>;
  sort?: { field: string; order: 'asc' | 'desc' };
  limit?: number;
  offset?: number;
}

export interface CollectionResult<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface IResourceStore {
  create<T extends ResourceRecord>(
    resourceType: string,
    data: Omit<T, 'id'> & { id?: string },
  ): Promise<T>;
  read<T extends ResourceRecord>(resourceType: string, id: string): Promise<T | null>;
  readCollection<T extends ResourceRecord>(
    resourceType: string,
    options?: CollectionQueryOptions,
  ): Promise<CollectionResult<T>>;
  update<T extends ResourceRecord>(
    resourceType: string,
    id: string,
    data: Omit<T, 'id'>,
  ): Promise<T | null>;
  patch<T extends ResourceRecord>(
    resourceType: string,
    id: string,
    data: Partial<Omit<T, 'id'>>,
  ): Promise<T | null>;
  delete(resourceType: string, id: string): Promise<boolean>;
  clear(resourceType?: string): Promise<void>;
}
