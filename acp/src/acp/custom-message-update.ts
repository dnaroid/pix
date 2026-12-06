import type { SessionUpdate } from "@agentclientprotocol/sdk";

/** System transcript rows for extension messages sent with `display: true`. */
export const CUSTOM_MESSAGE_PREFIX = "pix-system:custom:";

const MAX_TEXT = 32_000;

/**
 * Pi extensions post user-visible reports (`/health`, sub-agent completions,
 * background-shell exits) as `custom` messages with `display: true`. ACP 1.4 has
 * no matching update, so they become system rows. The id derives from the
 * message timestamp; the live and persisted timestamps are taken separately
 * and may differ by a few ms, so Desktop drops live `pix-system:custom:` rows
 * when replayed history supersedes them instead of relying on id equality.
 */
export function customMessageUpdate(message: unknown, fallbackId = "unknown"): SessionUpdate | undefined {
	if (!message || typeof message !== "object") return undefined;
	const record = message as Record<string, unknown>;
	if (record.role !== "custom" || record.display !== true) return undefined;
	const text = customText(record.content).trim();
	if (!text) return undefined;
	const type = typeof record.customType === "string" && /^[\w.:-]{1,80}$/u.test(record.customType) ? record.customType : "message";
	const timestamp = record.timestamp;
	const id = typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0 ? String(timestamp) : fallbackId;
	return {
		sessionUpdate: "agent_message_chunk",
		messageId: `${CUSTOM_MESSAGE_PREFIX}${type}:${id}`,
		content: { type: "text", text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n…` : text },
	};
}

function customText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((part): part is { type: "text"; text: string } => Boolean(part) && typeof part === "object" && part.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("\n");
}
