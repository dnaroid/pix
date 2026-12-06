import { isTestPath } from "./languages.js";
import type { FileFacts, ProjectFinding } from "./types.js";

/** Two 26-bit primes: their combined hash stays below 2^53 and keeps collisions negligible. */
const P1 = 67_108_859;
const P2 = 67_108_837;
const BASE = 65_599;
/** Keep roughly one window in eight; content-based, so identical code samples identical windows. */
const SAMPLE = 8;
const MAX_QUADS_PER_FILE = 2_000;
/** Windows shared by more places than this are boilerplate (license headers, import blocks). */
const MAX_OCCURRENCES = 8;
const MAX_FINDINGS = 300;
const TOKEN = /[A-Za-z_$][\w$]*|\d[\w.]*|[^\s\w$]/gu;

function tokenId(token: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < token.length; i++) {
		hash ^= token.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0) & 0xffff;
}

function power(base: number, exponent: number, modulus: number): number {
	let result = 1;
	for (let i = 0; i < exponent; i++) result = (result * base) % modulus;
	return result;
}

/**
 * Sampled rolling-hash fingerprints of `minTokens`-token windows over code
 * whose comments and string contents are blanked; numbers are normalised.
 * Returns flattened [hash, tokenIndex, startLine, endLine] quads.
 */
export function fingerprint(code: string, minTokens: number): number[] {
	const ids: number[] = [];
	const lines: number[] = [];
	let line = 1;
	let cursor = 0;
	for (const match of code.matchAll(TOKEN)) {
		for (let i = cursor; i < match.index; i++) if (code.charCodeAt(i) === 10) line++;
		cursor = match.index;
		ids.push(tokenId(/^\d/u.test(match[0]) ? "0" : match[0]));
		lines.push(line);
	}
	const quads: number[] = [];
	if (ids.length < minTokens) return quads;
	const drop1 = power(BASE, minTokens - 1, P1);
	const drop2 = power(BASE, minTokens - 1, P2);
	const minDistinct = Math.max(8, Math.floor(minTokens / 5));
	let h1 = 0;
	let h2 = 0;
	for (let i = 0; i < ids.length; i++) {
		if (i >= minTokens) {
			const old = ids[i - minTokens]!;
			h1 = (h1 - ((old * drop1) % P1) + P1) % P1;
			h2 = (h2 - ((old * drop2) % P2) + P2) % P2;
		}
		h1 = (h1 * BASE + ids[i]!) % P1;
		h2 = (h2 * BASE + ids[i]!) % P2;
		if (i < minTokens - 1 || h1 % SAMPLE !== 0) continue;
		const start = i - minTokens + 1;
		// Skip repetitive windows (data tables, long chains of the same call).
		if (new Set(ids.slice(start, i + 1)).size < minDistinct) continue;
		quads.push(h1 * P2 + h2, start, lines[start]!, lines[i]!);
		if (quads.length >= MAX_QUADS_PER_FILE * 4) break;
	}
	return quads;
}

interface Match {
	tokenA: number;
	tokenB: number;
	startA: number;
	endA: number;
	startB: number;
	endB: number;
}

/** Pairwise clone regions: shared windows grouped by file pair and token offset, merged when contiguous. */
export function findDuplicates(files: ReadonlyMap<string, FileFacts>, minTokens: number): ProjectFinding[] {
	const paths: string[] = [];
	const occurrences = new Map<number, number[]>();
	for (const [path, facts] of files) {
		const quads = facts.fingerprints;
		if (!quads?.length) continue;
		const fileIndex = paths.push(path) - 1;
		for (let q = 0; q < quads.length; q += 4) {
			const list = occurrences.get(quads[q]!);
			if (list) list.push(fileIndex, q);
			else occurrences.set(quads[q]!, [fileIndex, q]);
		}
	}

	const groups = new Map<string, Match[]>();
	for (const list of occurrences.values()) {
		const count = list.length / 2;
		if (count < 2 || count > MAX_OCCURRENCES) continue;
		for (let a = 0; a < list.length; a += 2) {
			for (let b = a + 2; b < list.length; b += 2) {
				const fileA = list[a]!, fileB = list[b]!;
				const quadsA = files.get(paths[fileA]!)!.fingerprints!, quadsB = files.get(paths[fileB]!)!.fingerprints!;
				const qa = list[a + 1]!, qb = list[b + 1]!;
				const tokenA = quadsA[qa + 1]!, tokenB = quadsB[qb + 1]!;
				if (fileA === fileB && Math.abs(tokenB - tokenA) < minTokens) continue;
				const key = `${fileA}:${fileB}:${tokenB - tokenA}`;
				const match = { tokenA, tokenB, startA: quadsA[qa + 2]!, endA: quadsA[qa + 3]!, startB: quadsB[qb + 2]!, endB: quadsB[qb + 3]! };
				const group = groups.get(key);
				if (group) group.push(match);
				else groups.set(key, [match]);
			}
		}
	}

	const findings: (ProjectFinding & { tokens: number })[] = [];
	for (const [key, matches] of groups) {
		const [fileA, fileB] = key.split(":").map(Number) as [number, number];
		matches.sort((x, y) => x.tokenA - y.tokenA);
		let run: Match[] = [];
		const flush = () => {
			if (!run.length) return;
			const first = run[0]!, last = run[run.length - 1]!;
			const startA = Math.min(...run.map((m) => m.startA)), endA = Math.max(...run.map((m) => m.endA));
			const startB = Math.min(...run.map((m) => m.startB)), endB = Math.max(...run.map((m) => m.endB));
			const tokens = last.tokenA - first.tokenA + minTokens;
			const pathA = paths[fileA]!, pathB = paths[fileB]!;
			const bothTests = isTestPath(pathA) && isTestPath(pathB);
			findings.push({
				rule: "duplicates.block",
				severity: bothTests ? "low" : "medium",
				message: `${endA - startA + 1} lines (~${tokens} tokens) duplicated`,
				locations: [{ path: pathA, line: startA, endLine: endA }, { path: pathB, line: startB, endLine: endB }],
				tokens,
			});
			run = [];
		};
		for (const match of matches) {
			const previous = run[run.length - 1];
			if (previous && match.tokenA - previous.tokenA > minTokens) flush();
			run.push(match);
		}
		flush();
	}
	findings.sort((a, b) => b.tokens - a.tokens);
	return findings.slice(0, MAX_FINDINGS).map(({ tokens: _tokens, ...finding }) => finding);
}
