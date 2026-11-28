import { afterEach, describe, expect, it, vi } from "vitest";
import { readImage } from "@tauri-apps/plugin-clipboard-manager";
import type { Image as ClipboardImage } from "@tauri-apps/api/image";
import { exportProjectIconCrop, projectIconCropRect, readClipboardProjectIcon } from "./project-icon-crop";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readImage: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

describe("project logo crop", () => {
  it("starts with the largest centered square for either orientation", () => {
    expect(projectIconCropRect(800, 400, 1, 50, 50)).toEqual({ side: 400, left: 200, top: 0 });
    expect(projectIconCropRect(400, 800, 1, 50, 50)).toEqual({ side: 400, left: 0, top: 200 });
  });

  it("keeps zoomed crops inside the source at every edge", () => {
    expect(projectIconCropRect(800, 400, 2, -12, 115)).toEqual({ side: 200, left: 0, top: 200 });
    expect(projectIconCropRect(800, 400, 2, 110, -8)).toEqual({ side: 200, left: 600, top: 0 });
    expect(projectIconCropRect(1, 1, 8, 50, 50)).toEqual({ side: 1, left: 0, top: 0 });
  });

  it.each([[512, 256], [32, 32]])("exports a %i px selection as a %i px PNG", (side, output) => {
    const context = { clearRect: vi.fn(), drawImage: vi.fn() };
    const canvas = { width: 0, height: 0, getContext: () => context, toDataURL: () => "data:image/png;base64,crop" };
    vi.stubGlobal("document", { createElement: () => canvas });
    const drawable = {} as ImageBitmap;

    const image = exportProjectIconCrop({ drawable, width: 800, height: 800 }, { left: 40, top: 16, side });

    expect(context.drawImage).toHaveBeenCalledWith(drawable, 40, 16, side, side, 0, 0, output, output);
    expect(image).toEqual({ mimeType: "image/png", dataBase64: "crop" });
  });

  it("does not transfer oversized clipboard pixels and still releases the native image", async () => {
    const image = { size: vi.fn().mockResolvedValue({ width: 8192, height: 8192 }), rgba: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(readImage).mockResolvedValueOnce(image as unknown as ClipboardImage);
    await expect(readClipboardProjectIcon(vi.fn())).rejects.toThrow("16 megapixels");
    expect(image.rgba).not.toHaveBeenCalled();
    expect(image.close).toHaveBeenCalledOnce();
  });

  it("releases the native image when reading its pixels fails", async () => {
    const image = { size: vi.fn().mockResolvedValue({ width: 16, height: 16 }), rgba: vi.fn().mockRejectedValue(new Error("clipboard read failed")), close: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(readImage).mockResolvedValueOnce(image as unknown as ClipboardImage);
    await expect(readClipboardProjectIcon(vi.fn())).rejects.toThrow("clipboard read failed");
    expect(image.close).toHaveBeenCalledOnce();
  });
});
