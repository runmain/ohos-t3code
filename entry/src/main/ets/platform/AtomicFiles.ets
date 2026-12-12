import fs from '@ohos.file.fs';
import { BusinessError } from '@kit.BasicServicesKit';
import { atomicReplace } from './StorageLayout';

export function exists(path: string): boolean {
  try { return fs.accessSync(path); }
  catch (error) {
    if ((error as BusinessError).code === 13900002) return false;
    throw new Error('Could not check local file');
  }
}

export function readBytes(path: string, limit: number): Uint8Array | undefined {
  try {
    if (!exists(path)) return undefined;
    const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
    try {
      const size = fs.statSync(file.fd).size;
      if (size < 1 || size > limit) throw new Error('Invalid local file size');
      const result = new Uint8Array(size);
      let offset = 0;
      while (offset < size) {
        const chunk = new ArrayBuffer(Math.min(size - offset, 65536));
        const count = fs.readSync(file.fd, chunk);
        if (count <= 0) throw new Error('Incomplete local file');
        result.set(new Uint8Array(chunk, 0, count), offset);
        offset += count;
      }
      return result;
    } finally { fs.closeSync(file); }
  } catch (error) { throw new Error('Could not read local file'); }
}

function openParentDirectory(path: string): fs.File {
  const separator = path.lastIndexOf('/');
  const parent = separator < 0 ? '.' : path.slice(0, separator) || '/';
  try { return fs.openSync(parent, fs.OpenMode.READ_ONLY); }
  catch (error) {
    if ((error as BusinessError).code !== 13900019) throw new Error('Could not open local directory');
    try { return fs.openSync(parent, fs.OpenMode.READ_ONLY | fs.OpenMode.DIR); }
    catch (retryError) { throw new Error('Could not open local directory'); }
  }
}

export function writeBytes(path: string, bytes: Uint8Array, durable: boolean = true): void {
  atomicReplace(path, bytes, (temporary: string, data: Uint8Array): void => {
    try {
      const file = fs.openSync(temporary, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      try {
        let offset = 0;
        while (offset < data.length) {
          const part = data.slice(offset, offset + 65536);
          const count = fs.writeSync(file.fd, part.buffer);
          if (count <= 0) throw new Error('Incomplete local write');
          offset += count;
        }
        if (durable) fs.fsyncSync(file.fd);
      } finally { fs.closeSync(file); }
    } catch (error) { throw new Error('Could not write temporary file'); }
  }, (from: string, to: string): void => {
    try { fs.renameSync(from, to); } catch (error) { throw new Error('Could not rename local file'); }
  }, (temporary: string): void => {
    try { if (exists(temporary)) fs.unlinkSync(temporary); }
    catch (error) { throw new Error('Could not remove temporary file'); }
  });
  if (!durable) return;
  // A failed directory sync must keep the previous shards eligible for retry, not reclamation.
  try {
    const directory = openParentDirectory(path);
    try { fs.fsyncSync(directory.fd); }
    finally { fs.closeSync(directory); }
  } catch (error) { throw new Error('Could not sync local directory'); }
}
