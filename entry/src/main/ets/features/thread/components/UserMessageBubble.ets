import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { MessageAttachmentView } from './MessageAttachmentView';
import { RuntimeBridge } from '../../../bridge/RuntimeBridge';
import { MessageAttachment, TimelineRow } from '../../../bridge/ChatMessages';

@ComponentV2
export struct UserMessageBubble {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param openGallery: (key: string) => void = () => {};
  @Param row: TimelineRow | undefined = undefined;

  private author(): string {
    return this.row?.attribution === 'guest' ? this.row.guestName || this.i18n.text('Unknown') : this.i18n.text('You');
  }

  private imageRows(): MessageAttachment[][] {
    const images = (this.row?.attachments ?? []).filter((asset: MessageAttachment): boolean => asset.type === 'image');
    const rows: MessageAttachment[][] = [];
    for (let i = 0; i < images.length; i += 2) rows.push(images.slice(i, i + 2));
    return rows;
  }

  private imageCount(): number {
    return (this.row?.attachments ?? []).filter((asset: MessageAttachment): boolean => asset.type === 'image').length;
  }

  private files(): MessageAttachment[] {
    return (this.row?.attachments ?? []).filter((asset: MessageAttachment): boolean => asset.type !== 'image');
  }

  private galleryKey(attachment: MessageAttachment): string {
    return `attachment:${this.environmentId}:${this.row?.key ?? ''}:${attachment.id}`;
  }

  build() {
    Row() {
      Column({ space: 4 }) {
        Text(this.author()).fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('sys.color.font_secondary'))
        ForEach(this.imageRows(), (images: MessageAttachment[]) => {
          if (this.imageCount() === 1) {
            MessageAttachmentView({ attachment: images[0], bridge: this.bridge,
              environmentId: this.environmentId, galleryKey: this.galleryKey(images[0]), openGallery: this.openGallery })
          } else {
            Row({ space: 8 }) {
              ForEach(images, (asset: MessageAttachment) => {
                Column() {
                  MessageAttachmentView({ attachment: asset, tile: true, bridge: this.bridge,
                    environmentId: this.environmentId, galleryKey: this.galleryKey(asset), openGallery: this.openGallery })
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              }, (asset: MessageAttachment): string => asset.id)
              if (images.length === 1) Blank().layoutWeight(1)
            }.width('100%').alignItems(VerticalAlign.Top)
          }
        }, (images: MessageAttachment[]): string => JSON.stringify(images))
        if (this.row?.text) Text(this.row.text).fontSize(15).lineHeight(23).copyOption(CopyOptions.LocalDevice)
        ForEach(this.files(), (attachment: MessageAttachment) => {
          MessageAttachmentView({ attachment: attachment, bridge: this.bridge, environmentId: this.environmentId })
        }, (attachment: MessageAttachment): string => attachment.id)
      }.width(this.imageCount() > 1 ? '92%' : undefined)
        .constraintSize({ maxWidth: '92%' }).alignItems(HorizontalAlign.Start).padding(10).borderRadius(14)
        .backgroundColor($r('sys.color.comp_background_secondary'))
    }.justifyContent(FlexAlign.End).width('100%')
  }
}
