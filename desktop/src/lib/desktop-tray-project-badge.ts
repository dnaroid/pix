/** Menu-bar project badge: logo (or color + initials) with the amber attention dot. */
export const TRAY_PROJECT_BADGE_SIZE = 44;
const ATTENTION_COLOR = "#ffc15a";

export type TrayProjectBadgeInput = {
  /** Data URL of the canonical project logo, when configured. */
  readonly iconUrl?: string;
  /** CSS color of the project identity background. */
  readonly color: string;
  readonly abbreviation: string;
};

async function loadImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

function roundedSquare(context: CanvasRenderingContext2D, size: number, radius: number): void {
  context.beginPath();
  context.roundRect(0, 0, size, size, radius);
  context.closePath();
}

/** Returns base64 PNG data (without a data-URL prefix), or undefined without canvas support. */
export async function renderTrayProjectBadge(input: TrayProjectBadgeInput): Promise<string | undefined> {
  if (typeof document === "undefined") return undefined;
  const size = TRAY_PROJECT_BADGE_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  const inset = 2;
  const body = size - inset * 2;
  context.save();
  context.translate(inset, inset);
  roundedSquare(context, body, body * 0.24);
  context.clip();
  let drawn = false;
  if (input.iconUrl) {
    try {
      const image = await loadImage(input.iconUrl);
      // Cover-crop like the project switcher's `object-cover` logo.
      const scale = Math.max(body / image.naturalWidth, body / image.naturalHeight);
      const width = image.naturalWidth * scale;
      const height = image.naturalHeight * scale;
      context.drawImage(image, (body - width) / 2, (body - height) / 2, width, height);
      drawn = true;
    } catch {
      // An undecodable logo falls back to the initials badge.
    }
  }
  if (!drawn) {
    context.fillStyle = input.color;
    context.fillRect(0, 0, body, body);
    context.fillStyle = "#ffffff";
    context.font = `700 ${Math.round(body * 0.42)}px -apple-system, system-ui, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(input.abbreviation, body / 2, body / 2 + 1);
  }
  context.restore();
  // Transparent ring separates the dot from the badge, as on the main icon.
  const dot = size * 0.2;
  const center = size - dot - 1;
  context.globalCompositeOperation = "destination-out";
  context.beginPath();
  context.arc(center, center, dot + 3, 0, Math.PI * 2);
  context.fill();
  context.globalCompositeOperation = "source-over";
  context.fillStyle = ATTENTION_COLOR;
  context.beginPath();
  context.arc(center, center, dot, 0, Math.PI * 2);
  context.fill();
  return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/u, "");
}
