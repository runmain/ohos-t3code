import { RuntimeBridge } from '../../bridge/RuntimeBridge';
import { openClerkSignIn } from './ClerkOAuthService';

export async function startCloudSignIn(bridge: RuntimeBridge, strategy: string): Promise<void> {
  const context = bridge.getContext();
  if (context === undefined) return;
  const result = await bridge.request({ type: 'AUTH_BEGIN', value: strategy }).result;
  if (result.value === undefined) throw new Error('Sign-in could not be started');
  bridge.state.cloud = 'waiting';
  try { await openClerkSignIn(context, result.value); }
  catch (error) {
    await bridge.request({ type: 'AUTH_CANCEL' }).result;
    throw new Error('Could not open sign-in');
  }
}
