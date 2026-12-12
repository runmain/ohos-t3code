import { Configuration, ConfigurationConstant, common, systemConfiguration } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { resourceManager } from '@kit.LocalizationKit';
import { PreferencesStorage } from '../platform/PreferencesStorage';

export type ThemeMode = 'light' | 'dark' | 'system';
interface SemanticColors {
  Background: string; Surface: string; Card: string; Primary: string; TextPrimary: string;
  TextSecondary: string; Border: string; Success: string; Warning: string; Error: string;
}

// Native sRGB values mirror the default palette in packages/shared/src/themePalettes.ts.
const LIGHT: SemanticColors = {
  Background: '#fcfcfc', Surface: '#ffffff', Card: '#fcfcfc', Primary: '#1b4ed8',
  TextPrimary: '#27272a', TextSecondary: '#71717b', Border: '#e4e4e7',
  Success: '#16804a', Warning: '#bb4d00', Error: '#c10007'
};
const DARK: SemanticColors = {
  Background: '#0a0a0a', Surface: '#111111', Card: '#111111', Primary: '#346bf1',
  TextPrimary: '#f5f5f5', TextSecondary: '#818181', Border: '#191919',
  Success: '#63d68e', Warning: '#ffb86a', Error: '#ff6467'
};

@ObservedV2
export class ThemeTokens {
  @Trace Background: string = LIGHT.Background;
  @Trace Surface: string = LIGHT.Surface;
  @Trace Card: string = LIGHT.Card;
  @Trace Primary: string = LIGHT.Primary;
  @Trace TextPrimary: string = LIGHT.TextPrimary;
  @Trace TextSecondary: string = LIGHT.TextSecondary;
  @Trace Border: string = LIGHT.Border;
  @Trace Success: string = LIGHT.Success;
  @Trace Warning: string = LIGHT.Warning;
  @Trace Error: string = LIGHT.Error;

  apply(colors: SemanticColors): void {
    this.Background = colors.Background;
    this.Surface = colors.Surface;
    this.Card = colors.Card;
    this.Primary = colors.Primary;
    this.TextPrimary = colors.TextPrimary;
    this.TextSecondary = colors.TextSecondary;
    this.Border = colors.Border;
    this.Success = colors.Success;
    this.Warning = colors.Warning;
    this.Error = colors.Error;
  }
}

@ObservedV2
export class ThemeManager {
  @Trace mode: ThemeMode = 'system';
  @Trace tokens: ThemeTokens = new ThemeTokens();
  private preferences: PreferencesStorage | undefined;
  private applicationContext: common.ApplicationContext | undefined;
  private windowClass: window.Window | undefined;
  private systemIsDark: boolean = false;
  private disposed: boolean = false;
  private observing: boolean = false;
  private barUpdates: Promise<void> = Promise.resolve();
  private readonly systemConfigurationCallback: systemConfiguration.UpdatedCallback = {
    onColorModeUpdated: (mode: ConfigurationConstant.ColorMode): void => {
      if (this.disposed) return;
      this.systemIsDark = mode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
      if (this.mode === 'system') this.applyColors();
    }
  };

  initialize(context: common.UIAbilityContext): void {
    if (this.disposed || this.applicationContext !== undefined) return;
    this.applicationContext = context.getApplicationContext();
    this.preferences = new PreferencesStorage(context);
    const stored = this.preferences.get('themeMode');
    this.mode = stored === 'light' || stored === 'dark' ? stored : 'system';
    try {
      this.systemIsDark = context.resourceManager.getConfigurationSync().colorMode === resourceManager.ColorMode.DARK;
      this.applicationContext.onSystemConfigurationUpdated(this.systemConfigurationCallback);
      this.observing = true;
    } catch (error) { this.observing = false; }
    this.applyApplicationColorMode();
    this.applyColors();
  }

  async setMode(mode: ThemeMode): Promise<void> {
    if (this.disposed) throw new Error('ThemeManager is disposed');
    await this.preferences?.put('themeMode', mode);
    if (this.disposed) return;
    this.mode = mode;
    this.applyApplicationColorMode();
    this.applyColors();
  }

  getMode(): ThemeMode { return this.mode; }
  attachWindow(windowClass: window.Window | undefined): void {
    this.windowClass = windowClass;
    if (windowClass !== undefined) { this.applyApplicationColorMode(); this.applyColors(); }
  }
  onConfigurationUpdate(configuration: Configuration): void {
    if (this.disposed || this.mode !== 'system') return;
    if (configuration.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK) this.systemIsDark = true;
    else if (configuration.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT) this.systemIsDark = false;
    this.applyColors();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.observing) {
      try { this.applicationContext?.offSystemConfigurationUpdated(this.systemConfigurationCallback); }
      catch (error) { /* The application context can already be detached during shutdown. */ }
    }
    this.observing = false;
    this.windowClass = undefined;
    this.applicationContext = undefined;
    this.preferences = undefined;
  }

  private applyApplicationColorMode(): void {
    const mode = this.mode === 'light' ? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT :
      this.mode === 'dark' ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK : ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
    try { this.applicationContext?.setColorMode(mode); }
    catch (error) { /* The semantic palette remains available if native appearance cannot be changed. */ }
  }

  private applyColors(): void {
    this.tokens.apply(this.mode === 'dark' || (this.mode === 'system' && this.systemIsDark) ? DARK : LIGHT);
    const target = this.windowClass;
    const text = this.tokens.TextPrimary;
    this.barUpdates = this.barUpdates.then(async (): Promise<void> => {
      if (this.disposed || target === undefined || target !== this.windowClass) return;
      try {
        await target.setWindowSystemBarProperties({ statusBarColor: '#00000000', statusBarContentColor: text,
          navigationBarColor: '#00000000', navigationBarContentColor: text });
      } catch (error) { /* Some window modes do not expose system bars. */ }
    });
  }
}
