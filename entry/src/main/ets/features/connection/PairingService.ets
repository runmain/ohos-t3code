import { RuntimeBridge } from '../../bridge/RuntimeBridge';
import { parsePairingInput } from '../../platform/ConnectionLinks';

export async function pairEnvironment(bridge: RuntimeBridge, value: string, code: string): Promise<void> {
  const input = parsePairingInput(value, code);
  const result = await bridge.request({ type: 'PAIR', value: input.pairingUrl ?? input.host, extra: input.pairingCode }).result;
  if (result.value !== undefined) await bridge.select(result.value);
}
