import { common } from '@kit.AbilityKit';

export function openClerkSignIn(context: common.UIAbilityContext, address: string): Promise<void> {
  // Only open the HTTPS destination provided by the Clerk frontend API.
  if (!address.startsWith('https://')) return Promise.reject(new Error('Invalid sign-in destination'));
  return context.openLink(address, { appLinkingOnly: false });
}
