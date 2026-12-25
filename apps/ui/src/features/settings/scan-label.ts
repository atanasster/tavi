import { sizeWithin } from "../chat/attachments.js";

/** The longer side a photo is read at: a label fills a good part of it, and a phone's 12 MP would take seconds. */
const READ_EDGE = 1_600;
/** How long one photo may be searched. */
const READ_MS = 1_500;

/** What a photo's QR code says; undefined for a photo with none that can be read. The reader is fetched when first used, and the photo stays in the page. */
export async function scanLabel(photo: Blob): Promise<string | undefined> {
  const { decodeQR } = await import("qr/decode.js");
  const bitmap = await createImageBitmap(photo, { imageOrientation: "from-image" });
  try {
    const { width, height } = sizeWithin(bitmap.width, bitmap.height, READ_EDGE);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (context === null) return undefined;
    context.drawImage(bitmap, 0, 0, width, height);
    return decodeQR(context.getImageData(0, 0, width, height), { format: "RGBA", timeLimit: READ_MS });
  } catch {
    // It throws for a photo without a code.
    return undefined;
  } finally {
    bitmap.close();
  }
}
