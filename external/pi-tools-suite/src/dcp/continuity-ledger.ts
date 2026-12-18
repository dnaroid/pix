import { createHash } from "node:crypto";
import type { DcpConfig } from "./config.js";
import { DEFAULT_DCP_CONFIG } from "./defaults.js";
import type { CompressionProtectedFragment, DcpState } from "./state.js";
import { continuitySourceFor, expandContinuityReference, makeContinuityReference } from "./continuity-reference.js";

export interface ProtectedToolBudgetOptions {
	/**
	 * Roll-ups and repacks carry already-summarized history. The block budget is
	 * per block, so many small inherited ledgers never exceed it individually;
	 * move addressable receipts into one session reference whenever that is
	 * smaller, instead of copying them verbatim into every roll-up.
	 */
	preferReferences?: boolean;
}

/** Successful non-mutating action receipt: nothing actionable is lost by referencing it. */
function isPlainDeliveredReceipt(fragment: CompressionProtectedFragment): boolean {
	return fragment.kind === "tool" && fragment.representation === "receipt" &&
		fragment.text.startsWith("### Tool continuity receipt:") &&
		/^Outcome: delivered; effect UNKNOWN$/m.test(fragment.text) && !/^Unresolved failure:/m.test(fragment.text);
}

/** Drop optional evidence, never action identity, outcomes, pins or legacy facts. */
export function budgetProtectedToolFragments(
	fragments: CompressionProtectedFragment[],
	state: DcpState,
	config: DcpConfig,
	options: ProtectedToolBudgetOptions = {},
): CompressionProtectedFragment[] {
	// Prepared fragments can already contain a capsule. Rebind its visible
	// recovery address to the block being created, and never stack capsules.
	const hadReference = fragments.some((fragment) => fragment.representation === "reference");
	const keepInlineWithinBudget = !hadReference && !options.preferReferences;
	const previousSources = fragments.flatMap((fragment) => fragment.continuitySources ?? []);
	fragments = fragments.flatMap((fragment) => expandContinuityReference(fragment, state, config));
	const configured = config.compress.maxProtectedToolContinuityBytes;
	const maxBytes = typeof configured === "number" && Number.isFinite(configured) && configured > 0
		? Math.max(1_024, Math.floor(configured))
		: DEFAULT_DCP_CONFIG.compress.maxProtectedToolContinuityBytes;
	const size = (fragment: CompressionProtectedFragment) => fragment.kind === "tool" ? Buffer.byteLength(fragment.text, "utf8") : 0;
	const totalBytes = (items: CompressionProtectedFragment[]) => items.reduce((sum, fragment) => sum + size(fragment), 0);
	if (keepInlineWithinBudget && totalBytes(fragments) <= maxBytes) return fragments;
	const result = fragments.map((fragment) => {
		if (fragment.kind !== "tool" || fragment.policyVersion !== 3 || !fragment.minimumText ||
			!['receipt', 'digest'].includes(fragment.representation ?? '') ||
			Buffer.byteLength(fragment.minimumText, "utf8") >= size(fragment)) return fragment;
		return { ...fragment, text: fragment.minimumText, hash: createHash("sha256").update(fragment.minimumText).digest("hex") };
	});
	if (keepInlineWithinBudget && totalBytes(result) <= maxBytes) return result;
	// Over budget: every addressable action fact moves into the reference.
	// Otherwise (preferred/rebound reference) only plain delivered receipts do;
	// failures, mutations and historical test digests stay inline.
	const forced = totalBytes(result) > maxBytes;
	const sources = [...previousSources];
	const referencedIndexes = new Set<number>();
	fragments.forEach((fragment, index) => {
		if (!forced && !isPlainDeliveredReceipt(fragment)) return;
		const source = continuitySourceFor(fragment, state, config);
		if (!source) return;
		sources.push(source);
		referencedIndexes.add(index);
	});
	// Pins and unproven legacy facts never become references. All addressable
	// action facts remain recoverable from raw session/journal leaf records.
	const withReference = (pool: CompressionProtectedFragment[]) => sources.length
		? [...pool.filter((_, index) => !referencedIndexes.has(index)), makeContinuityReference(sources, state.nextBlockId)]
		: pool;
	let referenced = withReference(fragments);
	// Under budget nothing optional is dropped: a preferred reference replaces
	// plain receipts only when that is strictly smaller than the inline ledger.
	if (!forced && totalBytes(fragments) <= maxBytes && totalBytes(referenced) >= totalBytes(fragments)) referenced = fragments;
	const bytes = totalBytes(referenced);
	if (bytes > maxBytes) {
		throw new Error(`Protected tool continuity safety floor requires ${bytes} bytes, above the ${maxBytes}-byte block budget; select a smaller range or release explicit pins. Action facts cannot be discarded safely.`);
	}
	return referenced;
}
