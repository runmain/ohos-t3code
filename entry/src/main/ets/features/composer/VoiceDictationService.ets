import { abilityAccessCtrl, Permissions } from '@kit.AbilityKit';
import { audio } from '@kit.AudioKit';
import { speechRecognizer } from '@kit.CoreSpeechKit';
import { i18n } from '@kit.LocalizationKit';
import type common from '@ohos.app.ability.common';

const MICROPHONE_PERMISSION: Permissions = 'ohos.permission.MICROPHONE';
const FRAME_BYTES = 640;
const MAX_AUDIO_BYTES = 1_920_000;
const MAX_LISTENING_MS = 60_000;
const FINISH_TIMEOUT_MS = 1_500;
const LEVEL_INTERVAL_MS = 100;
const NO_AUDIO_MS = 2_000;

export type VoiceDictationState = 'idle' | 'starting' | 'listening' | 'finishing' | 'unavailable' | 'denied' | 'failed';
export type VoiceFailureReason = 'microphone-denied' | 'microphone-unavailable' | 'recognition-service-unavailable' | 'no-speech' | 'unknown';

export default class VoiceDictationService {
  private static owner: VoiceDictationService | undefined = undefined;
  private captureGeneration: number = -1;
  private state: VoiceDictationState = 'idle';
  private generation: number = 0;
  private disposed: boolean = false;
  private cleaning: boolean = false;
  private sessionId: string = '';
  private engine: speechRecognizer.SpeechRecognitionEngine | undefined = undefined;
  private capturer: audio.AudioCapturer | undefined = undefined;
  private readDataListener: ((buffer: ArrayBuffer) => void) | undefined = undefined;
  private captureStartRequested: boolean = false;
  private captureCleanup: Promise<void> | undefined = undefined;
  private finishPromise: Promise<void> | undefined = undefined;
  private finishCompletion: (() => void) | undefined = undefined;
  private durationTimer: number | undefined = undefined;
  private permissionPromptGeneration: number = -1;
  private listenGuard: (() => boolean) | undefined = undefined;
  private textListener: ((text: string) => void) | undefined = undefined;
  private stateListener: ((state: string) => void) | undefined = undefined;
  private errorListener: ((reason: VoiceFailureReason) => void) | undefined = undefined;
  private levelListener: ((level: number) => void) | undefined = undefined;
  private startedAt: number | undefined = undefined;
  private lastFrameAt: number | undefined = undefined;
  private lastLevelAt: number | undefined = undefined;
  private squareSum: number = 0;
  private sampleCount: number = 0;
  private acceptedAudioBytes: number = 0;
  private pendingAudio: Uint8Array = new Uint8Array(0);
  private receivedResult: boolean = false;

  static available(_language: string = ''): boolean {
    try {
      return canIUse('SystemCapability.AI.SpeechRecognizer') &&
        canIUse('SystemCapability.Multimedia.Audio.Capturer');
    } catch {
      return false;
    }
  }

  static systemLanguage(): string {
    try { return i18n.System.getSystemLanguage(); }
    catch { return 'en-US'; }
  }

  static recognitionLanguage(): string {
    return 'zh-CN';
  }

  listeningStartedAt(): number | undefined {
    return this.state === 'listening' && !this.cleaning && !this.disposed ? this.startedAt : undefined;
  }

  noAudioDelay(): number | undefined {
    const start = this.listeningStartedAt();
    if (start === undefined) return undefined;
    return Math.max(0, (this.lastFrameAt ?? start) + NO_AUDIO_MS - Date.now());
  }

  isPermissionPromptPending(): boolean {
    return this.permissionPromptGeneration === this.generation && this.state === 'starting';
  }

  async start(context: common.UIAbilityContext, language: string, onText: (text: string) => void,
    onState: (state: string) => void, onError?: (reason: VoiceFailureReason) => void,
    canListen?: () => boolean, onLevel?: (level: number) => void): Promise<void> {
    if (this.disposed || this.cleaning || this.state === 'starting' || this.state === 'listening' || this.state === 'finishing') return;
    const generation = ++this.generation;
    this.textListener = onText;
    this.stateListener = onState;
    this.errorListener = onError;
    this.listenGuard = canListen;
    this.resetAudio();
    this.levelListener = onLevel;
    this.receivedResult = false;
    this.setState('starting');
    if (!VoiceDictationService.available(language)) {
      this.setState('unavailable');
      return;
    }

    try {
      // @SuppressWarnings syscap
      const manager = abilityAccessCtrl.createAtManager();
      // @SuppressWarnings syscap
      this.permissionPromptGeneration = generation;
      const permission = await manager.requestPermissionsFromUser(context, [MICROPHONE_PERMISSION]).finally((): void => {
        if (this.permissionPromptGeneration === generation) this.permissionPromptGeneration = -1;
      });
      if (!this.isCurrent(generation)) return;
      if (!permission.authResults || permission.authResults.length === 0 ||
        permission.authResults[0] !== abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) {
        this.failWithReason('microphone-denied', 'denied');
        return;
      }
      if (this.listenGuard !== undefined && !this.listenGuard()) {
        await this.cancel();
        return;
      }

      while (VoiceDictationService.owner && VoiceDictationService.owner !== this) {
        await VoiceDictationService.owner.cancel();
        if (!this.isCurrent(generation)) return;
      }
      VoiceDictationService.owner = this;
      // CoreSpeechKit's offline recognizer supports Mandarin (zh-CN) only.
      // @SuppressWarnings syscap
      const engine = await speechRecognizer.createEngine({ language: VoiceDictationService.recognitionLanguage(), online: 1 });
      if (!this.isCurrent(generation)) {
        this.shutdownLateEngine(engine);
        return;
      }
      this.engine = engine;
      this.sessionId = `voice-${Date.now()}-${generation}`;
      // @SuppressWarnings syscap
      engine.setListener({
        onStart: (sessionId: string) => {
          if (sessionId === this.sessionId) void this.startCapture(generation);
        },
        onEvent: () => {},
        onResult: (sessionId: string, result: speechRecognizer.SpeechRecognitionResult) => {
          if (!this.isCurrent(generation) || sessionId !== this.sessionId ||
            this.state === 'failed' || this.state === 'idle') return;
          if (typeof result.result === 'string' && result.result.trim() !== '') {
            this.receivedResult = true;
            try {
              this.textListener?.(result.result);
            } catch {
              // The owning UI can fail independently of the native recognition session.
            }
          }
        },
        onComplete: (sessionId: string) => {
          if (!this.isCurrent(generation) || sessionId !== this.sessionId) return;
          if (this.state === 'finishing') {
            this.finishCompletion?.();
          } else {
            if (!this.receivedResult) void this.fail(generation, 'no-speech');
            else void this.completeRecognition(generation);
          }
        },
        onError: (sessionId: string, errorCode: number, _errorMessage: string) => {
          if (this.isCurrent(generation) && sessionId === this.sessionId) {
            void this.fail(generation, 'recognition-service-unavailable');
          }
        },
      });
      // @SuppressWarnings syscap
      this.durationTimer = setTimeout((): void => { void this.fail(generation); }, 10_000);
      engine.startListening({
        sessionId: this.sessionId,
        audioInfo: {
          audioType: 'pcm',
          sampleRate: 16_000,
          soundChannel: 1,
          sampleBit: 16,
        },
      });
    } catch {
      if (!this.isCurrent(generation)) return;
      await this.fail(generation, 'recognition-service-unavailable');
    }
  }

  async finish(): Promise<void> {
    if (this.disposed || this.cleaning || this.state === 'idle' || this.state === 'unavailable' ||
      this.state === 'denied' || this.state === 'failed') return;
    if (this.state === 'starting') return this.cancel();
    if (this.finishPromise) return this.finishPromise;
    const generation = this.generation;
    this.clearDurationTimer();
    this.setState('finishing');
    this.finishPromise = this.finishCurrent(generation);
    try {
      await this.finishPromise;
    } finally {
      this.finishPromise = undefined;
    }
  }

  async cancel(): Promise<void> {
    this.errorListener = undefined;
    this.levelListener = undefined;
    if (this.disposed || this.cleaning) return this.stopCapture();
    this.cleaning = true;
    this.generation++;
    this.clearDurationTimer();
    if (this.state === 'listening') this.setState('finishing');
    this.finishCompletion?.();
    this.finishCompletion = undefined;
    this.permissionPromptGeneration = -1;
    this.listenGuard = undefined;
    this.textListener = undefined;
    await this.stopCapture();
    this.cancelEngine();
    this.shutdownEngine();
    this.resetAudio();
    this.cleaning = false;
    this.setState('idle');
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.textListener = undefined;
    this.stateListener = undefined;
    this.errorListener = undefined;
    this.levelListener = undefined;
    this.disposed = true;
    this.generation++;
    this.clearDurationTimer();
    this.finishCompletion?.();
    this.finishCompletion = undefined;
    this.permissionPromptGeneration = -1;
    this.listenGuard = undefined;
    await this.stopCapture();
    this.cancelEngine();
    this.shutdownEngine();
    this.resetAudio();
    this.setState('idle');
  }

  private async startCapture(generation: number): Promise<void> {
    if (!this.isCurrent(generation) || this.state !== 'starting' || !this.engine ||
      this.captureGeneration === generation || this.capturer) return;
    this.captureGeneration = generation;
    if (this.listenGuard && !this.listenGuard()) return this.cancel();
    try {
      const options: audio.AudioCapturerOptions = {
        streamInfo: {
          samplingRate: 16_000 as audio.AudioSamplingRate,
          channels: 1 as audio.AudioChannel,
          sampleFormat: 1 as audio.AudioSampleFormat,
          encodingType: 0 as audio.AudioEncodingType,
        },
        capturerInfo: {
          source: 1 as audio.SourceType,
          capturerFlags: 0,
        },
      };
      // @SuppressWarnings syscap
      const capturer = await audio.createAudioCapturer(options);
      if (!this.isCurrent(generation) || this.state !== 'starting') {
        await this.releaseCapturer(capturer, undefined, false);
        return;
      }
      this.capturer = capturer;
      const listener = (buffer: ArrayBuffer): void => this.consumeAudio(buffer, generation);
      this.readDataListener = listener;
      // @SuppressWarnings syscap
      capturer.on('readData', listener);
      this.captureStartRequested = true;
      // @SuppressWarnings syscap
      await capturer.start();
      if (!this.isCurrent(generation) || this.state !== 'starting') {
        if (this.capturer === capturer) await this.stopCapture();
        return;
      }
      if (this.listenGuard !== undefined && !this.listenGuard()) {
        await this.cancel();
        return;
      }
      this.clearDurationTimer();
      this.startedAt = Date.now();
      this.setState('listening');
      this.durationTimer = setTimeout(() => {
        if (this.isCurrent(generation)) void this.finish();
      }, MAX_LISTENING_MS);
    } catch {
      await this.fail(generation, 'microphone-unavailable');
    }
  }

  private consumeAudio(buffer: ArrayBuffer, generation: number): void {
    if (!this.isCurrent(generation) || this.state !== 'listening' || !this.engine) return;
    try {
      const source = new Uint8Array(buffer);
      const remaining = MAX_AUDIO_BYTES - this.acceptedAudioBytes;
      const take = Math.min(source.byteLength, Math.max(0, remaining));
      const combined = new Uint8Array(this.pendingAudio.byteLength + take);
      combined.set(this.pendingAudio, 0);
      combined.set(source.subarray(0, take), this.pendingAudio.byteLength);
      this.acceptedAudioBytes += take;
      let offset = 0;
      while (combined.byteLength - offset >= FRAME_BYTES) {
        const frame = combined.slice(offset, offset + FRAME_BYTES);
        // @SuppressWarnings syscap
        this.engine.writeAudio(this.sessionId, frame);
        offset += FRAME_BYTES;
      }
      this.pendingAudio = combined.slice(offset);
      if (offset > 0) {
        this.lastFrameAt = Date.now();
        if (this.levelListener) this.measureLevel(combined, offset, this.lastFrameAt);
      }
      if (this.acceptedAudioBytes >= MAX_AUDIO_BYTES) {
        void Promise.resolve().then((): void => {
          if (this.isCurrent(generation)) void this.finish();
        });
      }
    } catch {
      void Promise.resolve().then((): void => {
        if (this.isCurrent(generation)) void this.fail(generation);
      });
    }
  }

  private measureLevel(pcm: Uint8Array, bytes: number, now: number): void {
    const samples = new DataView(pcm.buffer, pcm.byteOffset, bytes);
    for (let offset = 0; offset < bytes; offset += 2) {
      const sample = samples.getInt16(offset, true);
      this.squareSum += sample * sample;
    }
    this.sampleCount += bytes / 2;
    if (this.lastLevelAt !== undefined && now - this.lastLevelAt < LEVEL_INTERVAL_MS) return;
    const level = Math.sqrt(this.squareSum / this.sampleCount) / 32768;
    this.lastLevelAt = now;
    this.squareSum = 0;
    this.sampleCount = 0;
    try { this.levelListener?.(level); } catch { /* Meter rendering must not end recognition. */ }
  }

  private async finishCurrent(generation: number): Promise<void> {
    await this.stopCapture();
    if (!this.isCurrent(generation)) return;
    const engine = this.engine;
    if (!engine) {
      this.setState('idle');
      return;
    }
    let complete: (() => void) | undefined;
    const completed = new Promise<void>(resolve => { complete = resolve; });
    this.finishCompletion = complete;
    try {
      // @SuppressWarnings syscap
      engine.finish(this.sessionId);
    } catch {
      if (!this.isCurrent(generation)) return;
      await this.fail(generation);
      return;
    }
    let timeout: number | undefined = undefined;
    await Promise.race([
      completed,
      new Promise<void>(resolve => { timeout = setTimeout(resolve, FINISH_TIMEOUT_MS); }),
    ]);
    if (timeout !== undefined) clearTimeout(timeout);
    if (!this.isCurrent(generation)) return;
    this.finishCompletion = undefined;
    await this.stopCapture();
    this.shutdownEngine();
    this.resetAudio();
    if (this.state === 'finishing') {
      if (!this.receivedResult) this.failWithReason('no-speech');
      else this.setState('idle');
    }
  }

  private async completeRecognition(generation: number): Promise<void> {
    if (this.cleaning) return;
    this.cleaning = true;
    this.setState('finishing');
    this.clearDurationTimer();
    await this.stopCapture();
    if (!this.isCurrent(generation)) { this.cleaning = false; return; }
    this.shutdownEngine();
    this.resetAudio();
    this.cleaning = false;
    if (this.state !== 'failed') this.setState('idle');
  }

  private async fail(generation: number, reason: VoiceFailureReason = 'recognition-service-unavailable'): Promise<void> {
    if (!this.isCurrent(generation) || this.cleaning) return;
    this.cleaning = true;
    this.generation++;
    this.clearDurationTimer();
    this.setState('finishing');
    this.finishCompletion?.();
    this.finishCompletion = undefined;
    await this.stopCapture();
    this.cancelEngine();
    this.shutdownEngine();
    this.resetAudio();
    this.cleaning = false;
    if (!this.disposed) this.failWithReason(reason);
  }

  private async stopCapture(): Promise<void> {
    if (this.captureCleanup) return this.captureCleanup;
    const capturer = this.capturer;
    if (!capturer) return;
    const listener = this.readDataListener;
    const shouldStop = this.captureStartRequested;
    this.capturer = undefined;
    this.readDataListener = undefined;
    this.captureStartRequested = false;
    this.captureCleanup = this.releaseCapturer(capturer, listener, shouldStop);
    try {
      await this.captureCleanup;
    } finally {
      this.captureCleanup = undefined;
    }
  }

  private async releaseCapturer(capturer: audio.AudioCapturer, listener: ((buffer: ArrayBuffer) => void) | undefined,
    shouldStop: boolean): Promise<void> {
    if (listener) {
      try {
        // @SuppressWarnings syscap
        capturer.off('readData', listener);
      } catch {
        // Continue releasing the capturer even when listener removal fails.
      }
    }
    if (shouldStop) {
      try {
        // @SuppressWarnings syscap
        await capturer.stop();
      } catch {
        // A failed or concurrently stopped capture still needs release.
      }
    }
    try {
      // @SuppressWarnings syscap
      await capturer.release();
    } catch {
      // Native release failures are contained at the adapter boundary.
    }
  }

  private cancelEngine(): void {
    const engine = this.engine;
    if (!engine) return;
    try {
      // @SuppressWarnings syscap
      engine.cancel(this.sessionId);
    } catch {
      // Shutdown remains required even if cancellation fails.
    }
  }

  private shutdownEngine(): void {
    const engine = this.engine;
    this.engine = undefined;
    if (!engine) return;
    try {
      // @SuppressWarnings syscap
      engine.shutdown();
    } catch {
      // There is no further native resource to release from this wrapper.
    }
  }

  private shutdownLateEngine(engine: speechRecognizer.SpeechRecognitionEngine): void {
    try {
      // @SuppressWarnings syscap
      engine.shutdown();
    } catch {
      // A late engine is no longer owned by the active session.
    }
  }

  private resetAudio(): void {
    this.startedAt = undefined;
    this.lastFrameAt = undefined;
    this.lastLevelAt = undefined;
    this.levelListener = undefined;
    this.squareSum = 0;
    this.sampleCount = 0;
    this.acceptedAudioBytes = 0;
    this.pendingAudio = new Uint8Array(0);
  }

  private clearDurationTimer(): void {
    if (this.durationTimer === undefined) return;
    clearTimeout(this.durationTimer);
    this.durationTimer = undefined;
  }

  private isCurrent(generation: number): boolean {
    return !this.disposed && generation === this.generation;
  }

  private setState(state: VoiceDictationState): void {
    this.state = state;
    if (state !== 'starting' && state !== 'listening' && state !== 'finishing') {
      if (VoiceDictationService.owner === this) VoiceDictationService.owner = undefined;
      this.listenGuard = undefined;
      this.textListener = undefined;
      this.errorListener = undefined;
    }
    if (state !== 'starting' && state !== 'listening') this.levelListener = undefined;
    try {
      this.stateListener?.(state);
    } catch {
      // UI state observers must not interfere with resource cleanup.
    }
  }

  private failWithReason(reason: VoiceFailureReason, state: VoiceDictationState = 'failed'): void {
    const notify = this.errorListener;
    this.errorListener = undefined;
    this.setState(state);
    try { notify?.(reason); } catch { /* UI feedback must not interrupt native cleanup. */ }
  }
}
