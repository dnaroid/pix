import { createToolSearchExtension, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { preservesToolSelection } from "../lib/tool-search-exposure.js";

const TOOL_SEARCH = "tool_search";

/** Experimental: activate the SDK tool_search tool so deferred suite tools load on demand. */
export default function toolSearch(pi: ExtensionAPI): void {
	pi.on("session_start", async () => {
		if (preservesToolSelection()) return;
		// The CLI registers this builtin; SDK hosts such as Pix do not.
		if (!pi.getAllTools().some((tool) => tool.name === TOOL_SEARCH)) await createToolSearchExtension()(pi);
		const active = pi.getActiveTools();
		if (!active.includes(TOOL_SEARCH)) pi.setActiveTools([...active, TOOL_SEARCH]);
	});
}
