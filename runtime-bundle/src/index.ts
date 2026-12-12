import { orchestrationProtocolCompatibilityError } from '@t3tools/client-runtime/connection';
import { fetchRemoteEnvironmentDescriptor } from '@t3tools/client-runtime/environment';
import { DpopProof } from '@t3tools/client-runtime/relay';
import { layerRemoteHttpClient } from '@t3tools/client-runtime/rpc';
import * as Digest from 'effect/crypto/Digest';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Hex from 'effect/encoding/Hex';
import * as Layer from 'effect/Layer';
import type * as Socket from 'effect/socket/Socket';
import { ManagedRelay } from '@t3tools/client-runtime/relay';
import { makeConnections, type ConnectionHost } from './connections.ts';

interface RuntimeHost {
  readonly randomBytes: (length: number) => Uint8Array;
  readonly sha256: (bytes: Uint8Array) => Promise<Uint8Array>;
  readonly loadPublicJwk: () => Promise<DpopProof.DpopProofKey['publicJwk']>;
  readonly sign: (bytes: Uint8Array) => Promise<Uint8Array>;
  readonly fetch: typeof fetch;
  readonly webSocketFactory?: Socket.WebSocketConstructor["Service"];
  readonly connections?: ConnectionHost;
}

function httpOrigin(input: string): string {
  const url = new URL(input.trim());
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError('Enter an HTTP origin without a path, query, or credentials');
  }
  return url.origin;
}

export function createRuntime(host: RuntimeHost) {
  const sha256 = (algorithm: Digest.Algorithm, bytes: Uint8Array) =>
    Effect.promise(() => {
      if (algorithm.name !== 'SHA-256') throw new Error('Unsupported digest algorithm');
      return host.sha256(bytes);
    });
  const platform = Layer.mergeAll(
    layerRemoteHttpClient(host.fetch),
    Layer.succeed(SecureRandom.SecureRandom, SecureRandom.make(host.randomBytes)),
    Layer.succeed(Digest.Digest, Digest.Digest.of({
      digest: sha256,
      digestHex: (algorithm, bytes) => sha256(algorithm, bytes).pipe(Effect.map(Hex.encode)),
    })),
  );
  const loadKey = Effect.tryPromise({
    try: host.loadPublicJwk,
    catch: () => new DpopProof.DpopProofError({ message: 'Could not load HUKS proof key' }),
  }).pipe(Effect.map((publicJwk): DpopProof.DpopProofKey => ({
    publicJwk,
    sign: (bytes) => Effect.tryPromise({
      try: async () => {
        const signature = await host.sign(bytes);
        if (signature.length !== 64) throw new Error('ES256 signatures must be 64 bytes');
        return signature;
      },
      catch: () => new DpopProof.DpopProofError({ message: 'Could not create HUKS proof signature' }),
    }),
  })));

  // The shared error schema only accepts expo-secure-store or indexed-db; HUKS owns the actual key.
  const hostLayer = DpopProof.layerSigner({ keyStore: 'expo-secure-store', loadOrCreateKey: loadKey })
    .pipe(Layer.provideMerge(platform));

  return {
    connections: host.connections === undefined ? undefined : makeConnections(host.connections, host.fetch, host.randomBytes,
      hostLayer, (relayUrl, clientId) => ManagedRelay.layer({ relayUrl, clientId }), host.webSocketFactory),
    boot: () => Effect.runPromise(Effect.gen(function* () {
      const key = yield* loadKey;
      const thumbprint = yield* DpopProof.thumbprint(key.publicJwk);
      const proof = yield* DpopProof.createProof({ method: 'GET', url: 'https://localhost/', key });
      return { type: 'RUNTIME_READY' as const, thumbprint, proof };
    }).pipe(Effect.provide(platform))),
    ping: async (input: string, signal?: AbortSignal) => {
      const descriptor = await Effect.runPromise(
        fetchRemoteEnvironmentDescriptor({ httpBaseUrl: httpOrigin(input) }).pipe(Effect.provide(platform)),
        signal ? { signal } : undefined,
      );
      if (orchestrationProtocolCompatibilityError(descriptor) !== null) throw new Error('Unsupported T3 server protocol');
      return { environmentId: descriptor.environmentId, serverVersion: descriptor.serverVersion };
    },
  };
}
