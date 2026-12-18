import { describe, expect, test } from "bun:test";
import { EstimateScaleCalibration, estimateUnits, providerInputTokens } from "../src/dcp/estimate-calibration.js";
import { outstandingCompressionTokens, settleCompressionProgress, trackCompressionProgress } from "../src/dcp/compression-progress.js";
import { createState } from "../src/dcp/state.js";

const assistant = (input: number, stopReason = "toolUse") => ({
  role: "assistant", stopReason, usage: { input: 500, cacheRead: input - 500, cacheWrite: 0, output: 80, totalTokens: input + 80 },
});

/** Feed one correlated request per step: estimate grows by `step`, provider by `step * ratio`. */
function feed(calibration: EstimateScaleCalibration, owner: string, steps: number, ratio: number, base = 12_000) {
  let estimate = 20_000;
  let native = estimate + base;
  for (let i = 0; i < steps; i++) {
    calibration.prepare(owner, estimate);
    calibration.beforeRequest();
    calibration.complete(assistant(native), true);
    estimate += 2_000;
    native += Math.round(2_000 * ratio);
  }
}

describe("DCP estimate scale calibration", () => {
  test("pairs consecutive correlated requests so fixed provider overhead cancels out", () => {
    const calibration = new EstimateScaleCalibration();
    expect(calibration.scale("owner")).toBe(1);
    feed(calibration, "owner", 8, 1.3);
    expect(calibration.scale("owner")).toBeCloseTo(1.3, 2);
  });

  test("needs enough evidence and never scales below 1 or above the cap", () => {
    const few = new EstimateScaleCalibration();
    feed(few, "owner", 3, 1.5);
    expect(few.scale("owner")).toBe(1);
    const low = new EstimateScaleCalibration();
    feed(low, "owner", 10, 0.8);
    expect(low.scale("owner")).toBe(1);
    const high = new EstimateScaleCalibration();
    feed(high, "owner", 10, 3.5);
    expect(high.scale("owner")).toBe(2);
  });

  test("uncorrelated, failed or foreign-owner completions cannot contribute or bridge pairs", () => {
    const calibration = new EstimateScaleCalibration();
    feed(calibration, "owner", 8, 1.3);
    expect(calibration.scale("other")).toBe(1);
    // An ambiguous request breaks the chain: the next sample must not pair across it.
    calibration.prepare("owner", 100_000);
    calibration.beforeRequest();
    calibration.complete(assistant(400_000), false);
    calibration.prepare("owner", 102_000);
    calibration.beforeRequest();
    calibration.complete(assistant(402_600), true);
    expect(calibration.scale("owner")).toBeCloseTo(1.3, 2);
    calibration.prepare("owner", 104_000);
    calibration.beforeRequest();
    calibration.complete(assistant(999_999, "error"), true);
    expect(calibration.scale("owner")).toBeCloseTo(1.3, 2);
    calibration.reset();
    expect(calibration.scale("owner")).toBe(1);
  });

  test("provider input excludes output and rejects failed completions", () => {
    expect(providerInputTokens(assistant(10_000))).toBe(10_000);
    expect(providerInputTokens({ role: "assistant", usage: { totalTokens: 1_000, output: 100 } })).toBe(900);
    expect(providerInputTokens(assistant(10_000, "aborted"))).toBeUndefined();
    expect(providerInputTokens({ role: "user", usage: { input: 5 } })).toBeUndefined();
  });

  test("provider-unit goals are sized and settled in estimate units", () => {
    expect(estimateUnits(60_000, 1.5)).toBe(40_000);
    expect(estimateUnits(60_000, Number.NaN)).toBe(60_000);
    const state = createState();
    const input = { projectedTokens: 80_000, observedTokens: 130_000, contextWindow: 272_000, requiredTokens: 60_000, kind: "routine" as const, estimateScale: 1.5 };
    trackCompressionProgress(state, input);
    // 30k estimate tokens of gain are 45k provider tokens of the 60k goal.
    expect(settleCompressionProgress(state, 30_000, 50_000)).toBe(false);
    expect(state.compressionProgress?.remainingTokens).toBe(15_000);
    // Local growth is charged in provider units too.
    expect(outstandingCompressionTokens(state, { ...input, projectedTokens: 52_000 })).toBe(18_000);
    expect(settleCompressionProgress(state, 10_000, 40_000)).toBe(true);
  });
});
