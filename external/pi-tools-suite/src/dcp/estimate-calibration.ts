/**
 * Runtime-only provider/estimate scale for DCP savings accounting.
 *
 * DCP measures candidate gains with a chars/4 heuristic, while recovery goals
 * are derived from provider-native usage. On real sessions provider tokens per
 * estimated token are consistently above 1 (≈1.3 on mixed text/code), so
 * unscaled gains under-count real savings and a reachable goal looks
 * unreachable. Fixed overhead (system prompt, tools) cancels out by pairing
 * consecutive correlated requests: Δprovider / Δestimate.
 */
const MIN_PAIR_ESTIMATE_TOKENS = 256;
const MIN_PAIR_RATIO = 0.5;
const MAX_PAIR_RATIO = 4;
const WINDOW_PAIRS = 32;
const MIN_PAIRS = 4;
const MIN_SAMPLE_ESTIMATE_TOKENS = 4_000;
/** Never shrink gains below the raw estimate; cap optimism. */
export const MIN_ESTIMATE_SCALE = 1;
export const MAX_ESTIMATE_SCALE = 2;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Provider-reported input tokens of one completed request, excluding its output. */
export function providerInputTokens(message: any): number | undefined {
  if (message?.role !== "assistant" || ["error", "aborted"].includes(message.stopReason)) return undefined;
  const usage = message.usage;
  if (!usage) return undefined;
  const parts = [usage.input, usage.cacheRead, usage.cacheWrite].filter(finite);
  if (parts.length > 0) {
    const total = parts.reduce((sum, value) => sum + value, 0);
    return total > 0 ? total : undefined;
  }
  if (finite(usage.totalTokens) && finite(usage.output) && usage.totalTokens > usage.output) {
    return usage.totalTokens - usage.output;
  }
  return undefined;
}

interface Frame {
  owner: string;
  estimate: number;
}

/**
 * Follows the same prepare → beforeRequest → complete correlation as the
 * routine pressure tracker: only a promoted (unambiguous) completion of the
 * exact projection that was sent may contribute a sample.
 */
export class EstimateScaleCalibration {
  private prepared: Frame | undefined;
  private pending: Frame | undefined;
  private owner: string | undefined;
  private last: { estimate: number; native: number } | undefined;
  private pairs: { estimate: number; native: number }[] = [];

  reset(): void {
    this.prepared = undefined;
    this.pending = undefined;
    this.owner = undefined;
    this.last = undefined;
    this.pairs = [];
  }

  prepare(owner: string, estimateTokens: number): void {
    this.prepared = { owner, estimate: estimateTokens };
  }

  beforeRequest(): void {
    this.pending = this.prepared;
  }

  complete(message: any, correlated: boolean): void {
    const pending = this.pending;
    this.pending = undefined;
    const native = providerInputTokens(message);
    if (!correlated || !pending || native === undefined) {
      // A gap breaks the pair chain; never pair across an unknown request.
      this.last = undefined;
      return;
    }
    this.observe(pending.owner, pending.estimate, native);
  }

  /** Record one correlated request: local projection estimate vs provider input. */
  observe(owner: string, estimateTokens: number, nativeTokens: number): void {
    if (!finite(estimateTokens) || !finite(nativeTokens)) return;
    if (owner !== this.owner) {
      this.last = undefined;
      this.pairs = [];
      this.owner = owner;
    }
    const last = this.last;
    this.last = { estimate: estimateTokens, native: nativeTokens };
    if (!last) return;
    // Only growth pairs: compression and cache rewrites are not clean content deltas.
    const estimate = estimateTokens - last.estimate;
    const native = nativeTokens - last.native;
    if (estimate < MIN_PAIR_ESTIMATE_TOKENS || native <= 0) return;
    const ratio = native / estimate;
    if (ratio < MIN_PAIR_RATIO || ratio > MAX_PAIR_RATIO) return;
    this.pairs.push({ estimate, native });
    if (this.pairs.length > WINDOW_PAIRS) this.pairs.shift();
  }

  /** Provider tokens per estimated token for this owner; 1 until evidence is sufficient. */
  scale(owner: string): number {
    if (owner !== this.owner || this.pairs.length < MIN_PAIRS) return MIN_ESTIMATE_SCALE;
    let estimate = 0;
    let native = 0;
    for (const pair of this.pairs) {
      estimate += pair.estimate;
      native += pair.native;
    }
    if (estimate < MIN_SAMPLE_ESTIMATE_TOKENS) return MIN_ESTIMATE_SCALE;
    return Math.min(MAX_ESTIMATE_SCALE, Math.max(MIN_ESTIMATE_SCALE, native / estimate));
  }
}

/** Convert a provider-unit savings goal into estimate units for candidate sizing. */
export function estimateUnits(providerTokens: number, scale: number): number {
  const safe = Number.isFinite(scale) && scale >= MIN_ESTIMATE_SCALE ? scale : MIN_ESTIMATE_SCALE;
  return Math.max(1, Math.ceil(providerTokens / safe));
}
