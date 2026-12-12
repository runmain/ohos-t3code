import { common } from '@kit.AbilityKit';
import { fileIo, fileUri, picker } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { NativeAttachment } from '../../bridge/ChatMessages';

const MAX_BYTES = 24 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function imageMime(bytes: Uint8Array): string {
  if (bytes.length < 12) return '';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'image/heic';
    if (['heif', 'mif1', 'msf1'].includes(brand)) return 'image/heif';
  }
  return '';
}

export async function pickAttachment(context: common.UIAbilityContext, photo: boolean, remaining: number): Promise<NativeAttachment | undefined> {
  try {
    return await readSelectedAttachment(context, photo, remaining);
  } catch (error) {
    throw new Error('Could not open the attachment picker or read the selected file.');
  }
}

async function readSelectedAttachment(context: common.UIAbilityContext, photo: boolean, remaining: number): Promise<NativeAttachment | undefined> {
  let selected: string[];
  try {
  if (photo) {
    const options = new photoAccessHelper.PhotoSelectOptions();
    options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE;
    options.maxSelectNumber = 1;
    selected = (await new photoAccessHelper.PhotoViewPicker().select(options)).photoUris;
  } else {
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = 1;
    selected = await new picker.DocumentViewPicker(context).select(options);
  }
  if (selected.length === 0) return undefined;
  const file = await fileIo.open(selected[0], fileIo.OpenMode.READ_ONLY);
  try {
    const stat = await fileIo.stat(file.fd);
    const max = Math.min(photo ? MAX_IMAGE_BYTES : MAX_BYTES, remaining);
    if (!stat.isFile() || stat.size <= 0 || stat.size > max) throw new Error('The selected file exceeds the attachment limit or is empty.');
    const bytes = new ArrayBuffer(stat.size);
    const output = new Uint8Array(bytes);
    let offset = 0;
    while (offset < stat.size) {
      const size = Math.min(64 * 1024, stat.size - offset);
      const chunkBuffer = new ArrayBuffer(size);
      const chunk = await fileIo.read(file.fd, chunkBuffer, { length: size });
      if (chunk <= 0) throw new Error('The selected file could not be read completely.');
      output.set(new Uint8Array(chunkBuffer, 0, chunk), offset);
      offset += chunk;
    }
    if (offset !== stat.size) throw new Error('The selected file could not be read completely.');
    const mime = imageMime(new Uint8Array(bytes));
    if ((photo && mime === '') || (mime !== '' && stat.size > MAX_IMAGE_BYTES)) throw new Error('Choose a JPEG, PNG, GIF, WebP, HEIC or HEIF up to 10 MiB.');
    const name = new fileUri.FileUri(selected[0]).name || (photo ? 'Photo' : 'Attachment');
    return { name: name.slice(0, 255), mimeType: mime || 'application/octet-stream', type: mime ? 'image' : 'file', bytes: bytes };
    } finally { await fileIo.close(file); }
  } catch (error) {
    throw new Error('Could not access the selected attachment.');
  }
}
