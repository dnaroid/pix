import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { PiUiExtendApp } from "../src/app/app.js";

const testsDir = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(join(testsDir, "../src/app/app.ts"), "utf8");

describe("TUI startup critical path", () => {
  it("does not await the draft model catalog before restoring startup tabs", () => {
    const start = appSource.indexOf("private async loadStartupConfig()");
    const end = appSource.indexOf("\n\t}", start);
    assert.ok(start >= 0 && end > start);
    const startupConfig = appSource.slice(start, end);
    assert.doesNotMatch(startupConfig, /createPixDraftModelCatalog/u);
    assert.doesNotMatch(startupConfig, /this\.(?:ensureDraftModelCatalog|refreshDraftModelCatalog|refreshModelPickerCatalog)\b/u);
    assert.match(startupConfig, /this\.resetDraftModelSelection\(\)/u);
  });

  it("loads the draft catalog lazily from draft-tab activation", () => {
    assert.match(appSource, /ensureDraftModelCatalog: \(\) => this\.ensureDraftModelCatalog\(\)/u);
  });

  it("loads once on draft activation and deduplicates refreshes in flight", async () => {
    const generations: number[] = [];
    const app = Object.assign(Object.create(PiUiExtendApp.prototype) as object, {
      draftModelCatalogGeneration: 0,
      draftModelCatalogLoaded: false,
      refreshDraftModelCatalog: async (generation: number) => {
        generations.push(generation);
      },
    }) as unknown as {
      ensureDraftModelCatalog(refresh?: boolean): void;
      draftModelCatalogLoad: Promise<void> | undefined;
      draftModelCatalogLoaded: boolean;
    };

    app.ensureDraftModelCatalog();
    app.ensureDraftModelCatalog();
    app.ensureDraftModelCatalog(true);
    assert.deepEqual(generations, [1]);
    await app.draftModelCatalogLoad;

    app.draftModelCatalogLoaded = true;
    app.ensureDraftModelCatalog();
    assert.deepEqual(generations, [1]);
    app.ensureDraftModelCatalog(true);
    app.ensureDraftModelCatalog(true);
    assert.deepEqual(generations, [1, 2]);
    await app.draftModelCatalogLoad;
  });
});
