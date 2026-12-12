import { cryptoFramework } from '@kit.CryptoArchitectureKit';

export class CryptoFrameworkAdapter {
  private readonly random: cryptoFramework.Random;

  constructor() { this.random = this.createRandom(); }

  private createRandom(): cryptoFramework.Random {
    if (canIUse('SystemCapability.Security.CryptoFramework.Rand')) {
      try {
        // @SuppressWarnings syscap
        return cryptoFramework.createRandom();
      } catch (error) { throw new Error('Secure cryptography is unavailable'); }
    }
    throw new Error('Secure cryptography is unavailable');
  }

  randomBytes(length: number): Uint8Array {
    if (!Number.isInteger(length) || length < 0 || length > 65536) throw new RangeError('Invalid random byte count');
    if (length === 0) return new Uint8Array(0);
    if (canIUse('SystemCapability.Security.CryptoFramework.Rand')) {
      try {
        // @SuppressWarnings syscap
        return this.random.generateRandomSync(length).data;
      } catch (error) {
        throw new Error('Could not generate secure random bytes');
      }
    }
    throw new Error('Secure cryptography is unavailable');
  }

  async sha256(bytes: Uint8Array): Promise<Uint8Array> {
    if (canIUse('SystemCapability.Security.CryptoFramework.MessageDigest')) {
      try {
        // @SuppressWarnings syscap
        const digest = cryptoFramework.createMd('SHA256');
        // @SuppressWarnings syscap
        await digest.update({ data: bytes });
        // @SuppressWarnings syscap
        return (await digest.digest()).data;
      } catch (error) {
        throw new Error('Could not compute SHA-256');
      }
    }
    throw new Error('Secure cryptography is unavailable');
  }
}
