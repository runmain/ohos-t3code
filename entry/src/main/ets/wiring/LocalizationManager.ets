import { common, systemConfiguration } from '@kit.AbilityKit';
import { i18n } from '@kit.LocalizationKit';
import { PreferencesStorage } from '../platform/PreferencesStorage';

export const SUPPORTED_LANGUAGES: string[] = ['', 'en', 'zh-CN', 'de', 'es', 'fr', 'ja', 'ko', 'pl', 'pt-BR', 'ru', 'sv'];

function resourceName(source: string): string {
  let hash = 2166136261;
  for (let index = 0; index < source.length; index++) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619) >>> 0;
  return `ohos_${hash.toString(16)}`;
}

@ObservedV2
export class LocalizationManager {
  @Trace language: string = '';
  @Trace revision: number = 0;
  private context: common.UIAbilityContext | undefined;
  private preferences: PreferencesStorage | undefined;
  private cache: Map<string, string> = new Map<string, string>();
  private observing: boolean = false;
  private windowLoaded: boolean = false;
  private disposed: boolean = false;
  private readonly systemConfigurationCallback: systemConfiguration.UpdatedCallback = {
    onLanguageUpdated: (language: string): void => {
      if (this.disposed || !this.windowLoaded || this.language !== '') return;
      try { this.context?.getApplicationContext().setLanguage(language); }
      catch (error) { return; }
      this.refresh();
    }
  };

  initialize(context: common.UIAbilityContext): void {
    if (this.disposed || this.context !== undefined) return;
    this.context = context;
    this.preferences = new PreferencesStorage(context);
    const stored = this.preferences.get('language');
    this.language = SUPPORTED_LANGUAGES.includes(stored) ? stored : '';
    try {
      context.getApplicationContext().onSystemConfigurationUpdated(this.systemConfigurationCallback);
      this.observing = true;
    } catch (error) { this.observing = false; }
  }

  applyLanguage(): void {
    if (this.disposed || this.context === undefined) return;
    this.windowLoaded = true;
    try { this.applyNativeLanguage(this.language); }
    catch (error) { /* The window may be closing while its load completes. */ }
    this.refresh();
  }

  async setLanguage(language: string): Promise<void> {
    const preferences = this.preferences;
    if (this.disposed || this.context === undefined || preferences === undefined || !SUPPORTED_LANGUAGES.includes(language)) {
      throw new Error('Unsupported language preference');
    }
    try { this.applyNativeLanguage(language); }
    catch (error) { throw new Error('Language could not be applied'); }
    this.language = language;
    this.refresh();
    try { await preferences.put('language', language); }
    catch (error) { throw new Error('Language could not be saved'); }
  }

  refresh(): void {
    if (this.disposed) return;
    this.cache.clear();
    this.revision += 1;
  }

  text(source: string, args: string[] = [], catalogKey: string = ''): string {
    const name = catalogKey === '' ? resourceName(source) : `mobile_${catalogKey}`;
    const key = `${this.revision}:${name}`;
    let translated = this.cache.get(key);
    if (translated === undefined) {
      try { translated = this.context?.resourceManager.getStringByNameSync(name) ?? source; }
      catch (error) { translated = source; }
      this.cache.set(key, translated);
    }
    return translated.replace(/%(\d+)\$s/g, (match: string, index: string): string => args[Number(index) - 1] ?? match);
  }

  plural(name: string, count: number, fallback: string): string {
    try { return (this.context?.resourceManager.getIntPluralStringByNameSync(name, count, count.toString()) ?? fallback).replace(/%1\$s/g, count.toString()); }
    catch (error) { return fallback.replace(/%1\$s/g, count.toString()); }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.windowLoaded = false;
    if (this.observing) {
      try { this.context?.getApplicationContext().offSystemConfigurationUpdated(this.systemConfigurationCallback); }
      catch (error) { /* Ability teardown can precede native callback removal. */ }
    }
    this.observing = false;
    this.context = undefined;
    this.preferences = undefined;
    this.cache.clear();
  }

  private applyNativeLanguage(language: string): void {
    try {
      this.context?.getApplicationContext().setLanguage(language === '' ? i18n.System.getSystemLanguage() : language);
    } catch (error) {
      throw new Error('Language could not be applied');
    }
  }
}
