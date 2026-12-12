import { LocalizationManager } from '../../wiring/LocalizationManager';
import { DeveloperAckMessage, IssueCommentInputMessage, IssueCommentMessage, IssueDetailInputMessage, IssueDetailMessage, IssueRefMessage, IssueStateInputMessage, IssueStateMessage } from '../../bridge/BridgeMessages';
import { RuntimeBridge } from '../../bridge/RuntimeBridge';

@ComponentV2
export struct IssueDetailPage {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param issue: IssueDetailMessage = {
    displayKey: '', title: '', body: '', state: { category: 'open', name: 'open' }, comments: [], labels: [], assignees: [],
    projectId: '', projectTitle: '', tracker: 'github', host: '', scope: '', key: '', url: '', author: null, createdAt: '', updatedAt: '',
    closedAt: null, commentCount: 0, writable: false, capabilities: { create: false, edit: false, comment: false, labels: false,
      assignees: false, reactions: false, templates: false, linkedPullRequests: false, events: false, search: false },
    viewerPermissions: { setState: false, comment: false, edit: false, labels: false, assignees: false }, states: [], viewer: null,
    commentsCursor: null, events: [], linkedPullRequests: [],
  };
  @Param environmentId: string = '';
  @Local detail: IssueDetailMessage = this.issue;
  @Local body: string = '';
  @Local feedback: string = '';
  @Local busy: boolean = false;

  aboutToAppear(): void { this.body = ''; this.detail = this.issue; }
  private reference(): IssueRefMessage {
    return { projectId: this.detail.projectId, tracker: this.detail.tracker, host: this.detail.host, scope: this.detail.scope, key: this.detail.key };
  }
  private async reload(): Promise<void> {
    if (this.bridge === undefined) return;
    const reference = this.reference();
    const input: IssueDetailInputMessage = { projectId: reference.projectId, tracker: reference.tracker, host: reference.host,
      scope: reference.scope, key: reference.key, refresh: true };
    this.detail = await this.bridge.developer<IssueDetailMessage>({ kind: 'issue-detail', environmentId: this.environmentId, input: input });
  }
  private async setState(state: string): Promise<void> {
    if (!this.bridge || this.busy || !this.detail.writable || !this.detail.viewerPermissions.setState ||
      !this.detail.states.some((value: IssueStateMessage): boolean => value.name === state)) return;
    const previous = this.detail;
    this.busy = true;
    this.feedback = '';
    try {
      const reference = this.reference();
      const input: IssueStateInputMessage = { projectId: reference.projectId, tracker: reference.tracker, host: reference.host,
        scope: reference.scope, key: reference.key, state: state };
      await this.bridge.developer<DeveloperAckMessage>({ kind: 'issue-state', environmentId: this.environmentId, input: input });
      await this.reload();
    } catch (error) {
      this.detail = previous;
      try { await this.reload(); } catch (refreshError) { /* Preserve the last server state while disconnected. */ }
      this.feedback = this.i18n.text('Could not update the issue. The previous state was restored.');
    }
    finally { this.busy = false; }
  }
  private async comment(): Promise<void> {
    const value = this.body.trim();
    if (!this.bridge || value === '' || this.busy || !this.detail.writable || !this.detail.capabilities.comment || !this.detail.viewerPermissions.comment) return;
    this.busy = true;
    this.feedback = '';
    try {
      const reference = this.reference();
      const input: IssueCommentInputMessage = { projectId: reference.projectId, tracker: reference.tracker, host: reference.host,
        scope: reference.scope, key: reference.key, body: value };
      await this.bridge.developer<DeveloperAckMessage>({ kind: 'issue-comment', environmentId: this.environmentId, input: input });
      this.body = '';
      await this.reload();
    } catch (error) { this.feedback = this.i18n.text('Could not send the comment.'); }
    finally { this.busy = false; }
  }
  build() {
    Column({ space: 12 }) {
      Text(`${this.detail.displayKey} · ${this.detail.title}`).fontSize(20).fontWeight(FontWeight.Bold).width('100%')
      Text(this.i18n.text('State: %1$s', [this.detail.state.name])).fontSize(14)
      Scroll() { Column({ space: 12 }) {
        Text(this.detail.body).fontSize(15).width('100%')
        ForEach(this.detail.comments, (comment: IssueCommentMessage) => Text(`${comment.author?.login ?? this.i18n.text('Unknown')}: ${comment.body}`).fontSize(14),
          (comment: IssueCommentMessage): string => `${comment.id}:${comment.body}`)
      }.width('100%').alignItems(HorizontalAlign.Start) }.layoutWeight(1).width('100%')
      Scroll() { Row({ space: 8 }) {
        ForEach(this.detail.states, (state: IssueStateMessage) =>
          Button(state.name).constraintSize({ minHeight: 44 }).enabled(!this.busy && this.detail.writable && this.detail.viewerPermissions.setState && state.name !== this.detail.state.name)
            .onClick((): void => { void this.setState(state.name); }), (state: IssueStateMessage): string => `${state.category}:${state.name}`)
      } }.scrollable(ScrollDirection.Horizontal).width('100%')
      TextArea({ placeholder: this.i18n.text('Write a comment'), text: this.body }).width('100%').height(100)
        .enabled(!this.busy && this.detail.writable && this.detail.capabilities.comment && this.detail.viewerPermissions.comment).onChange((text: string): void => { this.body = text; })
      Button(this.i18n.text('Comment', [], '0bfeccb3889fefd7')).constraintSize({ minHeight: 44 })
        .enabled(!this.busy && this.detail.writable && this.detail.capabilities.comment && this.detail.viewerPermissions.comment && this.body.trim() !== '').onClick((): void => { void this.comment(); })
      if (this.feedback !== '') Text(this.feedback).fontSize(14)
    }.width('100%').height('100%').padding(16)
  }
}
