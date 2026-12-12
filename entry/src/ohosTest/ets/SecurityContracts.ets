import { url } from '@kit.ArkTS';
import { KeyLifecycle } from '../../main/ets/platform/KeyLifecycle';
import { StorageAccessError } from '../../main/ets/platform/StorageRecovery';
import { packCatalog, unpackCatalog } from '../../main/ets/platform/CatalogFrame';
import { CommandRequests } from '../../main/ets/bridge/CommandRequests';

class KeyCode extends Error {
  code: number;
  constructor(code: number) { super('Isolated native key failure'); this.code = code; }
}

function check(value: boolean, name: string): void { if (!value) throw new Error(name); }

export async function runSecurityContracts(): Promise<void> {
  const keys = new KeyLifecycle();
  let generated = 0;
  const absent = new KeyCode(12000011);
  const missing = async (): Promise<boolean> => { throw absent; };
  const generate = async (): Promise<void> => { generated++; };
  await Promise.all([keys.ensure('isolated-test', missing, generate), keys.ensure('isolated-test', missing, generate)]);
  check(generated === 1, 'C1: concurrent first start must generate one key');
  let refused = false;
  const locked = new KeyCode(12000015);
  try { await keys.ensure('isolated-test', async (): Promise<boolean> => { throw locked; }, generate); }
  catch (error) { refused = true; }
  check(refused && generated === 1, 'C1/M5: a locked key must never be replaced');
  await keys.ensure('isolated-test', async (): Promise<boolean> => true, generate);
  check(generated === 1, 'C1: existing keys must be reused after recovery');

  const sealed = new Uint8Array(17).fill(1);
  const frame = packCatalog(new Uint8Array(12).fill(2), sealed);
  check(unpackCatalog(frame).ciphertext.length === 1, 'M5: framed credentials round trip');
  let invalid = false;
  try { unpackCatalog(new Uint8Array(3)); } catch (error) { invalid = true; }
  check(invalid, 'M5: invalid framing must fail');
  const unavailable = new StorageAccessError('catalog.enc', 'unavailable');
  const lost = new StorageAccessError('catalog.enc', 'reset-required');
  check(unavailable.kind !== lost.kind && lost.file === 'catalog.enc', 'M5: reset targets only the failed credential file');

  const query = new url.URLParams('name=a+b&name=c%2Bd&next=%2Fpath%3Fx%3D1');
  check(query.getAll('name').join('|') === 'a b|c+d', 'L6: repeated form parameters round trip');
  query.set('space', 'two words');
  check(query.toString().includes('space=two+words'), 'L6: form encoding preserves spaces');
  try {
    const endpoint = url.URL.parseURL('../api#result', 'https://fixture.invalid/base/child/');
    check(endpoint.href === 'https://fixture.invalid/base/api#result', 'L6: relative URL resolution matches WHATWG');
  } catch (error) { throw new Error('L6: native URL resolution failed'); }

  const requests = new CommandRequests();
  const first = requests.create(0);
  const second = requests.create(0);
  check(first.commandId !== second.commandId, 'M2: allocated IDs must be distinct');
  requests.receive({ type: 'DONE', id: second.commandId });
  await second.result;
  const cancelled = first.result.then((): boolean => false, (): boolean => true);
  requests.fail(first.commandId, 'Cancelled');
  check(await cancelled, 'M2: cancellation settles the allocated command');
  check(requests.size === 0, 'M2: no pending entries survive settlement');
}
