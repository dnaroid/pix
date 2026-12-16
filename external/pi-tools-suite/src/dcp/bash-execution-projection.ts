import { convertToLlm } from "@earendil-works/pi-coding-agent";

/**
 * `bashExecution` keeps its own role inside DCP (turn counting, hashes, IDs and
 * nudge eligibility depend on it). The SDK sends it to providers as user text
 * built from command/output and ignores `content`, so DCP carriers and
 * message-body replacements only reach the model through the late conversion
 * in {@link projectBashExecutionsForProvider}.
 */

/** Exact SDK provider text for a bash execution (via the exported convertToLlm). */
export function bashExecutionText(msg: any): string {
  const [converted] = convertToLlm([{ ...msg, excludeFromContext: false }] as any) as any[];
  const part = Array.isArray(converted?.content) ? converted.content[0] : undefined;
  return typeof part?.text === "string" ? part.text : "";
}

/**
 * Provider-visible command/output body of a raw bash execution. Undefined for
 * other roles, `!!` executions, and bodies already replaced by a DCP block
 * (whose effective body is the summary in `content`).
 */
export function rawBashExecutionText(msg: any): string | undefined {
  if (msg?.role !== "bashExecution" || msg.excludeFromContext || msg._dcpOrigin === "block") return undefined;
  return bashExecutionText(msg);
}

function contentParts(content: any): any[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  return Array.isArray(content) ? content : [];
}

/**
 * Final provider-projection step: render bash executions as the SDK would, but
 * keep DCP-added `content` (ID carriers, block summaries). Deterministic, so
 * repeated passes and restarts produce byte-identical prefixes.
 */
export function projectBashExecutionsForProvider(messages: any[]): any[] {
  if (!messages.some((message) => message?.role === "bashExecution")) return messages;
  return messages.flatMap((message) => {
    if (message?.role !== "bashExecution") return [message];
    if (message.excludeFromContext) return [];
    const body = rawBashExecutionText(message);
    return [{
      role: "user",
      content: [...(body ? [{ type: "text", text: body }] : []), ...contentParts(message.content)],
      timestamp: message.timestamp,
    }];
  });
}
