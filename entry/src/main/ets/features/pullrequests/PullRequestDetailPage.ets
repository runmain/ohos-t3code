import { common } from '@kit.AbilityKit';
import { url } from '@kit.ArkTS';
import { pasteboard } from '@kit.BasicServicesKit';
import ShareAdapter from '../../platform/ShareAdapter';
import { LocalizationManager } from '../../wiring/LocalizationManager';
import { DeveloperAckMessage, PullRequestActionInputMessage, PullRequestActivityMessage, PullRequestCheckMessage, PullRequestChecksResultMessage,
  PullRequestApproveInputMessage, PullRequestCommentInputMessage, PullRequestCommentMessage, PullRequestDetailMessage, PullRequestDiffPageInputMessage,
  PullRequestDiffResultMessage, PullRequestRefMessage } from '../../bridge/BridgeMessages';
import { RuntimeBridge } from '../../bridge/RuntimeBridge';
import { ReviewDiffPage } from '../review/ReviewDiffPage';

@ComponentV2
export struct PullRequestDetailPage {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param resolvedReference: PullRequestRefMessage | undefined = undefined;
  @Param pullRequest: PullRequestDetailMessage = {
    provider: '', host: '', projectId: '', projectTitle: '', repository: '', number: 0, title: '', url: '', author: null,
    headBranch: '', baseBranch: '', state: 'open', isDraft: false, mergeability: 'unknown', additions: 0, deletions: 0,
    createdAt: '', updatedAt: '', labels: [], body: '', workspaceRoot: '', changedFiles: 0, mergedAt: null, closedAt: null,
    reviewers: [], checks: [], headSha: '',
  };
  @Local detail: PullRequestDetailMessage = this.pullRequest;
  @Local diff: PullRequestDiffResultMessage | undefined = undefined;
  @Local comments: PullRequestCommentMessage[] = [];
  @Local commentText: string = '';
  @Local feedback: string = '';
  @Local busy: boolean = false;
  @Local mergeMethod: string = '';

  private visible: boolean = false;
  private request: number = 0;
  private share: ShareAdapter | undefined = undefined;

  aboutToAppear(): void {
    this.visible = true;
    this.share = new ShareAdapter();
    this.detail = this.pullRequest;
    void this.refresh();
  }
  aboutToDisappear(): void {
    this.visible = false;
    this.request++;
    this.share?.dispose();
    this.share = undefined;
  }
  private linkUrl(): string {
    const value = this.detail.url;
    if (!/^https?:\/\//i.test(value) || /[\u0000-\u0020\u007f\\]/.test(value)) return '';
    try {
      const parsed = url.URL.parseURL(value);
      return parsed.hostname && !parsed.username && !parsed.password ? value : '';
    } catch (error) { return ''; }
  }
  private async linkAction(action: string): Promise<void> {
    const link = this.linkUrl();
    if (!link || !this.visible) return;
    try {
      if (action === 'copy') {
        await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, link));
        if (this.visible) this.feedback = this.i18n.text('Link copied');
        return;
      }
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      if (!context) throw new Error('Missing context');
      if (action === 'open') await context.openLink(link);
      else if (!await this.share?.share(context, this.detail.title, link)) throw new Error('Share unavailable');
    } catch (error) {
      if (this.visible) this.feedback = this.i18n.text('Could not complete the action. Check your connection and access.');
    }
  }
  private async refresh(): Promise<void> {
    if (!this.visible) return;
    const request = this.request + 1;
    this.feedback = '';
    try { await this.reload(); }
    catch (error) {
      if (this.visible && request === this.request) this.feedback = this.i18n.text('Could not refresh the pull request.');
    }
  }
  private reference(): PullRequestRefMessage {
    return this.resolvedReference ?? { projectId: this.detail.projectId, host: this.pullRequest.host,
      repository: this.detail.repository, number: this.detail.number };
  }
  private methods(): string[] {
    const capabilities = this.detail.mergeCapabilities;
    return (this.detail.capabilities?.mergeMethods ?? []).filter((method: string): boolean =>
      method === 'merge' ? capabilities?.merge === true : method === 'squash' ? capabilities?.squash === true :
        method === 'rebase' ? capabilities?.rebase === true : method === 'fast-forward' && capabilities?.['fast-forward'] === true);
  }
  private allowed(action: string): boolean {
    return this.detail.capabilities?.actions.includes(action) === true && this.detail.viewerPermissions?.actions.includes(action) === true &&
      (action === 'reopen' ? this.detail.state === 'closed' : this.detail.state === 'open');
  }
  private async reload(): Promise<void> {
    if (!this.bridge || !this.visible) return;
    const request = ++this.request;
    const ref = this.reference();
    const detail = await this.bridge.developer<PullRequestDetailMessage>({ kind: 'pull-request-detail', environmentId: this.environmentId, input: ref });
    if (request !== this.request || !this.visible) return;
    const checks = await this.bridge.developer<PullRequestChecksResultMessage>({ kind: 'pull-request-checks', environmentId: this.environmentId, input: ref });
    if (request !== this.request || !this.visible) return;
    const activity = await this.bridge.developer<PullRequestActivityMessage>({ kind: 'pull-request-activity', environmentId: this.environmentId, input: ref });
    if (request !== this.request || !this.visible) return;
    detail.host = detail.host || ref.host || this.pullRequest.host;
    detail.state = checks.state;
    detail.checks = checks.checks;
    this.detail = detail;
    this.comments = activity.comments;
    if (!this.methods().includes(this.mergeMethod)) this.mergeMethod = this.methods()[0] ?? '';
  }
  private actionInput(action: 'merge' | 'close' | 'reopen', expectedHeadSha: string | undefined): PullRequestActionInputMessage {
    const reference = this.reference();
    return { projectId: reference.projectId, host: reference.host, repository: reference.repository, number: reference.number,
      action: action, expectedHeadSha: expectedHeadSha, mergeMethod: action === 'merge' ? this.mergeMethod : undefined };
  }
  private approvalInput(expectedHeadSha: string | undefined): PullRequestApproveInputMessage {
    const reference = this.reference();
    return { projectId: reference.projectId, host: reference.host, repository: reference.repository, number: reference.number, expectedHeadSha: expectedHeadSha };
  }
  private commentInput(body: string): PullRequestCommentInputMessage {
    const reference = this.reference();
    return { projectId: reference.projectId, host: reference.host, repository: reference.repository, number: reference.number, body: body };
  }
  private async runAction(action: 'merge' | 'close' | 'reopen'): Promise<void> {
    if (!this.bridge || this.busy || !this.allowed(action) || (action === 'merge' && !this.methods().includes(this.mergeMethod))) return;
    const previous = this.detail;
    this.busy = true;
    this.feedback = '';
    try {
      const input: PullRequestActionInputMessage = this.actionInput(action, previous.headSha);
      await this.bridge.developer<DeveloperAckMessage>({ kind: 'pull-request-action', environmentId: this.environmentId, input: input });
      await this.reload();
    } catch (error) {
      this.detail = previous;
      try { await this.reload(); } catch (refreshError) { /* Keep the last server state when disconnected. */ }
      this.feedback = this.i18n.text('Could not complete the pull-request action.');
    } finally { this.busy = false; }
  }
  private async approve(): Promise<void> {
    if (!this.bridge || this.busy || this.detail.state !== 'open' || !this.detail.capabilities?.review.verdicts.includes('approve') ||
      !this.detail.viewerPermissions?.verdicts.includes('approve')) return;
    this.busy = true;
    this.feedback = '';
    try {
      await this.bridge.developer<DeveloperAckMessage>({ kind: 'pull-request-approve', environmentId: this.environmentId,
        input: this.approvalInput(this.detail.headSha) });
      await this.reload();
    } catch (error) { this.feedback = this.i18n.text('Could not submit the approval.'); }
    finally { this.busy = false; }
  }
  private canComment(): boolean {
    return !this.busy && this.detail.viewerPermissions?.comment === true && this.detail.capabilities?.comment === true;
  }
  private async comment(): Promise<void> {
    const body = this.commentText.trim();
    if (!this.bridge || body === '' || !this.canComment()) return;
    this.busy = true;
    this.feedback = '';
    try {
      await this.bridge.developer<DeveloperAckMessage>({ kind: 'pull-request-comment', environmentId: this.environmentId,
        input: this.commentInput(body) });
      this.commentText = '';
      await this.reload();
    } catch (error) { this.feedback = this.i18n.text('Could not send the comment.'); }
    finally { this.busy = false; }
  }
  private async loadDiff(): Promise<void> {
    if (!this.bridge || this.busy) return;
    this.busy = true;
    this.feedback = '';
    const reference = this.reference();
    const input: PullRequestDiffPageInputMessage = { projectId: reference.projectId, host: reference.host,
      repository: reference.repository, number: reference.number, cursor: undefined };
    try { this.diff = await this.bridge.developer<PullRequestDiffResultMessage>({ kind: 'pull-request-diff', environmentId: this.environmentId, input: input }); }
    catch (error) { this.feedback = this.i18n.text('Could not load the pull-request diff.'); }
    finally { this.busy = false; }
  }
  private async nextDiff(): Promise<PullRequestDiffResultMessage> {
    if (!this.bridge) throw new Error('Disconnected');
    const reference = this.reference();
    const input: PullRequestDiffPageInputMessage = { projectId: reference.projectId, host: reference.host,
      repository: reference.repository, number: reference.number, cursor: this.diff?.nextCursor ?? undefined };
    const next = await this.bridge.developer<PullRequestDiffResultMessage>({ kind: 'pull-request-diff', environmentId: this.environmentId, input: input });
    if (this.diff !== undefined) this.diff.nextCursor = next.nextCursor;
    return next;
  }
  build() {
    Column({ space: 10 }) {
      Text(`#${this.detail.number} · ${this.detail.title}`).fontSize(20).fontWeight(FontWeight.Bold).maxLines(3)
      Text(`${this.i18n.text(this.detail.state)} · ${this.detail.headBranch} → ${this.detail.baseBranch}`).fontSize(14)
      Scroll() { Row({ space: 8 }) {
        if (this.linkUrl() !== '') {
          Button(this.i18n.text('Open in browser')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .onClick((): void => { void this.linkAction('open'); })
          Button(this.i18n.text('Copy link')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .onClick((): void => { void this.linkAction('copy'); })
          Button(this.i18n.text('Share')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .onClick((): void => { void this.linkAction('share'); })
        }
        Button(this.i18n.text('Refresh')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
          .enabled(!this.busy).onClick((): void => { void this.refresh(); })
        Button(this.i18n.text('Approve')).constraintSize({ minHeight: 44 }).enabled(!this.busy && this.detail.state === 'open' &&
          this.detail.capabilities?.review.verdicts.includes('approve') === true && this.detail.viewerPermissions?.verdicts.includes('approve') === true)
          .onClick((): void => { void this.approve(); })
        ForEach(this.methods(), (method: string) => Button(method).constraintSize({ minHeight: 44 }).enabled(!this.busy && this.allowed('merge'))
          .buttonStyle(method === this.mergeMethod ? ButtonStyleMode.NORMAL : ButtonStyleMode.TEXTUAL)
          .onClick((): void => { this.mergeMethod = method; }), (method: string): string => method)
        Button(this.i18n.text('Merge')).constraintSize({ minHeight: 44 }).enabled(!this.busy && this.allowed('merge') && this.mergeMethod !== '')
          .onClick((): void => { void this.runAction('merge'); })
        Button(this.detail.state === 'closed' ? this.i18n.text('Reopen') : this.i18n.text('Close')).constraintSize({ minHeight: 44 })
          .enabled(!this.busy && this.allowed(this.detail.state === 'closed' ? 'reopen' : 'close'))
          .onClick((): void => { void this.runAction(this.detail.state === 'closed' ? 'reopen' : 'close'); })
        Button(this.i18n.text('Load diff')).constraintSize({ minHeight: 44 }).enabled(!this.busy && this.detail.capabilities?.diff === true)
          .onClick((): void => { void this.loadDiff(); })
      } }.scrollable(ScrollDirection.Horizontal).width('100%')
      if (this.diff !== undefined) {
        Column() { ReviewDiffPage({ bridge: this.bridge, environmentId: this.environmentId, result: this.diff,
          loadNext: (): Promise<PullRequestDiffResultMessage> => this.nextDiff() }) }.layoutWeight(1).width('100%')
        Button(this.i18n.text('Back to discussion')).constraintSize({ minHeight: 44 }).onClick((): void => { this.diff = undefined; })
      } else Scroll() { Column({ space: 10 }) {
        Text(this.detail.body).fontSize(15).width('100%')
        Text(this.i18n.text('Checks')).fontSize(16).fontWeight(FontWeight.Medium)
        ForEach(this.detail.checks, (check: PullRequestCheckMessage) => Text(`${check.name}: ${this.i18n.text(check.status)}`).fontSize(14),
          (check: PullRequestCheckMessage): string => `${check.name}:${check.status}`)
        Text(this.i18n.text('Comments')).fontSize(16).fontWeight(FontWeight.Medium)
        ForEach(this.comments, (comment: PullRequestCommentMessage) => Text(`${comment.author?.login ?? this.i18n.text('Unknown')}: ${comment.body}`).fontSize(14),
          (comment: PullRequestCommentMessage): string => `${comment.id}:${comment.body}`)
      }.width('100%').alignItems(HorizontalAlign.Start) }.layoutWeight(1).width('100%')
      TextArea({ placeholder: this.i18n.text('Write a review comment'), text: this.commentText }).width('100%').height(80)
        .enabled(this.canComment())
        .onChange((text: string): void => { this.commentText = text; })
      Button(this.i18n.text('Comment', [], '0bfeccb3889fefd7')).constraintSize({ minHeight: 44 })
        .enabled(this.canComment() && this.commentText.trim() !== '')
        .onClick((): void => { void this.comment(); })
      if (this.feedback !== '') Text(this.feedback).fontSize(14)
    }.width('100%').height('100%').padding(16)
  }
}
