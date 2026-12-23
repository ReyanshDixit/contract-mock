import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';

// Watch the directory because an atomic save replaces the file's inode.
export function watchSpec(path: string, reload: () => void, onError: (error: Error) => void) {
  const name = basename(path);
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(dirname(path), (_event, file) => {
    if (file !== null && file !== name) return;
    clearTimeout(timer);
    timer = setTimeout(reload, 200);
  });
  watcher.on('error', onError);
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}
