import { afterEach, describe, expect, it, vi } from "vitest";
import { FileLinkValidationCache, forgetFileLinks, rememberFileLinks } from "./file-link-validation-cache";

describe("remembered file links", () => {
  afterEach(() => vi.useRealTimers());

  it("reuses found files in a new view but always rechecks missing ones", async () => {
    const validator = vi.fn(async (path: string) => path === "folder" ? "directory" as const : path === "a.ts");
    rememberFileLinks(validator, () => "/one");
    const first = new FileLinkValidationCache();
    for (const path of ["a.ts", "folder", "missing.ts"]) await first.validate("project", path, validator);
    const second = new FileLinkValidationCache();
    expect(second.peek("project", "a.ts", validator)).toBe(true);
    expect(second.peek("project", "folder", validator)).toBe("directory");
    expect(second.peek("project", "missing.ts", validator)).toBeUndefined();
  });

  it("forgets on expiry, workspace change and explicit reset", async () => {
    vi.useFakeTimers();
    let workspace = "/one";
    const validator = vi.fn(async () => true);
    rememberFileLinks(validator, () => workspace);
    const load = () => new FileLinkValidationCache().validate("project", "a.ts", validator);
    const remembered = () => new FileLinkValidationCache().peek("project", "a.ts", validator);
    await load();
    expect(remembered()).toBe(true);
    vi.advanceTimersByTime(2 * 60_000);
    expect(remembered()).toBeUndefined();
    await load();
    workspace = "/two";
    expect(remembered()).toBeUndefined();
    await load();
    forgetFileLinks(validator);
    expect(remembered()).toBeUndefined();
  });

  it("does not let a check started before a reset refill the memory", async () => {
    let finish!: (exists: boolean) => void;
    const validator = () => new Promise<boolean>((resolve) => { finish = resolve; });
    rememberFileLinks(validator, () => "/one");
    const pending = new FileLinkValidationCache().validate("project", "a.ts", validator);
    await Promise.resolve();
    forgetFileLinks(validator);
    finish(true);
    await pending;
    expect(new FileLinkValidationCache().peek("project", "a.ts", validator)).toBeUndefined();
  });
});

describe("FileLinkValidationCache", () => {
  it("retains directory metadata across streamed candidate replacement", async () => {
    const cache = new FileLinkValidationCache();
    const validator = vi.fn(async () => "directory" as const);
    await expect(cache.validate("project", "folder.ts", validator)).resolves.toBe("directory");
    expect(cache.peek("project", "folder.ts", validator)).toBe("directory");
    expect(cache.validate("project", "folder.ts", validator)).toBe("directory");
    expect(validator).toHaveBeenCalledTimes(1);
  });
  it("shares in-flight checks and retains resolved true and false results", async () => {
    const cache = new FileLinkValidationCache();
    const validator = vi.fn(async () => true);

    const first = cache.validate("project", "README.md", validator);
    const second = cache.validate("project", "README.md", validator);

    expect(first).toBe(second);
    await expect(first).resolves.toBe(true);
    await Promise.resolve();
    expect(cache.peek("project", "README.md", validator)).toBe(true);
    expect(cache.validate("project", "README.md", validator)).toBe(true);
    expect(validator).toHaveBeenCalledTimes(1);

    const missing = vi.fn(async () => false);
    await expect(cache.validate("local", "~/missing.md", missing)).resolves.toBe(false);
    await Promise.resolve();
    expect(cache.validate("local", "~/missing.md", missing)).toBe(false);
    expect(missing).toHaveBeenCalledTimes(1);
  });

  it("does not share results across validator identities or file scopes", async () => {
    const cache = new FileLinkValidationCache();
    const firstValidator = vi.fn(async () => true);
    const secondValidator = vi.fn(async () => false);

    await cache.validate("project", "README.md", firstValidator);
    await cache.validate("project", "README.md", secondValidator);
    await cache.validate("local", "README.md", firstValidator);

    expect(firstValidator).toHaveBeenCalledTimes(2);
    expect(secondValidator).toHaveBeenCalledTimes(1);
  });

  it("forgets failed checks so a later render can retry", async () => {
    const cache = new FileLinkValidationCache();
    const validator = vi.fn()
      .mockRejectedValueOnce(new Error("temporary filesystem error"))
      .mockResolvedValueOnce(true);

    await expect(cache.validate("project", "README.md", validator)).rejects.toThrow("temporary filesystem error");
    await Promise.resolve();
    await expect(cache.validate("project", "README.md", validator)).resolves.toBe(true);

    expect(validator).toHaveBeenCalledTimes(2);
  });
});
