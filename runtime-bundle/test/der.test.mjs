import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { test } from "node:test";
import { derToP1363, p256PublicCoordinates } from "../../entry/src/main/ets/platform/P256Encoding.ts";

const sequence = (r, s) => Uint8Array.of(0x30, r.length + s.length + 4, 2, r.length, ...r, 2, s.length, ...s);

test("strips a required 33rd sign byte and independently left-pads a short scalar", () => {
  const r = new Uint8Array(32).fill(0x83);
  const raw = derToP1363(sequence([0, ...r], [0x23, 0x45]));
  assert.deepEqual(raw, Uint8Array.of(...r, ...new Uint8Array(30), 0x23, 0x45));
});

test("only accepts a complete canonical DER sequence of positive P-256 scalars", () => {
  const der = sequence([1], [1]);
  const order = Buffer.from("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551", "hex");
  for (const malformed of [
    Uint8Array.of(0x31, ...der.slice(1)), Uint8Array.of(...der, 0), der.slice(0, -1),
    Uint8Array.of(0x30, 0x81, der[1], ...der.slice(2)),
    Uint8Array.of(0x30, 7, 2, 0x81, 1, 1, 2, 1, 1),
    Uint8Array.of(0x30, 6, 3, 1, 1, 2, 1, 1),
    sequence([], [1]), sequence([0], [1]), sequence([0x80], [1]), sequence([0, 1], [1]),
    sequence(new Uint8Array(33).fill(1), [1]), sequence([0, ...order], [1]),
  ]) assert.throws(() => derToP1363(malformed), /Invalid P-256 DER signature/);
});

test("real ES256 DER signature verifies as P1363, and SPKI yields the JWK coordinates", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const message = Buffer.from("phase-one");
  const signature = derToP1363(sign("sha256", message, privateKey));
  const spki = publicKey.export({ type: "spki", format: "der" });
  const coordinates = p256PublicCoordinates(spki);
  const jwk = { kty: "EC", crv: "P-256", x: Buffer.from(coordinates.slice(0, 32)).toString("base64url"),
    y: Buffer.from(coordinates.slice(32)).toString("base64url") };
  assert.deepEqual(jwk, publicKey.export({ format: "jwk" }));
  assert.equal(verify("sha256", message, { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, signature), true);
  assert.throws(() => p256PublicCoordinates(spki.slice(0, -1)), /Invalid P-256 public key/);
  assert.throws(() => p256PublicCoordinates(generateKeyPairSync("ec", { namedCurve: "secp256k1" }).publicKey.export({ type: "spki", format: "der" })), /Invalid P-256 public key/);
});
