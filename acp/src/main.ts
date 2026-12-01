/**
 * pix-acp entry point: ACP agent over stdio.
 *
 * stdout carries the ACP JSON-RPC protocol stream — never write to it.
 * The adapter imports the Pi SDK statically from many modules, so the SDK
 * bundle redirect must be installed before acp-main.js is loaded.
 */

import { acpFileLogger } from "./logging.js";
import { loadPixSdk } from "./pi/sdk-bundle.js";

await loadPixSdk({
	onFallback: (error) => void acpFileLogger.log("warn", "acp:sdk-bundle-fallback", { error }),
});
await import("./acp-main.js");
