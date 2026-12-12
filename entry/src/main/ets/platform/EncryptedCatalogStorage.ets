import { util } from '@kit.ArkTS';
import { huks } from '@kit.UniversalKeystoreKit';
import { readBytes, writeBytes } from './AtomicFiles';
import { CatalogFrame, packCatalog, unpackCatalog } from './CatalogFrame';
import { CryptoFrameworkAdapter } from './CryptoFrameworkAdapter';
import { secureKeys, keyExists } from './KeyLifecycle';
import { CredentialFile, StorageAccessError } from './StorageRecovery';

const ALIAS = 't3code_catalog_aes';
const LIMIT = 2 * 1024 * 1024;
const CHUNK = 16384;
interface HuksFailure { code?: number }

const LOOKUP: huks.HuksOptions = { properties: [] };
const CIPHER: huks.HuksParam[] = [
  { tag: huks.HuksTag.HUKS_TAG_ALGORITHM, value: huks.HuksKeyAlg.HUKS_ALG_AES },
  { tag: huks.HuksTag.HUKS_TAG_KEY_SIZE, value: huks.HuksKeySize.HUKS_AES_KEY_SIZE_256 },
  { tag: huks.HuksTag.HUKS_TAG_BLOCK_MODE, value: huks.HuksCipherMode.HUKS_MODE_GCM },
  { tag: huks.HuksTag.HUKS_TAG_PADDING, value: huks.HuksKeyPadding.HUKS_PADDING_NONE },
];

function generateOptions(): huks.HuksOptions {
  if (canIUse('SystemCapability.Security.Huks.Core')) {
    // @SuppressWarnings syscap
    // CE keeps catalog keys available after the first unlock while respecting lock-screen protection.
    const storageLevel = huks.HuksAuthStorageLevel.HUKS_AUTH_STORAGE_LEVEL_CE;
    return { properties: [
      ...CIPHER,
      { tag: huks.HuksTag.HUKS_TAG_PURPOSE, value: huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT |
        huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT },
      { tag: huks.HuksTag.HUKS_TAG_AUTH_STORAGE_LEVEL, value: storageLevel },
      { tag: huks.HuksTag.HUKS_TAG_KEY_OVERRIDE, value: false },
    ] };
  }
  throw new Error('Secure storage is unavailable');
}

export class EncryptedCatalogStorage {
  private readonly encoder = util.TextEncoder.create();
  private readonly decoder = util.TextDecoder.create('utf-8', { fatal: true });
  private readonly path: string;
  private readonly aad: Uint8Array;
  private readonly random: CryptoFrameworkAdapter;
  private readonly file: CredentialFile;
  private readable: boolean = true;

  constructor(filesDir: string, random: CryptoFrameworkAdapter, file: CredentialFile = 'catalog.enc') {
    this.file = file;
    this.path = `${filesDir}/${file}`;
    this.aad = this.encoder.encodeInto(`t3code/${file}/v1`);
    this.random = random;
  }

  async load(): Promise<string | undefined> {
    try {
      const bytes = readBytes(this.path, LIMIT + 29);
      if (bytes === undefined) return undefined;
      if (!(await keyExists((): Promise<boolean> => huks.hasKeyItem(ALIAS, LOOKUP)))) {
        throw new StorageAccessError(this.file, 'reset-required');
      }
      let frame: CatalogFrame;
      try { frame = unpackCatalog(bytes); }
      catch (error) { throw new StorageAccessError(this.file, 'reset-required'); }
      const plain = await this.crypt(frame.ciphertext, frame.iv, frame.tag);
      try { const raw = this.decoder.decodeToString(plain); JSON.parse(raw); this.readable = true; return raw; }
      catch (error) { throw new StorageAccessError(this.file, 'reset-required'); }
    } catch (error) {
      this.readable = false;
      if (error instanceof StorageAccessError) throw error;
      throw new StorageAccessError(this.file, 'unavailable');
    }
  }

  private async ensureKey(): Promise<void> {
    await secureKeys.ensure(ALIAS, (): Promise<boolean> => huks.hasKeyItem(ALIAS, LOOKUP), (): Promise<void> =>
      huks.generateKeyItem(ALIAS, generateOptions()));
  }

  async save(raw: string): Promise<void> {
    try {
      if (!this.readable) throw new StorageAccessError(this.file, 'unavailable');
      const data = this.encoder.encodeInto(raw);
      if (data.length > LIMIT) throw new Error('Encrypted document is too large');
      await this.ensureKey();
      const iv = this.random.randomBytes(12);
      writeBytes(this.path, packCatalog(iv, await this.crypt(data, iv)));
    } catch (error) { throw new Error('Could not save encrypted storage'); }
  }

  private async crypt(data: Uint8Array, iv: Uint8Array, tag?: Uint8Array): Promise<Uint8Array> {
    const properties: huks.HuksParam[] = [
      ...CIPHER,
      { tag: huks.HuksTag.HUKS_TAG_PURPOSE, value: tag === undefined ? huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT :
        huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT },
      { tag: huks.HuksTag.HUKS_TAG_NONCE, value: iv },
      { tag: huks.HuksTag.HUKS_TAG_ASSOCIATED_DATA, value: this.aad },
    ];
    if (tag !== undefined) properties.push({ tag: huks.HuksTag.HUKS_TAG_AE_TAG, value: tag });
    let handle: number | undefined;
    const output = new Uint8Array(data.length + (tag === undefined ? 16 : 0));
    let used = 0;
    let offset = 0;
    try {
      handle = (await huks.initSession(ALIAS, { properties: properties })).handle;
      for (; offset + CHUNK < data.length; offset += CHUNK) {
        const part = await huks.updateSession(handle, { properties: properties, inData: data.slice(offset, offset + CHUNK) });
        if (part.outData !== undefined) {
          output.set(part.outData, used);
          used += part.outData.length;
        }
      }
      const last = await huks.finishSession(handle, { properties: properties, inData: data.slice(offset) });
      handle = undefined;
      if (last.outData !== undefined) {
        output.set(last.outData, used);
        used += last.outData.length;
      }
      if (used !== output.length) throw new Error('Incomplete encrypted record');
      return output;
    } catch (error) {
      if (handle !== undefined) {
        try { await huks.abortSession(handle, LOOKUP); } catch (error) { /* HUKS may have closed the failed session. */ }
      }
      if (tag !== undefined && (error as HuksFailure).code === 12000006) {
        throw new StorageAccessError(this.file, 'reset-required');
      }
      throw new StorageAccessError(this.file, 'unavailable');
    }
  }
}
