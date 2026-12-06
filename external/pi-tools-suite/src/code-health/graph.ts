import { posix } from "node:path";
import { isTestPath, languageOf } from "./languages.js";
import type { FileFacts, ImportRef, ProjectFinding } from "./types.js";

const JS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".svelte", ".vue"];
const JS_EXTENSION = /\.(?:[cm]?[jt]sx?|svelte|vue)$/u;
/** Common source-root aliases; anything else non-relative is treated as an external package. */
const ALIASES: [string, string[]][] = [["$lib/", ["src/lib/"]], ["@/", ["src/", ""]], ["~/", ["src/", ""]], ["src/", ["src/"]]];
const MAX_CYCLES = 50;
const MAX_UNUSED = 300;

const ENTRY_NAME = /^(?:index|main|app|cli|server|mod|__main__|__init__|setup|conftest|manage|wsgi|asgi|worker|preload|background|content|service-worker|sw)\.[^/]+$/u;
const ENTRY_FILE = /\.(?:config|conf|setup|rc|stories|story|d)\.[^/]+$|(?:^|\/)\+(?:page|layout|server|error)[^/]*$|(?:^|\/)hooks(?:\.(?:server|client))?\.[^/]+$/u;
const ENTRY_DIR = /(?:^|\/)(?:scripts?|bin|examples?|bench|benchmarks?|demos?|e2e|tools|migrations|pages|routes|app|plugins|extensions|commands|stories|\.storybook|\.github)\//u;

export interface ProjectRefs {
	/** Paths named by package.json, HTML, CI and other non-code text files. */
	referenced: ReadonlySet<string>;
	/** Directories ("" for the root) holding a package manifest; files directly inside are entry candidates. */
	packageRoots: ReadonlySet<string>;
}

interface Resolver {
	files: ReadonlySet<string>;
	pythonRoots: string[];
}

function tryJs(base: string, files: ReadonlySet<string>): string | undefined {
	if (files.has(base)) return base;
	const stem = JS_EXTENSION.test(base) ? base.replace(JS_EXTENSION, "") : base;
	for (const ext of JS_EXTENSIONS) if (files.has(stem + ext)) return stem + ext;
	for (const ext of JS_EXTENSIONS) if (files.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
	return undefined;
}

function resolveJs(from: string, spec: string, files: ReadonlySet<string>): string | undefined {
	const clean = spec.replace(/[?#].*$/u, "");
	if (clean.startsWith(".")) {
		const base = posix.normalize(posix.join(posix.dirname(from), clean));
		return base.startsWith("..") ? undefined : tryJs(base.replace(/\/$/u, ""), files);
	}
	for (const [prefix, targets] of ALIASES) {
		if (!clean.startsWith(prefix)) continue;
		for (const target of targets) {
			const hit = tryJs(target + clean.slice(prefix.length), files);
			if (hit) return hit;
		}
	}
	return undefined;
}

function tryPython(base: string, files: ReadonlySet<string>): string | undefined {
	if (files.has(`${base}.py`)) return `${base}.py`;
	if (files.has(`${base}/__init__.py`)) return `${base}/__init__.py`;
	return undefined;
}

/** Python module targets, including `from pkg import submodule` second-level hits. */
function resolvePython(from: string, ref: ImportRef, resolver: Resolver): string[] {
	const dots = /^\.*/u.exec(ref.spec)![0].length;
	const modulePath = ref.spec.slice(dots).split(".").filter(Boolean).join("/");
	const bases: string[] = [];
	if (dots > 0) {
		let dir = posix.dirname(from);
		for (let i = 1; i < dots; i++) dir = posix.dirname(dir);
		bases.push(dir === "." ? modulePath : modulePath ? `${dir}/${modulePath}` : dir);
	} else {
		const ancestors: string[] = [];
		for (let dir = posix.dirname(from); dir !== "."; dir = posix.dirname(dir)) ancestors.push(`${dir}/`);
		for (const root of [...resolver.pythonRoots, ...ancestors]) bases.push(root + modulePath);
	}
	const hits: string[] = [];
	for (const base of bases) {
		if (!base) continue;
		const module = tryPython(base, resolver.files);
		for (const name of ref.names) {
			const sub = tryPython(`${base}/${name}`, resolver.files);
			if (sub) hits.push(sub);
		}
		if (module) { hits.push(module); break; }
		if (hits.length) break;
	}
	return hits;
}

/** Glob references (`import.meta.glob("./routes/*.ts")`) mark every file under the literal prefix. */
function globTargets(from: string, spec: string, files: ReadonlySet<string>): string[] {
	const prefix = posix.normalize(posix.join(posix.dirname(from), spec.slice(0, spec.indexOf("*"))));
	if (prefix.startsWith("..")) return [];
	return [...files].filter((file) => file.startsWith(prefix));
}

interface Edge {
	target: string;
	ref: ImportRef;
}

function isEntry(path: string, facts: FileFacts, refs: ProjectRefs): boolean {
	const slash = path.lastIndexOf("/");
	const base = path.slice(slash + 1);
	const dir = slash < 0 ? "" : path.slice(0, slash);
	return Boolean(facts.graph?.entry) || refs.referenced.has(path) || isTestPath(path)
		|| ENTRY_NAME.test(base) || ENTRY_FILE.test(path) || ENTRY_DIR.test(path) || refs.packageRoots.has(dir) && !/\.py$/u.test(path);
}

/** Strongly connected components with more than one file (iterative Tarjan). */
function cycles(nodes: string[], edges: Map<string, string[]>): string[][] {
	const index = new Map<string, number>();
	const low = new Map<string, number>();
	const onStack = new Set<string>();
	const stack: string[] = [];
	const result: string[][] = [];
	let counter = 0;
	for (const start of nodes) {
		if (index.has(start)) continue;
		const work: [string, number][] = [[start, 0]];
		while (work.length) {
			const frame = work[work.length - 1]!;
			const [node, position] = frame;
			if (position === 0) {
				index.set(node, counter);
				low.set(node, counter++);
				stack.push(node);
				onStack.add(node);
			}
			const next = edges.get(node) ?? [];
			if (position < next.length) {
				frame[1]++;
				const target = next[position]!;
				if (!index.has(target)) work.push([target, 0]);
				else if (onStack.has(target)) low.set(node, Math.min(low.get(node)!, index.get(target)!));
				continue;
			}
			work.pop();
			const parent = work[work.length - 1];
			if (parent) low.set(parent[0], Math.min(low.get(parent[0])!, low.get(node)!));
			if (low.get(node) === index.get(node)) {
				const component: string[] = [];
				let member: string;
				do {
					member = stack.pop()!;
					onStack.delete(member);
					component.push(member);
				} while (member !== node);
				if (component.length > 1) result.push(component.sort());
			}
		}
	}
	return result;
}

/** Import-graph findings: cycles, unreferenced files and unused exports for JS-family and Python files. */
export function analyzeGraph(files: ReadonlyMap<string, FileFacts>, refs: ProjectRefs, complete: boolean): ProjectFinding[] {
	const graphFiles = [...files].filter(([, facts]) => facts.graph);
	if (!graphFiles.length) return [];
	const fileSet = new Set(files.keys());
	const resolver: Resolver = { files: fileSet, pythonRoots: ["", "src/", "lib/"] };
	const inbound = new Map<string, Edge[]>();
	const cycleEdges = new Map<string, string[]>();
	let resolvedEdges = 0;

	for (const [path, facts] of graphFiles) {
		const python = languageOf(path) === "py";
		for (const ref of facts.graph!.imports) {
			let targets: string[];
			if (python) targets = resolvePython(path, ref, resolver);
			else if (ref.kind === "reference" && ref.spec.includes("*")) targets = globTargets(path, ref.spec, fileSet);
			else {
				const target = resolveJs(path, ref.spec, fileSet);
				targets = target ? [target] : [];
			}
			for (const target of targets) {
				if (target === path) continue;
				resolvedEdges++;
				const list = inbound.get(target);
				if (list) list.push({ target: path, ref });
				else inbound.set(target, [{ target: path, ref }]);
				if (!ref.typeOnly && (ref.kind === "static" || ref.kind === "reexport" || ref.kind === "reexport-all")) {
					const out = cycleEdges.get(path);
					if (out) out.push(target);
					else cycleEdges.set(path, [target]);
				}
			}
		}
	}
	if (!resolvedEdges) return [];

	const findings: ProjectFinding[] = [];
	for (const component of cycles(graphFiles.map(([path]) => path), cycleEdges).slice(0, MAX_CYCLES)) {
		findings.push({
			rule: "graph.cycle",
			severity: component.length > 5 ? "high" : "medium",
			message: `${component.length} files import each other`,
			locations: component.slice(0, 8).map((path) => ({ path })),
		});
	}

	// An incomplete scan may miss importers, so dead-code claims would be unreliable.
	if (!complete) return findings;
	let unused = 0;
	for (const [path, facts] of graphFiles) {
		if (unused >= MAX_UNUSED) break;
		const importers = inbound.get(path) ?? [];
		const entry = isEntry(path, facts, refs);
		if (!importers.length) {
			if (!entry) {
				findings.push({ rule: "graph.unused-file", severity: "low", message: "No file imports or references it", locations: [{ path }] });
				unused++;
			}
			continue;
		}
		const exported = facts.graph!.exports;
		if (!exported.length) continue;
		const used = new Set<string>();
		let all = false;
		for (const { ref } of importers) {
			if (ref.names.includes("*") || ref.kind === "dynamic" || ref.kind === "reference") { all = true; break; }
			for (const name of ref.names) used.add(name);
		}
		if (all || refs.referenced.has(path)) continue;
		const dead = exported.filter((name) => !used.has(name));
		if (!dead.length) continue;
		findings.push({
			rule: "graph.unused-export",
			severity: "low",
			message: `Unused export${dead.length > 1 ? "s" : ""}: ${dead.slice(0, 8).join(", ")}${dead.length > 8 ? ` (+${dead.length - 8})` : ""}`,
			locations: [{ path }],
		});
		unused++;
	}
	return findings;
}

const PATH_TOKEN = /(?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.(?:[cm]?[jt]sx?|py|svelte|vue)\b/gu;

/** Collect project paths mentioned in a non-code text file (package.json, HTML, CI, Makefiles). */
export function collectReferences(textPath: string, text: string, files: ReadonlySet<string>, into: Set<string>): void {
	const dir = posix.dirname(textPath);
	for (const match of text.matchAll(PATH_TOKEN)) {
		const token = match[0].replace(/^\.\//u, "");
		for (const candidate of [posix.normalize(posix.join(dir, token)), posix.normalize(token)]) {
			if (files.has(candidate)) into.add(candidate);
			const hit = tryJs(candidate, files);
			if (hit) into.add(hit);
		}
	}
	if (posix.basename(textPath) !== "package.json") return;
	// Extensionless package fields ("main": "./src/index") resolve like imports.
	for (const match of text.matchAll(/"(\.{0,2}\/?[\w@./-]+)"/gu)) {
		const hit = tryJs(posix.normalize(posix.join(dir, match[1]!)), files);
		if (hit) into.add(hit);
	}
}
