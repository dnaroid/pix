import { languageOf } from "./languages.js";
import { versionedBase } from "./rules.js";
import type { FileFacts, Finding, ProjectFinding } from "./types.js";

/** Backup/copy leftovers and agent session reports that do not belong in a repository. */
const STRAY_FILE = /(?:\.(?:bak|backup|orig|rej|swp|tmp|old)$|~$|(?:^|\/)[^/]* (?:copy|\(\d+\))(?:\.[^/]+)?$)/iu;
const SESSION_REPORT = /(?:^|\/)(?:[A-Z0-9_-]*(?:SUMMARY|REPORT|PROGRESS|NOTES|CHANGES_MADE|FIX(?:ES)?|IMPLEMENTATION|STATUS|ANALYSIS|PLAN)[A-Z0-9_-]*)\.md$/u;
/** Only root-level scratch files: inside source trees such names are usually real modules (debug-log.ts). */
const DEBUG_SCRIPT = /^(?:debug|scratch|tmp|temp|test_output|quick_test|try)(?:[_-][^/]*)?\.(?:py|[cm]?[jt]s|sh|rb|txt|log|out)$/iu;
const KNOWN_DOCS = /(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING|SECURITY|LICENSE|CODE_OF_CONDUCT|AGENTS|CLAUDE)\.md$/iu;
const DOC_DIRS = /(?:^|\/)(?:docs?|wiki|\.github|\.changeset|plans?|adr|rfcs?)\//iu;
const VERSIONED_FILE = /^(.+?)(?:[._-](?:v\d+|new|old|legacy|backup|fixed|improved|refactored)|(?<=[a-z0-9])(?:V\d+|New|Old|Legacy|Backup|Fixed|Improved|Refactored))$/u;

function splitName(name: string): { dir: string; stem: string; ext: string } {
	const slash = name.lastIndexOf("/");
	const base = name.slice(slash + 1);
	const dot = base.indexOf(".", 1);
	return { dir: name.slice(0, slash + 1), stem: dot < 0 ? base : base.slice(0, dot), ext: dot < 0 ? "" : base.slice(dot) };
}

/** Naming and stray-file findings derived from the path list alone. */
export function pathRules(paths: readonly string[]): Map<string, Finding[]> {
	const all = new Set(paths);
	const result = new Map<string, Finding[]>();
	const add = (name: string, finding: Finding) => {
		const list = result.get(name);
		if (list) list.push(finding);
		else result.set(name, [finding]);
	};
	for (const name of paths) {
		if (STRAY_FILE.test(name)) add(name, { rule: "junk.stray-file", severity: "medium", message: "Backup/copy leftover" });
		else if (SESSION_REPORT.test(name) && !KNOWN_DOCS.test(name) && !DOC_DIRS.test(name)) add(name, { rule: "junk.stray-file", severity: "low", message: "Session report file outside the docs" });
		else if (DEBUG_SCRIPT.test(name)) add(name, { rule: "junk.stray-file", severity: "low", message: "Debug/scratch file" });
		if (!languageOf(name)) continue;
		const { dir, stem, ext } = splitName(name);
		const match = VERSIONED_FILE.exec(stem);
		if (!match) continue;
		const original = `${dir}${match[1]}${ext}`;
		const sibling = all.has(original);
		add(name, {
			rule: "naming.parallel-version",
			severity: sibling ? "high" : "low",
			message: sibling ? `Parallel version of ${original}` : "Version-suffixed file name",
		});
	}
	return result;
}

/** Declared `fooV2`/`foo_old` symbols whose base name is also declared somewhere in the project. */
export function parallelSymbols(files: ReadonlyMap<string, FileFacts>): ProjectFinding[] {
	const declared = new Map<string, string>();
	for (const [name, facts] of files) for (const symbol of facts.symbols ?? []) if (!declared.has(symbol)) declared.set(symbol, name);
	const findings: ProjectFinding[] = [];
	for (const [name, facts] of files) {
		for (const [symbol, line] of facts.versioned ?? []) {
			const base = versionedBase(symbol);
			const original = base ? declared.get(base) : undefined;
			if (!base || !original) continue;
			findings.push({
				rule: "naming.parallel-version",
				severity: "medium",
				message: `\`${symbol}\` duplicates \`${base}\``,
				locations: [{ path: name, line }, { path: original }],
			});
			if (findings.length >= 200) return findings;
		}
	}
	return findings;
}
