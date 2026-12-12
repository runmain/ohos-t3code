import { TokenStore } from '@t3tools/client-runtime/authorization';
import { ConnectionTransientError, CredentialStore, ProfileStore, makePullRequestRoutingPermissions,
  PullRequestRoutingPermissions } from '@t3tools/client-runtime/connection';
import { ConnectionCatalogDocument, EMPTY_CONNECTION_CATALOG_DOCUMENT, Persistence,
  forgetRemovedConnectionsInCatalog, putRemoteDpopTokenInCatalog, registerConnectionInCatalog,
  removeCatalogValue, removeConnectionFromCatalog, replaceCatalogValue, setConnectionEnabledInCatalog,
  setConnectionPinnedInCatalog, setRoutesInCatalog } from '@t3tools/client-runtime/platform';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';

export interface EncryptedStorage {
  load(): Promise<string | undefined>;
  save(value: string): Promise<void>;
}

const json = Schema.fromJsonString(ConnectionCatalogDocument);
const catalogFailure = () => new ConnectionTransientError({ reason: 'remote-unavailable', detail: 'Could not access the encrypted connection catalog.' });

export const catalogLayer = (storage: EncryptedStorage) => Layer.effectContext(Effect.gen(function* () {
  const lock = yield* Semaphore.make(1);
  let current: ConnectionCatalogDocument | undefined;
  const load = Effect.gen(function* () {
    if (current !== undefined) return current;
    const raw = yield* Effect.tryPromise({ try: () => storage.load(), catch: catalogFailure });
    current = raw === undefined ? EMPTY_CONNECTION_CATALOG_DOCUMENT :
      yield* Schema.decodeEffect(json)(raw).pipe(Effect.mapError(catalogFailure));
    return current;
  });
  const update = (apply: (document: ConnectionCatalogDocument) => ConnectionCatalogDocument) =>
    lock.withPermit(Effect.gen(function* () {
      const next = apply(yield* load);
      const raw = yield* Schema.encodeEffect(json)(next).pipe(Effect.mapError(catalogFailure));
      yield* Effect.tryPromise({ try: () => storage.save(raw), catch: catalogFailure });
      current = next;
    })).pipe(Effect.uninterruptible);
  const read = <A>(project: (document: ConnectionCatalogDocument) => A) => lock.withPermit(load).pipe(Effect.map(project));
  const persistence = (operation: Persistence.ConnectionPersistenceError['operation']) =>
    Effect.mapError(() => new Persistence.ConnectionPersistenceError({ operation, message: 'Could not access the encrypted connection catalog.' }));
  const routing = yield* makePullRequestRoutingPermissions({
    read: read((doc) => doc.githubRoutingPermissions ?? []),
    write: (githubRoutingPermissions) => update((doc) => ({ ...doc, githubRoutingPermissions })),
  });
  return Context.make(Persistence.ConnectionTargetStore, {
    list: read((doc) => doc.targets).pipe(persistence('list-targets')),
    listRemoved: read((doc) => doc.removedEnvironmentIds ?? []).pipe(persistence('list-targets')),
    listDisabled: read((doc) => doc.disabledEnvironmentIds).pipe(persistence('list-disabled-targets')),
    listPinned: read((doc) => doc.pinnedEnvironmentIds).pipe(persistence('list-pinned-targets')),
  }).pipe(
    Context.add(Persistence.ConnectionRegistrationStore, {
      register: (registration, routes) => update((doc) => registerConnectionInCatalog(doc, registration, routes)).pipe(persistence('register-connection')),
      setRoutes: (id, routes) => update((doc) => setRoutesInCatalog(doc, id, routes)).pipe(persistence('set-connection-routes')),
      remove: (id, options) => update((doc) => removeConnectionFromCatalog(doc, id, options)).pipe(persistence('remove-connection')),
      setEnabled: (id, enabled) => update((doc) => setConnectionEnabledInCatalog(doc, id, enabled)).pipe(persistence('set-connection-enabled')),
      forgetRemoved: update(forgetRemovedConnectionsInCatalog).pipe(persistence('remove-connection')),
      setPinned: (id, pinned) => update((doc) => setConnectionPinnedInCatalog(doc, id, pinned)).pipe(persistence('set-connection-pinned')),
    }),
    Context.add(PullRequestRoutingPermissions, routing),
    Context.add(ProfileStore.ConnectionProfileStore, {
      get: (id) => read((doc) => Option.fromUndefinedOr(doc.profiles.find((entry) => entry.connectionId === id))),
      put: (profile) => update((doc) => ({ ...doc, profiles: replaceCatalogValue(doc.profiles, (entry) => entry.connectionId, profile) })),
      remove: (id) => update((doc) => ({ ...doc, profiles: removeCatalogValue(doc.profiles, (entry) => entry.connectionId, id) })),
    }),
    Context.add(CredentialStore.ConnectionCredentialStore, {
      get: (id) => read((doc) => Option.fromUndefinedOr(doc.credentials.find((entry) => entry.connectionId === id)?.credential)),
      put: (id, credential) => update((doc) => ({ ...doc, credentials: replaceCatalogValue(doc.credentials, (entry) => entry.connectionId, { connectionId: id, credential }) })),
      remove: (id) => update((doc) => ({ ...doc, credentials: removeCatalogValue(doc.credentials, (entry) => entry.connectionId, id) })),
    }),
    Context.add(TokenStore.RemoteDpopAccessTokenStore, {
      get: (id) => read((doc) => Option.fromUndefinedOr(doc.remoteDpopTokens.find((entry) => entry.environmentId === id))),
      put: (token) => update((doc) => putRemoteDpopTokenInCatalog(doc, token)),
      remove: (id) => update((doc) => ({ ...doc, remoteDpopTokens: removeCatalogValue(doc.remoteDpopTokens, (entry) => entry.environmentId, id) })),
    }),
  );
}));
