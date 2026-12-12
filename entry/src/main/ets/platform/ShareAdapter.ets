import { systemShare } from '@kit.ShareKit';
import type common from '@ohos.app.ability.common';

export default class ShareAdapter {
  private controller: systemShare.ShareController | undefined = undefined;
  private dismissListener: (() => void) | undefined = undefined;
  private disposed: boolean = false;

  static available(): boolean {
    try {
      return canIUse('SystemCapability.Collaboration.SystemShare');
    } catch {
      return false;
    }
  }

  async share(context: common.UIAbilityContext, title: string, text: string): Promise<boolean> {
    if (this.disposed || this.controller || !ShareAdapter.available()) return false;
    const snippet = text.trim();
    if (!snippet || snippet.length > 16_000) return false;

    let controller: systemShare.ShareController | undefined = undefined;
    let listener: (() => void) | undefined = undefined;
    try {
      const record: systemShare.SharedRecord = { utd: 'general.plain-text', content: snippet };
      const trimmedTitle = title.trim().slice(0, 160);
      if (trimmedTitle) record.title = trimmedTitle;
      // @SuppressWarnings syscap
      const data = new systemShare.SharedData(record);
      // @SuppressWarnings syscap
      const nextController = new systemShare.ShareController(data);
      const nextListener = (): void => {
        if (this.controller !== nextController) return;
        this.removeDismissListener(nextController, nextListener);
        this.controller = undefined;
        this.dismissListener = undefined;
      };
      controller = nextController;
      listener = nextListener;
      this.controller = nextController;
      this.dismissListener = nextListener;
      // @SuppressWarnings syscap
      nextController.on('dismiss', nextListener);
      // @SuppressWarnings syscap
      await nextController.show(context, { previewMode: systemShare.SharePreviewMode.DEFAULT });
      return true;
    } catch {
      if (controller && listener) this.removeDismissListener(controller, listener);
      if (this.controller === controller) {
        this.controller = undefined;
        this.dismissListener = undefined;
      }
      return false;
    }
  }

  dispose(): void {
    this.disposed = true;
    const controller = this.controller;
    const listener = this.dismissListener;
    this.controller = undefined;
    this.dismissListener = undefined;
    if (controller && listener) this.removeDismissListener(controller, listener);
  }

  private removeDismissListener(controller: systemShare.ShareController, listener: () => void): void {
    try {
      // @SuppressWarnings syscap
      controller.off('dismiss', listener);
    } catch {
      // The share panel owns its own lifetime; listener cleanup is best effort.
    }
  }
}
