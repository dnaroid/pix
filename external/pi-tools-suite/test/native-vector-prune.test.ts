import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { indexNative, searchNative } from "../src/project-search/native-engine.mjs";
import { scanProject } from "../src/project-search/native-scan.mjs";
import { openStore, publish, queryStore, snapshot } from "../src/project-search/native-store.mjs";
import { documentInput } from "../src/project-search/native-vector-prune.mjs";
import { openVectorStore } from "../src/project-search/native-vector-store.mjs";
import { removeDirsWithRetry } from "./support/fs-retry.js";
import { enableSearchSources } from "./support/search-sources.js";

const artifacts = fileURLToPath(new URL("../../../.pi/artifacts/", import.meta.url));
const roots: string[] = [];
const originalHome = process.env.HOME;

async function fixture() {
  await mkdir(artifacts, { recursive: true });
  const home = await mkdtemp(join(artifacts, "native-vector-prune-"));
  roots.push(home);
  process.env.HOME = home; // No semantic configuration: these tests never reach a provider.
  const root = join(home, "project");
  await mkdir(root);
  enableSearchSources(root);
  return root;
}
async function putVectors(root: string, identity: string, digests: string[], dimension = 3) {
  const vectors = await openVectorStore(root);
  try {
    const token = vectors.acquire(identity)!;
    vectors.put(identity, token, digests.map(digest => ({ digest, vector: Array(dimension).fill(1) })), dimension);
    vectors.release(identity, token);
  } finally { vectors.close(); }
}
const staleDigests = (count: number) => Array.from({ length: count }, (_, i) => i.toString(16).padStart(64, "0"));
const vectorCount = (db: any) => db.prepare("SELECT COUNT(*) AS n FROM vectors").get().n;
const pages = (db: any) => db.prepare("PRAGMA page_count").get().page_count;
const search = (query: string, sources = ["code"]) => ({ query, sources, mode: "lexical" });
function fullStoreError() {
  return Object.assign(new Error("database or disk is full /private/secret"), { code: "ERR_SQLITE_ERROR", errcode: 13 });
}

afterEach(async () => {
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  await removeDirsWithRetry(roots);
});

describe("native vector pruning and full-store recovery", () => {
  test("publication keeps vectors of current chunks and deletes the rest", async () => {
    const root = await fixture();
    await writeFile(join(root, "kept.ts"), "keptNeedle");
    await writeFile(join(root, "edited.ts"), "beforeNeedle");
    await searchNative(root, search("needle"));
    const kept = documentInput("kept.ts", "kept.ts", "keptNeedle").digest;
    const edited = documentInput("edited.ts", "edited.ts", "beforeNeedle").digest;
    await putVectors(root, "model", [kept, edited]);
    await writeFile(join(root, "edited.ts"), "afterNeedle");
    await searchNative(root, search("needle"));
    const store = await openStore(root);
    try {
      expect(store.db.prepare("SELECT digest FROM vectors").all().map((row: any) => row.digest)).toEqual([kept]);
    } finally { store.close(); }
  });

  test("a store at its page limit recovers by pruning before it writes", async () => {
    const root = await fixture();
    await writeFile(join(root, "a.ts"), "beforeNeedle");
    await searchNative(root, search("before"));
    await putVectors(root, "model", staleDigests(60), 1024);
    await writeFile(join(root, "a.ts"), Array.from({ length: 500 }, (_, i) => `afterNeedle line ${i}`).join("\n"));
    const store = await openStore(root);
    try {
      const previous = snapshot(store);
      const scan = await scanProject(root, previous, undefined, undefined, "code");
      store.db.exec(`PRAGMA max_page_count=${pages(store.db)}`);
      expect(publish(store, previous, scan)).toBe(true);
      expect(vectorCount(store.db)).toBe(0);
      expect(queryStore(store, search("after")).hits[0].path).toBe("a.ts");
    } finally { store.close(); }
  });

  test("a full store reports the original SQLite error and keeps its snapshot and vectors", async () => {
    const root = await fixture();
    await writeFile(join(root, "a.ts"), "beforeNeedle");
    await searchNative(root, search("before"));
    await putVectors(root, "model", staleDigests(2));
    await writeFile(join(root, "a.ts"), Array.from({ length: 3000 }, (_, i) => `afterNeedle line ${i}`).join("\n"));
    const store = await openStore(root);
    try {
      const previous = snapshot(store);
      const scan = await scanProject(root, previous, undefined, undefined, "code");
      store.db.exec(`PRAGMA max_page_count=${pages(store.db)}`);
      expect(() => publish(store, previous, scan)).toThrow(/full/);
      expect(snapshot(store).generation).toBe(previous.generation);
      expect(vectorCount(store.db)).toBe(2);
    } finally { store.close(); }
  });

  test("search on a full store returns the previous snapshot as stale and names the cause", async () => {
    const root = await fixture();
    await writeFile(join(root, "a.ts"), "beforeNeedle");
    await searchNative(root, search("before"));
    await writeFile(join(root, "a.ts"), "afterNeedle");
    const dependencies = { publish: () => { throw fullStoreError(); } };
    const result = await searchNative(root, search("before"), dependencies);
    expect(result.hits.map((hit: any) => hit.path)).toEqual(["a.ts"]);
    expect(result.status).toMatchObject({ complete: false, completeForSelection: false, stale: true });
    expect(result.failures).toEqual([expect.objectContaining({ source: "code", code: "SQLITE_FULL" })]);
    expect(result.notices.join(" ")).toContain("256 MiB");
    expect(JSON.stringify(result)).not.toContain("secret");
    const indexed = await indexNative(root, { operation: "index", source: "code" }, dependencies);
    expect(indexed).toMatchObject({ complete: false, message: expect.stringContaining("256 MiB") });
  });

  test("a failed Code source does not hide healthy Knowledge results", async () => {
    const root = await fixture();
    await writeFile(join(root, "a.ts"), "sharedNeedle");
    await writeFile(join(root, "docs.md"), "sharedNeedle");
    await mkdir(join(root, ".pi/search/code.sqlite"), { recursive: true });
    const result = await searchNative(root, search("shared", ["code", "knowledge"]));
    expect(result.hits.map((hit: any) => hit.path)).toEqual(["docs.md"]);
    expect(result.status.generation).toBeGreaterThan(0);
    expect(result.status).toMatchObject({ complete: false, stale: true });
    expect(result.failures.map((failure: any) => failure.source)).toEqual(["code"]);
    expect(result.notices.join(" ")).toContain("Native code search unavailable");
  });
});
