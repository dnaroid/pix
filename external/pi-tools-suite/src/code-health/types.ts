export type Severity = "high" | "medium" | "low";
export type Engine = "ast-grep" | "regex";
export type SkipReason = "generated" | "minified" | "binary" | "oversize";

export type Lang =
	| "ts" | "js" | "svelte" | "vue" | "py" | "go" | "rs" | "java" | "kt" | "swift"
	| "cs" | "c" | "cpp" | "php" | "rb" | "gd";

export interface Finding {
	rule: string;
	severity: Severity;
	/** 1-based line numbers. */
	line?: number;
	endLine?: number;
	message?: string;
}

export interface ImportRef {
	spec: string;
	/** Imported names; "default", or "*" when every export may be used. */
	names: string[];
	typeOnly: boolean;
	/**
	 * "dynamic" covers import()/require()/indented Python imports; "reference" is a
	 * relative path string (workers, globs). Neither forms a cycle edge.
	 */
	kind: "static" | "reexport" | "reexport-all" | "dynamic" | "reference";
	/** Re-exported names as seen by importers of this file (reexport only). */
	reexported?: string[];
	/** 1-based line of the import statement. */
	line: number;
}

export interface GraphFacts {
	imports: ImportRef[];
	exports: string[];
	/** Shebang or `if __name__ == "__main__"`: the file is run directly. */
	entry: boolean;
}

/** Cached per-file analysis; everything here depends only on content, path and the cache signature. */
export interface FileFacts {
	lines: number;
	engine: Engine;
	skipped?: SkipReason;
	findings: Finding[];
	/** Flattened [hash, tokenIndex, startLine, endLine] quads for duplicate detection. */
	fingerprints?: number[];
	graph?: GraphFacts;
	/** Declared symbol names, for parallel-version detection. */
	symbols?: string[];
	/** Declared names that carry a version-like suffix, with their 1-based line. */
	versioned?: [string, number][];
}

export interface Location {
	path: string;
	line?: number;
	endLine?: number;
}

export interface ProjectFinding {
	rule: string;
	severity: Severity;
	message: string;
	locations: Location[];
}

export interface ScanStats {
	paths: number;
	codeFiles: number;
	analyzed: number;
	reused: number;
	skipped: number;
	durationMs: number;
}

export interface ScanResult {
	root: string;
	files: Map<string, FileFacts>;
	/** Path-derived findings (naming, stray files), keyed by any enumerated path. */
	pathFindings: Map<string, Finding[]>;
	project: ProjectFinding[];
	churn: Map<string, number>;
	engine: { name: Engine; version?: string };
	stats: ScanStats;
	notices: string[];
	complete: boolean;
}
