import { describe, expect, test } from "bun:test";
import { planDcpBudget, reservedOutputTokensForModel } from "../src/dcp/progress-controller.js";

describe("DCP output reserve mirrors SDK max_output_tokens clamp", () => {
  test("large maxTokens reserves only the SDK minimum clamped output plus margin", () => {
    expect(reservedOutputTokensForModel({ maxTokens: 128_000 })).toBe(32_768 + 4_096);
  });

  test("small maxTokens reserves maxTokens plus margin", () => {
    expect(reservedOutputTokensForModel({ maxTokens: 8_192 })).toBe(8_192 + 4_096);
  });

  test("unknown maxTokens reserves nothing", () => {
    expect(reservedOutputTokensForModel(undefined)).toBe(0);
    expect(reservedOutputTokensForModel({ maxTokens: 0 })).toBe(0);
    expect(reservedOutputTokensForModel({ maxTokens: Number.NaN })).toBe(0);
  });

  test("272k window with 128k maxTokens keeps more than 144k input capacity", () => {
    const budget = planDcpBudget({
      repoProjectedTokens: 160_000,
      contextWindow: 272_000,
      reservedOutputTokens: reservedOutputTokensForModel({ maxTokens: 128_000 }),
      maxContextPercent: 0.9,
      hardContextPercent: 0.95,
    });
    expect(budget.inputCapacityTokens).toBe(272_000 - 36_864);
    expect(budget.capacityExceeded).toBe(false);
  });
});
