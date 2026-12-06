import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ignoreStaleExtensionContextError } from "../context-usage.js";
import { findProjectRoot } from "../lib/project.js";
import { diagnosticErrorType, suiteDiagnostics } from "../lib/suite-diagnostics.js";
import { loadCodeHealthConfig } from "./config.js";
import { formatReport, summarize } from "./report.js";
import { scanProject } from "./scan.js";

const CUSTOM_MESSAGE_TYPE = "code-health-report";
const STATUS_KEY = "code-health";

/** Unique report file under the project's disposable artifacts, readable from any client. */
export async function writeReportFile(root: string, text: string, now = new Date()): Promise<string> {
	const dir = path.join(root, ".pi", "artifacts", "code-health");
	await mkdir(dir, { recursive: true });
	const stamp = now.toISOString().replace(/[:.]/gu, "-");
	const file = path.join(dir, `health-${stamp}-${randomUUID().slice(0, 8)}.md`);
	await writeFile(file, text, { flag: "wx" });
	return file;
}

async function staleSafe(action: () => void | Promise<void>): Promise<void> {
	try {
		await action();
	} catch (error) {
		ignoreStaleExtensionContextError(error);
	}
}

export default function codeHealth(pi: ExtensionAPI) {
	let running: AbortController | undefined;

	pi.on("session_shutdown", async () => {
		running?.abort();
		running = undefined;
	});

	async function runHealth(args: string, ctx: ExtensionCommandContext): Promise<void> {
		const config = loadCodeHealthConfig(ctx.cwd);
		if (!config.enabled) {
			await staleSafe(() => ctx.ui.notify("code-health is disabled (codeHealth.enabled = false)", "warning"));
			return;
		}
		if (running) {
			await staleSafe(() => ctx.ui.notify("code-health: a scan is already running", "warning"));
			return;
		}
		const controller = new AbortController();
		running = controller;
		const root = findProjectRoot(ctx.cwd);
		const fresh = /(?:^|\s)--fresh(?:\s|$)/u.test(args);
		await staleSafe(() => ctx.ui.setStatus(STATUS_KEY, "code-health: scanning…"));
		try {
			const result = await scanProject(root, config, { cacheDir: path.join(getAgentDir(), "code-health"), signal: controller.signal, fresh });
			const summary = summarize(result, config.topN);
			const text = formatReport(result, summary);
			suiteDiagnostics.report("info", "code-health", "scan", root, {
				count: summary.totals.high + summary.totals.medium + summary.totals.low,
				indexed: result.stats.analyzed,
				total: result.stats.codeFiles,
				skipped: result.stats.skipped,
				durationMs: result.stats.durationMs,
				complete: result.complete,
			}, ctx);
			if (!ctx.hasUI) console.log(text);
			const reportPath = await writeReportFile(root, text).catch((error: unknown) => {
				suiteDiagnostics.report("warn", "code-health", "report-write-failed", root, { errorType: diagnosticErrorType(error) }, ctx);
				return undefined;
			});
			await staleSafe(() => {
				const totals = `code-health: ${summary.totals.high} high, ${summary.totals.medium} medium, ${summary.totals.low} low`;
				if (ctx.hasUI) ctx.ui.notify(reportPath ? `${totals} — report: ${path.relative(root, reportPath)}` : totals, "info");
				pi.sendMessage({ customType: CUSTOM_MESSAGE_TYPE, content: text, display: true, details: { root, totals: summary.totals, complete: result.complete, ...(reportPath ? { reportPath } : {}) } });
			});
		} catch (error) {
			if (controller.signal.aborted) return;
			suiteDiagnostics.report("warn", "code-health", "scan-failed", root, { errorType: diagnosticErrorType(error) }, ctx);
			await staleSafe(() => ctx.ui.notify(`code-health scan failed: ${error instanceof Error ? error.message : String(error)}`, "error"));
		} finally {
			if (running === controller) running = undefined;
			await staleSafe(() => ctx.ui.setStatus(STATUS_KEY, undefined));
		}
	}

	pi.registerCommand("health", {
		description: "Scan the whole project for code-agent anti-patterns (bloat, duplicates, dead code, swallowed errors, type/test bypasses, stray files) and report hotspots. Use --fresh to ignore the cache.",
		getArgumentCompletions: (prefix) => "--fresh".startsWith(prefix.trim()) ? [{ value: "--fresh", label: "--fresh", description: "Re-analyse every file, ignoring the cache" }] : null,
		handler: async (args, ctx) => {
			await runHealth(args ?? "", ctx);
		},
	});
}
