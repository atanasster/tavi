import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";

import { fitImage, jpegOrientation } from "../../src/features/artifacts/fit-image.js";
import { imageDimensionsOf } from "../../src/features/tools/assistant.js";

/** A JPEG `width`×`height`, its left half red and its right half blue. */
function photo(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const left = x < width / 2;
      data[at] = left ? 230 : 20;
      data[at + 1] = 20;
      data[at + 2] = left ? 20 : 230;
      data[at + 3] = 255;
    }
  const encoded = jpeg.encode({ width, height, data }, 90).data;
  return new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
}

/** `bytes` with an EXIF APP1 segment naming `orientation` right after its start-of-image marker. */
function withOrientation(bytes: Uint8Array, orientation: number): Uint8Array {
  // "Exif\0\0", a big-endian TIFF header, one IFD entry: tag 0x0112, SHORT, count 1, the value.
  const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01];
  const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff, 0x00, orientation, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
  const length = payload.length + 2;
  const segment = [0xff, 0xe1, length >> 8, length & 0xff, ...payload];
  return new Uint8Array([...bytes.subarray(0, 2), ...segment, ...bytes.subarray(2)]);
}

const sizeOf = (bytes: Uint8Array) => imageDimensionsOf(bytes)!;

describe("fitImage", () => {
  it("shrinks a photo larger than the budget to it, as a JPEG that still shows the picture (SER8 UI-35)", () => {
    const big = photo(2400, 1600);
    const fitted = fitImage({ mediaType: "image/jpeg", data: big }, 1024, sizeOf(big));
    expect(fitted?.mediaType).toBe("image/jpeg");
    expect(sizeOf(fitted!.data)).toEqual({ width: 1024, height: 683 });
    expect(fitted!.data.length).toBeLessThan(big.length);
    const decoded = jpeg.decode(fitted!.data, { useTArray: true });
    // The left half is still red, the right half blue.
    const pixel = (x: number) => [...decoded.data.subarray((300 * decoded.width + x) * 4, (300 * decoded.width + x) * 4 + 3)];
    expect(pixel(100)[0]).toBeGreaterThan(180);
    expect(pixel(900)[2]).toBeGreaterThan(180);
  });

  it("sends a picture that already fits as it is", () => {
    const small = photo(800, 600);
    const image = { mediaType: "image/jpeg", data: small };
    expect(fitImage(image, 1024, sizeOf(small))).toBe(image);
  });

  it("turns a phone photo stored on its side upright, as the browser does", () => {
    const sideways = withOrientation(photo(1200, 800), 6);
    expect(jpegOrientation(sideways)).toBe(6);
    const fitted = fitImage({ mediaType: "image/jpeg", data: sideways }, 1024, sizeOf(sideways));
    expect(sizeOf(fitted!.data)).toEqual({ width: 683, height: 1024 });
    // Turned a quarter clockwise: the stored left half (red) is the top, its right half (blue) the bottom.
    const decoded = jpeg.decode(fitted!.data, { useTArray: true });
    const at = (x: number, y: number) => [...decoded.data.subarray((y * decoded.width + x) * 4, (y * decoded.width + x) * 4 + 3)];
    expect(at(340, 100)[0]).toBeGreaterThan(180);
    expect(at(340, 900)[2]).toBeGreaterThan(180);
  });

  it("mirrors a photo whose EXIF says it is stored mirrored", () => {
    const mirrored = withOrientation(photo(1600, 800), 2);
    const fitted = fitImage({ mediaType: "image/jpeg", data: mirrored }, 1024, sizeOf(mirrored));
    const decoded = jpeg.decode(fitted!.data, { useTArray: true });
    const at = (x: number) => [...decoded.data.subarray((200 * decoded.width + x) * 4, (200 * decoded.width + x) * 4 + 3)];
    // The stored left half (red) is now on the right.
    expect(at(100)[2]).toBeGreaterThan(180);
    expect(at(900)[0]).toBeGreaterThan(180);
  });

  it("lays a transparent PNG on white", () => {
    const png = new PNG({ width: 2000, height: 1000 });
    png.data.fill(0);
    const data = new Uint8Array(PNG.sync.write(png));
    const fitted = fitImage({ mediaType: "image/png", data }, 1024, sizeOf(data));
    expect(fitted?.mediaType).toBe("image/jpeg");
    const decoded = jpeg.decode(fitted!.data, { useTArray: true });
    expect([...decoded.data.subarray(0, 3)].every((channel) => channel > 240)).toBe(true);
  });

  it("does not send a larger picture it cannot decode, and sends a fitting one as it is", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(fitImage({ mediaType: "image/webp", data: bytes }, 1024, { width: 4000, height: 3000 })).toBeUndefined();
    const fitting = { mediaType: "image/webp", data: bytes };
    expect(fitImage(fitting, 1024, { width: 800, height: 600 })).toBe(fitting);
  });

  it("reads no orientation from bytes that are not a JPEG, or one without EXIF", () => {
    expect(jpegOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
    expect(jpegOrientation(photo(10, 10))).toBe(1);
  });
});
