import { describe, expect, it, vi } from "vitest";
import { SYMLINK_CONFIRMATION_REQUIRED, withSymlinkConfirmation } from "./symlink-confirmation";

const linkError = new Error(`${SYMLINK_CONFIRMATION_REQUIRED}: docs is reached through a symbolic link`);

describe("withSymlinkConfirmation", () => {
  it("runs without permission and never asks when no link is involved", async () => {
    const run = vi.fn(async (allow: boolean) => allow);
    const confirm = vi.fn(async () => true);
    expect(await withSymlinkConfirmation(run, confirm)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks once and retries with permission after a link error", async () => {
    const run = vi.fn(async (allow: boolean) => { if (!allow) throw linkError; return "done"; });
    const confirm = vi.fn(async () => true);
    expect(await withSymlinkConfirmation(run, confirm)).toBe("done");
    expect(run.mock.calls).toEqual([[false], [true]]);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("returns null without retrying when the user declines", async () => {
    const run = vi.fn(async () => { throw linkError; });
    expect(await withSymlinkConfirmation(run, async () => false)).toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("rethrows unrelated errors without asking", async () => {
    const confirm = vi.fn(async () => true);
    await expect(withSymlinkConfirmation(async () => { throw new Error("occupied"); }, confirm)).rejects.toThrow("occupied");
    expect(confirm).not.toHaveBeenCalled();
  });
});
