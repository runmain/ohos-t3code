import preferences from '@ohos.data.preferences';
import { common } from '@kit.AbilityKit';

type PreferenceKey = 'collapsedThreadGroups' | 'activeEnvironment' | 'themeMode' | 'modelPreference' | 'language' | 'clerkPublishableKey' | 'clerkTemplate' | 'relayUrl';

export class PreferencesStorage {
  private readonly storage: preferences.Preferences;
  private tail: Promise<void> = Promise.resolve();

  constructor(context: common.Context) {
    try { this.storage = preferences.getPreferencesSync(context, { name: 't3code_preferences' }); }
    catch (error) { throw new Error('Could not open preferences'); }
  }

  get(key: PreferenceKey): string {
    try {
      const value = this.storage.getSync(key, '');
      return typeof value === 'string' ? value : '';
    } catch (error) { return ''; }
  }

  put(key: PreferenceKey, value: string): Promise<void> {
    const operation = this.tail.then(async (): Promise<void> => {
      await this.storage.put(key, value);
      await this.storage.flush();
    });
    this.tail = operation.catch((): void => {});
    return operation;
  }
}
