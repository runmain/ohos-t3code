const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface CatalogFrame {
  iv: Uint8Array;
  tag: Uint8Array;
  ciphertext: Uint8Array;
}

// HUKS appends its tag to the encryption result; the on-disk frame puts it before the payload.
export function packCatalog(iv: Uint8Array, sealed: Uint8Array): Uint8Array {
  if (iv.length !== IV_BYTES || sealed.length <= TAG_BYTES) throw new Error('Invalid catalog seal');
  const end = sealed.length - TAG_BYTES;
  const frame = new Uint8Array(1 + IV_BYTES + sealed.length);
  frame[0] = VERSION;
  frame.set(iv, 1);
  frame.set(sealed.subarray(end), 1 + IV_BYTES);
  frame.set(sealed.subarray(0, end), 1 + IV_BYTES + TAG_BYTES);
  return frame;
}

export function unpackCatalog(frame: Uint8Array): CatalogFrame {
  const split = 1 + IV_BYTES;
  const start = split + TAG_BYTES;
  if (frame[0] !== VERSION || frame.length <= start) throw new Error('Invalid catalog frame');
  return { iv: frame.slice(1, split), tag: frame.slice(split, start), ciphertext: frame.slice(start) };
}
