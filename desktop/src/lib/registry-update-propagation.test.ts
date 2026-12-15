import { describe, expect, it, vi } from "vitest";
import type { RegistryPropagationReport } from "../../../acp/src/acp/registry-propagation-contract";
import { RegistryUpdatePropagator, summarizeRegistryPropagation } from "./registry-update-propagation";

const empty: RegistryPropagationReport = { updated: [], conflicts: [], failures: [], unavailable: [] };

describe("summarizeRegistryPropagation", () => {
  it("is silent when nothing changed", () => {
    expect(summarizeRegistryPropagation({ ...empty, unavailable: ["/gone"] })).toBeUndefined();
  });

  it("groups updates per resource and warns about skipped copies", () => {
    const summary = summarizeRegistryPropagation({
      ...empty,
      updated: [
        { project: "/p/a", type: "skill", name: "pdf" },
        { project: "/p/b", type: "skill", name: "pdf" },
      ],
      conflicts: [{ project: "/p/c", type: "skill", name: "pdf", reason: "local-changes" }],
    });
    expect(summary?.level).toBe("warning");
    expect(summary?.message).toBe("Registry updated skill pdf → 2 projects; 1 skipped.");
    expect(summary?.detail).toContain("Updated skill pdf: a, b");
    expect(summary?.detail).toContain("Skipped skill pdf in c: local changes, needs Merge");
  });
});

describe("RegistryUpdatePropagator", () => {
  it("serializes runs and coalesces requests made during a run", async () => {
    let finish!: () => void;
    const run = vi.fn()
      .mockImplementationOnce(() => new Promise<RegistryPropagationReport>((resolve) => { finish = () => resolve(empty); }))
      .mockResolvedValue(empty);
    const onReport = vi.fn();
    const propagator = new RegistryUpdatePropagator({ run, onReport, onError: vi.fn() });
    propagator.request([{ type: "skill", name: "a" }]);
    propagator.request([{ type: "skill", name: "b" }]);
    propagator.request([{ type: "agent", name: "c" }]);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(run.mock.calls[1]![0]).toEqual([{ type: "skill", name: "b" }, { type: "agent", name: "c" }]);
    await vi.waitFor(() => expect(onReport).toHaveBeenCalledTimes(2));
  });

  it("drops results after destroy", async () => {
    let finish!: () => void;
    const run = vi.fn(() => new Promise<RegistryPropagationReport>((resolve) => { finish = () => resolve(empty); }));
    const onReport = vi.fn();
    const propagator = new RegistryUpdatePropagator({ run, onReport, onError: vi.fn() });
    propagator.request();
    propagator.destroy();
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(onReport).not.toHaveBeenCalled();
  });
});
