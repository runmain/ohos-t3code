import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { MessageAttachmentView } from './MessageAttachmentView';
import { RuntimeBridge } from '../../../bridge/RuntimeBridge';
import { MessageAttachment, TimelineRow } from '../../../bridge/ChatMessages';
import { MarkdownView } from './MarkdownView';

@ComponentV2
export struct AssistantMessageBubble {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param threadId: string = '';
  @Param workspaceRoot: string = '';
  @Param row: TimelineRow | undefined = undefined;
  @Param openGallery: (key: string) => void = () => {};

  @Computed
  get multipleImages(): boolean {
    return (this.row?.attachments ?? []).filter((asset: MessageAttachment): boolean => asset.type === 'image').length > 1;
  }

  private galleryKey(attachment: MessageAttachment): string {
    return `attachment:${this.environmentId}:${this.row?.key ?? ''}:${attachment.id}`;
  }

  build() {
    Column({ space: 8 }) {
      if (this.row?.streaming) Text(this.i18n.text('Assistant · Writing…')).fontSize(13)
        .fontWeight(FontWeight.Medium).fontColor($r('sys.color.font_secondary'))
      MarkdownView({ blocks: this.row?.blocks ?? [], bridge: this.bridge, environmentId: this.environmentId, threadId: this.threadId,
        workspaceRoot: this.workspaceRoot, openGallery: this.openGallery })
      ForEach(this.row?.attachments ?? [], (attachment: MessageAttachment) => {
        MessageAttachmentView({ attachment: attachment, tile: attachment.type === 'image' && this.multipleImages, bridge: this.bridge,
          environmentId: this.environmentId, galleryKey: this.galleryKey(attachment), openGallery: this.openGallery })
      }, (attachment: MessageAttachment): string => attachment.id)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
