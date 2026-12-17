import assert from "node:assert/strict";
import { test } from "node:test";

import { applyRolesToPixConfig, applyRolesToSuiteConfig, applyRolesToDesktopConfig, MODEL_SLOTS as ACP_SLOTS, suggestRoles } from "../acp/src/acp/model-setup.js";
import { applyModelRolesToPixConfig, applyModelRolesToSuiteConfig, applyModelRolesToDesktopConfig, MODEL_SLOTS, suggestModelRoles } from "../src/setup/model-profile.js";

// acp cannot import root src, so the writers are duplicated; this keeps them identical.
const roles = { main: "p/a", fast: "p/b", strong: "p/c" };
const models = [
	{ provider: "p1", id: "alpha-flash" },
	{ provider: "p1", id: "alpha", costOutput: 3 },
	{ provider: "p1", id: "alpha-pro", reasoning: true },
	{ provider: "p2", id: "beta-mini", contextWindow: 1000 },
];
const sources = ["", "{\n  // keep\n  \"x\": 1\n}\n"];

test("acp and root pix config writers agree", () => {
	for (const s of sources) assert.equal(applyRolesToPixConfig(s, roles), applyModelRolesToPixConfig(s, roles));
});

test("acp and root suite config writers agree", () => {
	for (const s of sources) assert.equal(applyRolesToSuiteConfig(s, roles), applyModelRolesToSuiteConfig(s, roles));
});

test("retired worker settings are ignored and preserved", () => {
	const overrides = { "supervisor-simple:thinking": "", "supervisor-standard": "p/selected", "supervisor-standard:thinking": "off" };
	const source = '{"supervisor":{"workerModels":{"simple":{"modelRef":"p/old","thinking":"high"}}}}';
	const output = applyRolesToDesktopConfig(source, roles, overrides);
	assert.equal(output, applyModelRolesToDesktopConfig(source, roles, overrides));
	assert.deepEqual(JSON.parse(output).supervisor, JSON.parse(source).supervisor);
	const commented = source.replace('{', '{ // keep archive\n"other": 123,');
	const edited = applyRolesToDesktopConfig(commented, roles, { "knowledge-judge-desktop": "p/new" });
	assert.equal(edited, applyModelRolesToDesktopConfig(commented, roles, { "knowledge-judge-desktop": "p/new" }));
	assert.match(edited, /\/\/ keep archive/);
	assert.match(edited, /p\/new/);
	const parsed = JSON.parse(edited.replace("// keep archive", ""));
	assert.equal(parsed.other, 123);
	assert.deepEqual(parsed.supervisor, JSON.parse(source).supervisor);
	assert.ok(!MODEL_SLOTS.some(slot => slot.id.startsWith("supervisor-")));
	assert.equal(JSON.parse(applyRolesToPixConfig("", roles, overrides)).supervisor, undefined);
});

test("acp and root role suggestions agree", () => {
	assert.deepEqual(suggestRoles(models), suggestModelRoles(models));
});

test("both wizards expose identical judge slots and preserve independent config fields", () => {
	assert.deepEqual(ACP_SLOTS, MODEL_SLOTS);
	const source = '{ // Keep reports and search separate\n"knowledgeCheck":{"modelRef":"old/judge","thinking":"high","reportLanguage":"ru"},"search":{"ragModelRef":"p/rag","ragThinking":"max"}}';
	for (const overrides of [{}, { "knowledge-judge": "p/judge", "knowledge-judge:thinking": "low" },
		{ "knowledge-judge-desktop": "p/override", "knowledge-judge-desktop:thinking": "off" },
		{ "knowledge-judge-desktop": "", "knowledge-judge-desktop:thinking": "" },
		{ "knowledge-judge:thinking": "", "knowledge-judge-desktop:thinking": "high" }]) {
		assert.equal(applyRolesToSuiteConfig(source, roles, overrides), applyModelRolesToSuiteConfig(source, roles, overrides));
		assert.equal(applyRolesToPixConfig(source, roles, overrides), applyModelRolesToPixConfig(source, roles, overrides));
		assert.equal(applyRolesToDesktopConfig(source, roles, overrides), applyModelRolesToDesktopConfig(source, roles, overrides));
	}
});

test("writers agree with slot overrides, optional fallbacks and search", async () => {
	const { applySearchToSuiteConfig } = await import("../acp/src/acp/model-setup.js");
	const { applySearchToSuiteConfig: rootSearch } = await import("../src/setup/model-profile.js");
	const overrides = { autocomplete: "p/z", "autocomplete-fallback": "p/f", "agent-research": "p/y", lookup: "p/v", "lookup-fallback": "p/w" };
	const full = "{\n  \"autocomplete\": {},\n  \"modelRouting\": { \"tiers\": [{ \"id\": \"simple\" }] }\n}\n";
	for (const s of [...sources, full]) {
		assert.equal(applyRolesToPixConfig(s, roles, overrides), applyModelRolesToPixConfig(s, roles, overrides));
		assert.equal(applyRolesToSuiteConfig(s, roles, overrides), applyModelRolesToSuiteConfig(s, roles, overrides));
	}
	const search = { provider: "ollama" as const, model: "emb", vectorSize: 768, reranker: "r/x" };
	assert.equal(applySearchToSuiteConfig("", search), rootSearch("", search));
});

test("audio model is an optional OpenRouter-only slot, independent of roles", () => {
	const slot = MODEL_SLOTS.find(s => s.id === "audio-analysis")!;
	assert.equal(slot.file, "suite");
	assert.equal(slot.group, "Audio");
	assert.equal(slot.audio, true);
	assert.equal(slot.openrouter, true);
	assert.equal(slot.optional, true);
	const source = '{\n // keep unrelated config\n "extra":true,\n "audioAnalyzeModel":"openrouter/google/gemini-2.5-flash" }';
	for (const overrides of [{}, {"audio-analysis":"openrouter/google/gemini-2.5-flash-lite"}, {"audio-analysis":""}]) {
		const a = applyRolesToSuiteConfig(source, roles, overrides);
		assert.equal(a, applyModelRolesToSuiteConfig(source, roles, overrides));
		assert.match(a,/keep unrelated config/);
		assert.equal(JSON.parse(applyRolesToPixConfig("", roles, overrides)).audioAnalyzeModel, undefined);
		assert.equal(JSON.parse(applyRolesToDesktopConfig("", roles, overrides)).audioAnalyzeModel, undefined);
	}
	assert.match(applyModelRolesToSuiteConfig(source, roles), /openrouter\/google\/gemini-2.5-flash"/);
	assert.throws(() => applyRolesToSuiteConfig(source,roles,{"audio-analysis":"google/gemini-2.5-flash"}));
});
test("mirrored audio capability catalogs accept audio-to-text only", async () => {
	const root = await import("../src/setup/audio-model-catalog.js");
	const acp = await import("../acp/src/acp/audio-model-catalog.js");
	const model = (id: string, input: string[], output: string[]) => ({id,architecture:{input_modalities:input,output_modalities:output}});
	const fixture = {data:[model("google/gemini-2.5-flash",["text","audio"],["text"]),model("x/text",["text"],["text"]),model("x/speech",["audio"],["audio"]),model("x/batch:batch",["audio"],["text"]),model("openrouter/auto-beta",["audio"],["text"])]};
	for(const impl of [root,acp]) {
		assert.deepEqual([...impl.audioRefsFromCatalog(fixture)],["openrouter/google/gemini-2.5-flash"]);
		let calls=0;
		const mock = (async (_url: unknown, init?: RequestInit) => { calls++; assert.equal(init?.headers, undefined); return Response.json(fixture); }) as typeof fetch;
		assert.deepEqual([...await impl.listAudioModelRefs(mock,{})],["openrouter/google/gemini-2.5-flash"]);
		assert.deepEqual([...await impl.listAudioModelRefs(mock,{PI_OFFLINE:"1"})],[impl.DEFAULT_AUDIO_MODEL_REF]);
		assert.equal(calls,1);
	}
});
