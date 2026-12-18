// The SDK normalizes tool-result images after `tool_result` hooks run and
// appends its resize/conversion hints as a separate text part right after the
// image. Live capture sees the content before that rewrite, persisted history
// after it. Continuity identity must be byte-identical across both, so hint
// parts that directly follow an image are excluded on every path.
const IMAGE_HINT_LINE = /^\[Image(?: converted from \S+ to \S+\.|: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.)\]$/;

function isImageHint(text: unknown): boolean {
	return typeof text === "string" && text.length > 0 && text.split("\n").every((line) => IMAGE_HINT_LINE.test(line));
}

/** Text of a tool result as DCP records it, identical for live and replayed content. */
export function toolResultOutputText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let afterImage = false;
	let text = "";
	for (const part of content) {
		if (part?.type === "image") {
			afterImage = true;
			continue;
		}
		if (part?.type !== "text") continue;
		if (afterImage && isImageHint(part.text)) continue;
		afterImage = false;
		text += part.text;
	}
	return text;
}
