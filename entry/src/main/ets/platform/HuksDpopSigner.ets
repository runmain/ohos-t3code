import { util } from '@kit.ArkTS';
import { huks } from '@kit.UniversalKeystoreKit';
import { PublicJwk } from '../bridge/HostTypes';
import { derToP1363, p256PublicCoordinates } from './P256Encoding';
import { secureKeys } from './KeyLifecycle';

const ALIAS = 't3code_dpop_p256';
const LOOKUP: huks.HuksOptions = { properties: [] };

function signingParameters(): huks.HuksParam[] {
  if (canIUse('SystemCapability.Security.Huks.Core')) {
    // @SuppressWarnings syscap
    const algorithm = huks.HuksKeyAlg.HUKS_ALG_ECC;
    // @SuppressWarnings syscap
    const keySize = huks.HuksKeySize.HUKS_ECC_KEY_SIZE_256;
    // @SuppressWarnings syscap
    const purpose = huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_SIGN;
    // @SuppressWarnings syscap
    const digest = huks.HuksKeyDigest.HUKS_DIGEST_SHA256;
    // @SuppressWarnings syscap
    const digestTag = huks.HuksTag.HUKS_TAG_DIGEST;
    return [
      { tag: huks.HuksTag.HUKS_TAG_ALGORITHM, value: algorithm },
      { tag: huks.HuksTag.HUKS_TAG_KEY_SIZE, value: keySize },
      { tag: huks.HuksTag.HUKS_TAG_PURPOSE, value: purpose },
      { tag: digestTag, value: digest },
    ];
  }
  throw new Error('Secure signing is unavailable');
}

export class HuksDpopSigner {
  private pending: Promise<PublicJwk> | undefined;
  private readonly base64 = new util.Base64Helper();

  loadPublicJwk(): Promise<PublicJwk> {
    if (this.pending === undefined) {
      this.pending = this.loadOrCreate().catch((error: Error): PublicJwk => {
        this.pending = undefined;
        throw error;
      });
    }
    return this.pending;
  }

  private async loadOrCreate(): Promise<PublicJwk> {
    try {
      await secureKeys.ensure(ALIAS, (): Promise<boolean> => huks.hasKeyItem(ALIAS, LOOKUP), async (): Promise<void> => {
        const properties: huks.HuksParam[] = signingParameters();
        properties.push({ tag: huks.HuksTag.HUKS_TAG_KEY_OVERRIDE, value: false });
        await huks.generateKeyItem(ALIAS, { properties: properties });
      });
      const result = await huks.exportKeyItem(ALIAS, LOOKUP);
      if (result.outData === undefined) throw new Error('HUKS public key is missing');
      const coordinates = p256PublicCoordinates(result.outData);
      return {
        kty: 'EC', crv: 'P-256',
        x: this.base64Url(coordinates.subarray(0, 32)),
        y: this.base64Url(coordinates.subarray(32)),
      };
    } catch (error) {
      throw new Error('Could not load HUKS public key');
    }
  }

  private base64Url(bytes: Uint8Array): string {
    return this.base64.encodeToStringSync(bytes, util.Type.BASIC_URL_SAFE).replace(/=+$/, '');
  }

  async sign(bytes: Uint8Array): Promise<Uint8Array> {
    await this.loadPublicJwk();
    let handle: number | undefined;
    try {
      const properties = signingParameters();
      handle = (await huks.initSession(ALIAS, { properties: properties })).handle;
      const result = await huks.finishSession(handle, { properties: properties, inData: bytes });
      handle = undefined;
      if (result.outData === undefined) throw new Error('HUKS signature is missing');
      return derToP1363(result.outData);
    } catch (error) {
      if (handle !== undefined) {
        try { await huks.abortSession(handle, LOOKUP); } catch (abortError) { /* Session may already be closed. */ }
      }
      throw new Error('Could not sign with HUKS');
    }
  }
}
