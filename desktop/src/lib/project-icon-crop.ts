import { readImage } from "@tauri-apps/plugin-clipboard-manager";
import { projectIconDataUrl, type ProjectIconImage } from "./project-icon";

export interface ProjectIconCropSource {
  drawable: CanvasImageSource;
  width: number;
  height: number;
  dispose?: () => void;
}

export const MAX_CROP_ZOOM = 8;
const MAX_CLIPBOARD_PIXELS = 16 * 1024 * 1024;
const MAX_OUTPUT_SIDE = 256;

export function clampCropPosition(position: number): number {
  return Math.min(100, Math.max(0, position));
}

export function projectIconCropRect(width: number, height: number, zoom: number, x: number, y: number) {
  const side = Math.max(1, Math.min(width, height) / Math.min(MAX_CROP_ZOOM, Math.max(1, zoom)));
  return {
    side,
    left: (width - side) * clampCropPosition(x) / 100,
    top: (height - side) * clampCropPosition(y) / 100,
  };
}

export async function decodeProjectIcon(source: ProjectIconImage | string): Promise<ProjectIconCropSource> {
  const image = new Image();
  image.src = typeof source === "string" ? source : projectIconDataUrl(source);
  try {
    await image.decode();
  } catch {
    throw new Error("Could not open this image for cropping.");
  }
  if (!image.naturalWidth || !image.naturalHeight) throw new Error("The image has no usable size.");
  return { drawable: image, width: image.naturalWidth, height: image.naturalHeight };
}

function bitmapSource(bitmap: ImageBitmap): ProjectIconCropSource {
  return { drawable: bitmap, width: bitmap.width, height: bitmap.height, dispose: () => bitmap.close() };
}

export async function decodePastedProjectIcon(file: File): Promise<ProjectIconCropSource> {
  return bitmapSource(await createImageBitmap(file));
}

export async function readClipboardProjectIcon(onCloseError: (error: unknown) => void): Promise<ProjectIconCropSource> {
  const image = await readImage().catch(() => {
    throw new Error("Could not read an image from the clipboard. Copy an image and try again.");
  });
  try {
    const { width, height } = await image.size();
    if (width < 1 || height < 1 || width * height > MAX_CLIPBOARD_PIXELS) {
      throw new Error("The clipboard image must be between 1 pixel and 16 megapixels.");
    }
    const rgba = await image.rgba();
    const pixels = rgba.buffer instanceof ArrayBuffer
      ? new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength)
      : new Uint8ClampedArray(rgba);
    return bitmapSource(await createImageBitmap(new ImageData(pixels, width, height)));
  } finally {
    await image.close().catch(onCloseError);
  }
}

export function drawProjectIconCrop(
  canvas: HTMLCanvasElement,
  source: ProjectIconCropSource,
  { side, left, top }: ReturnType<typeof projectIconCropRect>,
): void {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Image cropping is not available.");
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source.drawable, left, top, side, side, 0, 0, canvas.width, canvas.height);
}

export function exportProjectIconCrop(
  source: ProjectIconCropSource,
  rect: ReturnType<typeof projectIconCropRect>,
): ProjectIconImage {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.min(MAX_OUTPUT_SIDE, Math.floor(rect.side));
  drawProjectIconCrop(canvas, source, rect);
  const prefix = "data:image/png;base64,";
  const encoded = canvas.toDataURL("image/png");
  if (!encoded.startsWith(prefix)) throw new Error("Could not encode the cropped image.");
  return { mimeType: "image/png", dataBase64: encoded.slice(prefix.length) };
}
