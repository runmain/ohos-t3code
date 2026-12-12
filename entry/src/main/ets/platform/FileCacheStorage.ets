import fs from '@ohos.file.fs';
import { util } from '@kit.ArkTS';
import { exists, readBytes, writeBytes } from './AtomicFiles';
import { environmentFolder } from './StorageLayout';

import { CacheFile, ThreadCacheFile } from '../bridge/HostTypes';
const LIMIT = 16 * 1024 * 1024;

export class FileCacheStorage {
  private readonly encoder = util.TextEncoder.create();
  private readonly decoder = util.TextDecoder.create('utf-8', { fatal: true });
  private readonly root: string;
  constructor(root: string) { this.root = root; }

  load(id: string, key: CacheFile): string | undefined {
    const bytes = readBytes(`${this.folder(id)}/${key}.json`, LIMIT);
    return bytes === undefined ? undefined : this.decoder.decodeToString(bytes);
  }

  save(id: string, key: CacheFile, raw: string): void {
    const folder = this.folder(id);
    try { if (!exists(folder)) fs.mkdirSync(folder, true); }
    catch (error) { throw new Error('Could not open the environment cache folder'); }
    const data = this.encoder.encodeInto(raw);
    if (data.length > LIMIT) throw new Error('Cache file is too large');
    const durable = typeof key === 'number' || key === 'thread-index';
    writeBytes(`${folder}/${key}.json`, data, durable);
  }

  remove(id: string, slot: ThreadCacheFile): void {
    const path = `${this.folder(id)}/${slot}.json`;
    try { if (exists(path)) fs.unlinkSync(path); }
    catch (error) { throw new Error('Could not remove cached thread'); }
  }

  clear(id: string): void {
    const folder = this.folder(id);
    try {
      if (!exists(folder)) return;
      for (const name of fs.listFileSync(folder)) {
        if (/^(shell|threads|thread-index|[0-9]+|query|server-config)\.json(\.tmp)?$/.test(name)) {
          fs.unlinkSync(`${folder}/${name}`);
        }
      }
      fs.rmdirSync(folder);
    }
    catch (error) { throw new Error('Could not clear the environment cache folder'); }
  }

  private folder(id: string): string { return `${this.root}/${environmentFolder(id)}`; }
}
