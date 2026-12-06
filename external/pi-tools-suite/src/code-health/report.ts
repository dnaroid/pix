import { RULES } from "./rules.js";
import type { Finding, Location, ScanResult, Severity } from "./types.js";

const SEVERITY_WEIGHT: Record<Severity, number> = { high: 9, medium: 3, low: 1 };
const SEVERITY_ORDER: Severity[] = ["high", "medium", "low"];
const EXAMPLES_PER_RULE = 5;

export interface Hotspot {
	path: string;
	score: number;
	lines: number;
	churn: number;
	findings: number;
	top: string[];
}

export interface RuleSummary {
	rule: string;
	severity: Severity;
	count: number;
	/** Findings of this rule per severity; a rule's own severity is its worst finding. */
	bySeverity: Record<Severity, number>;
	examples: { location: Location; message?: string }[];
}

export interface HealthSummary {
	totals: Record<Severity, number>;
	rules: RuleSummary[];
	hotspots: Hotspot[];
}

function fileFindings(result: ScanResult, path: string): Finding[] {
	return [...(result.files.get(path)?.findings ?? []), ...(result.pathFindings.get(path) ?? [])];
}

/**
 * Hotspot score: finding weight per file (project findings count for each
 * location), amplified by size and recent churn, so large, often-edited files
 * with problems rank first.
 */
export function summarize(result: ScanResult, topN: number): HealthSummary {
	const totals: Record<Severity, number> = { high: 0, medium: 0, low: 0 };
	const byRule = new Map<string, RuleSummary>();
	const weight = new Map<string, number>();
	const counts = new Map<string, Map<string, number>>();

	const record = (rule: string, severity: Severity, location: Location, message: string | undefined, paths: string[]) => {
		totals[severity]++;
		let summary = byRule.get(rule);
		if (!summary) {
			summary = { rule, severity, count: 0, bySeverity: { high: 0, medium: 0, low: 0 }, examples: [] };
			byRule.set(rule, summary);
		}
		summary.count++;
		summary.bySeverity[severity]++;
		if (SEVERITY_ORDER.indexOf(severity) < SEVERITY_ORDER.indexOf(summary.severity)) summary.severity = severity;
		summary.examples.push({ location, ...(message ? { message } : {}) });
		for (const path of paths) {
			weight.set(path, (weight.get(path) ?? 0) + SEVERITY_WEIGHT[severity]);
			const perRule = counts.get(path) ?? new Map<string, number>();
			perRule.set(rule, (perRule.get(rule) ?? 0) + 1);
			counts.set(path, perRule);
		}
	};

	const paths = new Set([...result.files.keys(), ...result.pathFindings.keys()]);
	for (const path of paths) {
		for (const finding of fileFindings(result, path)) {
			record(finding.rule, finding.severity, { path, ...(finding.line ? { line: finding.line } : {}), ...(finding.endLine ? { endLine: finding.endLine } : {}) }, finding.message, [path]);
		}
	}
	for (const finding of result.project) {
		record(finding.rule, finding.severity, finding.locations[0] ?? { path: "." }, finding.message, [...new Set(finding.locations.map((location) => location.path))]);
	}

	const rules = [...byRule.values()].sort((a, b) =>
		SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || b.count - a.count || a.rule.localeCompare(b.rule));
	for (const summary of rules) {
		const rank = (example: RuleSummary["examples"][number]) => -(weight.get(example.location.path) ?? 0);
		summary.examples = summary.examples.sort((a, b) => rank(a) - rank(b)).slice(0, EXAMPLES_PER_RULE);
	}

	const hotspots: Hotspot[] = [];
	for (const [path, base] of weight) {
		const lines = result.files.get(path)?.lines ?? 0;
		const churn = result.churn.get(path) ?? 0;
		const score = Math.round(base * (1 + Math.log2(1 + lines / 200)) * (1 + Math.log2(1 + churn)));
		const perRule = [...(counts.get(path) ?? new Map<string, number>())].sort((a, b) => b[1] - a[1]);
		hotspots.push({ path, score, lines, churn, findings: perRule.reduce((sum, [, n]) => sum + n, 0), top: perRule.slice(0, 3).map(([rule, n]) => `${rule}×${n}`) });
	}
	hotspots.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
	return { totals, rules, hotspots: hotspots.slice(0, topN) };
}

/** ` (2 high, 7 medium)`: per-finding severities, matching the header totals. */
function severityBreakdown(rule: RuleSummary): string {
	const parts = SEVERITY_ORDER.filter((severity) => rule.bySeverity[severity] > 0).map((severity) => `${rule.bySeverity[severity]} ${severity}`);
	return ` (${parts.join(", ")})`;
}

function formatLocation(location: Location): string {
	if (!location.line) return location.path;
	return location.endLine && location.endLine !== location.line ? `${location.path}:${location.line}-${location.endLine}` : `${location.path}:${location.line}`;
}

/** Markdown report: overview, hotspots, then each rule with guidance and the worst examples. */
export function formatReport(result: ScanResult, summary: HealthSummary): string {
	const { stats } = result;
	const engine = result.engine.name === "ast-grep" ? `ast-grep ${result.engine.version ?? ""}`.trim() : "regex";
	const lines = [
		"## Code health",
		"",
		`${stats.codeFiles} code files of ${stats.paths} paths · ${stats.analyzed} analysed, ${stats.reused} from cache, ${stats.skipped} skipped · engine: ${engine} · ${(stats.durationMs / 1000).toFixed(1)}s${result.complete ? "" : " · **partial**"}`,
		"",
		`Findings: **${summary.totals.high} high**, ${summary.totals.medium} medium, ${summary.totals.low} low.`,
	];
	for (const notice of result.notices) lines.push("", `> ${notice}`);
	if (!summary.rules.length) {
		lines.push("", "No findings.");
		return lines.join("\n");
	}
	if (summary.hotspots.length) {
		lines.push("", "### Hotspots", "", "| # | File | Score | Lines | Commits | Main issues |", "|---|---|---|---|---|---|");
		summary.hotspots.forEach((spot, index) => {
			lines.push(`| ${index + 1} | \`${spot.path}\` | ${spot.score} | ${spot.lines} | ${spot.churn} | ${spot.top.join(", ")} |`);
		});
	}
	lines.push("", "### Findings by rule");
	for (const rule of summary.rules) {
		const info = RULES[rule.rule];
		lines.push("", `**${info?.title ?? rule.rule}** (\`${rule.rule}\`) — ${rule.count}${severityBreakdown(rule)}. ${info?.advice ?? ""}`.trimEnd());
		for (const example of rule.examples) lines.push(`- \`${formatLocation(example.location)}\`${example.message ? ` — ${example.message}` : ""}`);
		if (rule.count > rule.examples.length) lines.push(`- … ${rule.count - rule.examples.length} more`);
	}
	return lines.join("\n");
}
