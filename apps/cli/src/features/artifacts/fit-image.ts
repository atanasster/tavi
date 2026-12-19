import { createRequire } from "node:module";

/**
 * The decoders, loaded the first time a picture is fitted: an owner that never sends one to a local model (a device's,
 * whose serve path is held to a package list) does not load them at start.
 */
const requireHere = createRequire(import.meta.url);
let codecs: { readonly jpeg: typeof import("jpeg-js"); readonly PNG: typeof import("pngjs").PNG } | undefined;
function loadedCodecs(): NonNullable<typeof codecs> {
  codecs ??= { jpeg: requireHere("jpeg-js") as typeof import("jpeg-js"), PNG: (requireHere("pngjs") as typeof import("pngjs")).PNG };
  return codecs;
}

/** A picture as a model is sent it. */
export interface ModelImage {
  readonly mediaType: string;
  readonly data: Uint8Array;
}

/** The JPEG quality a shrunk picture is written at: what the web composer uses for a shrunk photo. */
const FITTED_JPEG_QUALITY = 85;
/** The most memory a decode may take: a 50 MP photo, decoded to RGBA, with room to spare. */
const DECODE_MAX_MEGABYTES = 400;

/** Pixels, four bytes (RGBA) each. */
interface Raster {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/**
 * The EXIF orientation of a JPEG (1–8), read from its APP1 segment; 1 (upright) when it names none. Only the tag is
 * read: the browser applies it when the web composer shrinks a photo, and a phone's photo is stored on its side.
 */
export function jpegOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return 1;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    const marker = view.getUint16(offset);
    const length = view.getUint16(offset + 2);
    // Start of scan: no metadata past it.
    if (marker === 0xffda || length < 2) return 1;
    if (marker === 0xffe1 && offset + 10 <= bytes.length && view.getUint32(offset + 4) === 0x45786966) {
      const tiff = offset + 10;
      if (tiff + 8 > bytes.length) return 1;
      const little = view.getUint16(tiff) === 0x4949;
      const first = tiff + view.getUint32(tiff + 4, little);
      if (first + 2 > bytes.length) return 1;
      const entries = view.getUint16(first, little);
      for (let index = 0; index < entries; index++) {
        const entry = first + 2 + index * 12;
        if (entry + 12 > bytes.length) return 1;
        if (view.getUint16(entry, little) === 0x0112) {
          const value = view.getUint16(entry + 8, little);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    offset += 2 + length;
  }
  return 1;
}

/** `source` decoded to RGBA, or `undefined` for a type this cannot decode (GIF, WebP) or bytes that do not decode. */
function decode(image: ModelImage): Raster | undefined {
  const { jpeg, PNG } = loadedCodecs();
  try {
    if (image.mediaType === "image/jpeg") {
      const decoded = jpeg.decode(image.data, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: DECODE_MAX_MEGABYTES });
      return { width: decoded.width, height: decoded.height, data: decoded.data };
    }
    if (image.mediaType === "image/png") {
      const decoded = PNG.sync.read(Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength));
      return { width: decoded.width, height: decoded.height, data: decoded.data };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * `source` made at most `longEdge` on its longer side, by averaging each output pixel's box of source pixels, and
 * turned upright by its EXIF `orientation` (5–8 swap the sides). A transparent pixel is laid on white, as the web
 * composer does, since the result is a JPEG.
 */
function shrunk(source: Raster, longEdge: number, orientation: number): Raster {
  const turned = orientation >= 5;
  const uprightWidth = turned ? source.height : source.width;
  const uprightHeight = turned ? source.width : source.height;
  const scale = Math.min(1, longEdge / Math.max(uprightWidth, uprightHeight));
  const width = Math.max(1, Math.round(uprightWidth * scale));
  const height = Math.max(1, Math.round(uprightHeight * scale));
  const data = new Uint8Array(width * height * 4);
  // The byte offset of upright pixel (x, y) in the stored picture: computed per pixel, with nothing allocated.
  const stored = (x: number, y: number): number => {
    const right = uprightWidth - 1 - x;
    const bottom = uprightHeight - 1 - y;
    const at = (sourceX: number, sourceY: number) => (sourceY * source.width + sourceX) * 4;
    switch (orientation) {
      case 2:
        return at(right, y);
      case 3:
        return at(right, bottom);
      case 4:
        return at(x, bottom);
      case 5:
        return at(y, x);
      case 6:
        return at(y, right);
      case 7:
        return at(bottom, right);
      case 8:
        return at(bottom, x);
      default:
        return at(x, y);
    }
  };
  for (let outY = 0; outY < height; outY++) {
    const fromY = Math.floor((outY * uprightHeight) / height);
    const toY = Math.max(fromY + 1, Math.floor(((outY + 1) * uprightHeight) / height));
    for (let outX = 0; outX < width; outX++) {
      const fromX = Math.floor((outX * uprightWidth) / width);
      const toX = Math.max(fromX + 1, Math.floor(((outX + 1) * uprightWidth) / width));
      let red = 0;
      let green = 0;
      let blue = 0;
      let count = 0;
      for (let y = fromY; y < toY; y++)
        for (let x = fromX; x < toX; x++) {
          const at = stored(x, y);
          const alpha = (source.data[at + 3] ?? 255) / 255;
          red += (source.data[at] ?? 0) * alpha + 255 * (1 - alpha);
          green += (source.data[at + 1] ?? 0) * alpha + 255 * (1 - alpha);
          blue += (source.data[at + 2] ?? 0) * alpha + 255 * (1 - alpha);
          count++;
        }
      const out = (outY * width + outX) * 4;
      data[out] = Math.round(red / count);
      data[out + 1] = Math.round(green / count);
      data[out + 2] = Math.round(blue / count);
      data[out + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * `image` within `longEdge` on its longer side, as a JPEG, for a model whose context a full photo would overflow
 * (SER8 UI-35: a 4272×2848 photo was a 42 302-token request to a 16K local vision model). Returned as it is when it
 * already fits and needs no turning upright; `undefined` when it is larger and cannot be decoded here (a GIF, a
 * WebP), so it is not sent at a size the model cannot take.
 */
export function fitImage(
  image: ModelImage,
  longEdge: number,
  size: { readonly width: number; readonly height: number },
): ModelImage | undefined {
  const orientation = image.mediaType === "image/jpeg" ? jpegOrientation(image.data) : 1;
  if (Math.max(size.width, size.height) <= longEdge && orientation === 1) return image;
  const raster = decode(image);
  if (raster === undefined) return Math.max(size.width, size.height) <= longEdge ? image : undefined;
  const fitted = shrunk(raster, longEdge, orientation);
  const encoded = loadedCodecs().jpeg.encode({ width: fitted.width, height: fitted.height, data: fitted.data }, FITTED_JPEG_QUALITY);
  return { mediaType: "image/jpeg", data: new Uint8Array(encoded.data.buffer, encoded.data.byteOffset, encoded.data.byteLength) };
}
