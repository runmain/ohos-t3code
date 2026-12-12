const SCALAR_BYTES = 32;
const ORDER = new Uint8Array([
  0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3, 0xb9, 0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
]);
// DER SubjectPublicKeyInfo: id-ecPublicKey, prime256v1, uncompressed SEC 1 point.
const SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
]);

function invalidSignature(): Error {
  return new Error('Invalid P-256 DER signature');
}

function copyScalar(der: Uint8Array, offset: number, out: Uint8Array, destination: number): number {
  if (offset + 2 > der.length || der[offset] !== 2) throw invalidSignature();
  const length = der[offset + 1];
  const start = offset + 2;
  const end = start + length;
  if (length < 1 || length > SCALAR_BYTES + 1 || end > der.length) throw invalidSignature();
  const first = der[start];
  if (first >= 128 || (first === 0 && (length === 1 || der[start + 1] < 128))) throw invalidSignature();
  const magnitude = first === 0 ? start + 1 : start;
  const width = end - magnitude;
  if (width > SCALAR_BYTES) throw invalidSignature();
  if (width === SCALAR_BYTES) {
    for (let index = 0; index < SCALAR_BYTES; index++) {
      if (der[magnitude + index] < ORDER[index]) break;
      if (der[magnitude + index] > ORDER[index] || index === SCALAR_BYTES - 1) throw invalidSignature();
    }
  }
  out.set(der.subarray(magnitude, end), destination + SCALAR_BYTES - width);
  return end;
}

export function derToP1363(der: Uint8Array): Uint8Array {
  // The largest canonical P-256 sequence is 72 bytes, so DER requires short-form lengths.
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] !== der.length - 2) throw invalidSignature();
  const result = new Uint8Array(2 * SCALAR_BYTES);
  const afterR = copyScalar(der, 2, result, 0);
  if (copyScalar(der, afterR, result, SCALAR_BYTES) !== der.length) throw invalidSignature();
  return result;
}

export function p256PublicCoordinates(spki: Uint8Array): Uint8Array {
  if (spki.length !== SPKI_PREFIX.length + 2 * SCALAR_BYTES) throw new Error('Invalid P-256 public key');
  for (let index = 0; index < SPKI_PREFIX.length; index++) {
    if (spki[index] !== SPKI_PREFIX[index]) throw new Error('Invalid P-256 public key');
  }
  return spki.slice(SPKI_PREFIX.length);
}
