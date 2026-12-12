export function environmentFolder(id: string): string {
  const name = `env_${encodeURIComponent(id)}`;
  if (id.length === 0 || name.length > 255) throw new Error('Invalid cache environment');
  return name;
}

// Each destination has one synchronous writer in the runtime worker.
export function atomicReplace(path: string, data: Uint8Array, write: (path: string, data: Uint8Array) => void,
  rename: (from: string, to: string) => void, remove: (path: string) => void): void {
  const temporary = `${path}.tmp`;
  try {
    write(temporary, data);
    rename(temporary, path);
  } catch (error) {
    try { remove(temporary); } catch (cleanupError) { /* Keep the original write error. */ }
    throw new Error('Could not replace local file');
  }
}
