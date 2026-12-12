import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Check } from "typebox/value";
import audioAnalyze, { audioAnalyzeParameters, registerAudioAnalyze } from "../src/audio-analyze/index.js";
import { inspectAudio, measurePcm, resolveAudioFile, wavFromPcm } from "../src/audio-analyze/inspect.js";
import { analyzeSemantics, padSpeechWav, DEFAULT_AUDIO_MODEL, semanticAuthorized, semanticModel, readAudioModelRef } from "../src/audio-analyze/semantic.js";
import { runProcess, waitForConsent } from "../src/audio-analyze/process.mjs";
import { subagentWorkTools } from "../src/async-subagents/core/child-tools.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const fixtures: string[] = [];
const originalEnv = { ...process.env };
afterEach(async () => {
	for (const fixture of fixtures.splice(0)) await rm(fixture, { recursive: true, force: true });
	for (const name of ["HOME", "PIX_AUDIO_ANALYZE_MODEL", "PIX_AUDIO_ANALYZE_ALLOW_UPLOAD", "PI_OFFLINE", "PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION", "MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION"]) {
		if (originalEnv[name] === undefined) delete process.env[name]; else process.env[name] = originalEnv[name];
	}
});
async function fixture() {
	const base = join(root, ".pi/artifacts");
	await mkdir(base, { recursive: true });
	const path = await mkdtemp(join(base, "audio-analyze-test-"));
	fixtures.push(path);
	await mkdir(join(path, ".git"));
	return path;
}
function signal() { return new AbortController().signal; }
function tone(rate = 16000, frames = rate) {
	const pcm = Buffer.alloc(frames * 2);
	for (let i = 0; i < frames; i++) pcm.writeInt16LE(Math.round(16384 * Math.sin(2 * Math.PI * 440 * i / rate)), i * 2);
	return wavFromPcm(pcm, rate, 1);
}
function fakePi() {
	const tools = new Map<string, any>();
	const hooks = new Map<string, Function[]>();
	const pi = {
		registerTool: (tool: any) => tools.set(tool.name, tool),
		on: (name: string, handler: Function) => hooks.set(name, [...(hooks.get(name) ?? []), handler]),
	};
	return { pi: pi as any, tools, hooks };
}
const hasFfmpeg = ["ffmpeg", "ffprobe"].every(name => spawnSync(name, ["-version"], { stdio: "ignore" }).status === 0);
test("default module registers deferred audio only; explicit child selection stays direct", () => {
	delete process.env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION;
	delete process.env.MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION;
	const parent = fakePi();
	audioAnalyze(parent.pi);
	expect([...parent.tools.keys()]).toEqual(["audio_analyze"]);
	expect(parent.tools.get("audio_analyze").exposure).toBe("deferred");
	expect(parent.hooks.has("session_start")).toBe(true);
	expect(audioAnalyzeParameters.type).toBe("object");
	expect(Check(audioAnalyzeParameters, { operation: "inspect", path: "sfx.wav" })).toBe(true);
	process.env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION = "1";
	const child = fakePi(); audioAnalyze(child.pi);
	expect(child.tools.size).toBe(0);
	registerAudioAnalyze(child.pi, true);
	expect(child.tools.get("audio_analyze").exposure).toBe("direct");
	expect(child.hooks.has("session_start")).toBe(false);
	expect(subagentWorkTools(["--tools","read,audio_analyze"]).optional).toEqual(["audio_analyze"]);
});
test("PCM metrics distinguish silence, phase inversion and full-scale samples", async () => {
	const empty = await measurePcm(Buffer.alloc(32000), 16000, 1);
	expect(empty.peakDbfs).toBeNull();
	expect(empty.silenceFraction).toBe(1);
	const stereo = Buffer.alloc(800 * 4);
	for (let i=0;i<800;i++) {
		const v = i % 2 ? 32767 : -32767;
		stereo.writeInt16LE(v,i*4); stereo.writeInt16LE(-v,i*4+2);
	}
	const values = await measurePcm(stereo, 8000, 2);
	expect(values.stereoCorrelation).toBeCloseTo(-1,5);
	expect(values.fullScaleSampleFraction).toBe(.5);
	expect(values.peakDbfs).toBeCloseTo(0,2);
});
test("file scope rejects external symlinks, URLs and nonfiles", async () => {
	const cwd = await fixture(), external = await fixture();
	await writeFile(join(external,"sound.wav"),tone());
	await symlink(join(external,"sound.wav"),join(cwd,"linked.wav"));
	await expect(resolveAudioFile(cwd,"linked.wav")).rejects.toThrow("inside the current project");
	await expect(resolveAudioFile(cwd,"https://example.com/a.wav")).rejects.toThrow("local audio file");
	await expect(resolveAudioFile(cwd,".git")).rejects.toThrow("regular audio file");
});
test.skipIf(!hasFfmpeg)("real FFmpeg waveform, range metrics and cleanup", async () => {
	const cwd = await fixture();
	await writeFile(join(cwd,"tone.wav"),tone());
	const { result, image } = await inspectAudio(cwd,{path:"tone.wav", startSeconds:.25,durationSeconds:.5},signal());
	expect(result.metrics.durationSeconds).toBeCloseTo(.5,3);
	expect(result.metrics.peakDbfs).toBeCloseTo(-6.02,1);
	expect(result.metrics.rmsDbfs).toBeCloseTo(-9.03,1);
	expect(result.semantic.status).toBe("not_requested");
	expect(image.subarray(0,8).toString("hex")).toBe("89504e470d0a1a0a");
	expect(await readdir(dirname(join(cwd,result.spectrogramPath)))).toEqual(["spectrogram.png"]);
	expect(await readFile(join(cwd,result.spectrogramPath))).toEqual(image);
	const paths = await readdir(join(cwd,".pi/artifacts"));
	await writeFile(join(cwd,"invalid.wav"),"not audio");
	await expect(inspectAudio(cwd,{path:"invalid.wav"},signal())).rejects.toThrow();
	await expect(inspectAudio(cwd,{path:"tone.wav"},signal(),async()=>{throw new Error("provider failed");})).rejects.toThrow("provider failed");
	expect(await readdir(join(cwd,".pi/artifacts"))).toEqual(paths);
});
test("cloud is opt-in and sends actual audio with the default inexpensive model", async () => {
	const wav = tone();
	let calls = 0;
	const mock = (async (url: any, init: any) => {
		calls++;
		expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
		expect(init.redirect).toBe("error");
		const body = JSON.parse(init.body);
		expect(body.model).toBe(DEFAULT_AUDIO_MODEL);
		expect(body.provider).toEqual({allow_fallbacks:false,data_collection:"deny"});
		expect(body.messages[1].content[1].input_audio.format).toBe("wav");
		expect(Buffer.from(body.messages[1].content[1].input_audio.data,"base64")).toEqual(wav);
		return Response.json({ model:DEFAULT_AUDIO_MODEL, choices:[{finish_reason:"stop", message:{content:"A steady tone."}}] });
	}) as typeof fetch;
	const deps = {env:{}, fetch:mock, key:async()=>"fake-key"};
	expect(semanticModel({})).toBe(DEFAULT_AUDIO_MODEL);
	expect(semanticAuthorized({})).toBe(false);
	await expect(analyzeSemantics(wav,"tone",signal(),deps)).rejects.toThrow("not enabled");
	await expect(analyzeSemantics(wav,"tone",signal(),{...deps,consent:true,env:{PI_OFFLINE:"1"}})).rejects.toThrow("not enabled");
	expect(calls).toBe(0);
	const result = await analyzeSemantics(wav,"tone",signal(),{...deps,consent:true});
	expect(result.description).toBe("A steady tone.");
	expect(calls).toBe(1);
	await expect(analyzeSemantics(wav,undefined,signal(),{...deps,consent:true,key:async()=>undefined})).rejects.toThrow("credentials unavailable");
	expect(calls).toBe(1);
});
test("transcription uses the same model with a verbatim instruction, no speech invented", async () => {
	const result = await analyzeSemantics(tone(),undefined,signal(),{
		env:{PIX_AUDIO_ANALYZE_ALLOW_UPLOAD:"1"},transcribe:true,language:"ru",key:async()=>"fake",
		fetch:(async (_url:any,init:any)=>{
			const body = JSON.parse(init.body);
			expect(body.messages[0].content).toContain("Transcribe only the audible speech verbatim");
			expect(body.messages[1].content[0].text).toContain("ru");
			expect(Buffer.from(body.messages[1].content[1].input_audio.data,"base64")).toEqual(padSpeechWav(tone()));
			return Response.json({choices:[{finish_reason:"stop",message:{content:"[No speech]"}}]});
		}) as typeof fetch,
	});
	expect(result.description).toBe("[No speech]");
});
test("provider rejects partial and failed results", async () => {
	const deps={env:{PIX_AUDIO_ANALYZE_ALLOW_UPLOAD:"1"},key:async()=>"fake"};
	for (const response of [
		new Response("private raw error", {status:429}),
		Response.json({choices:[{finish_reason:"length",message:{content:"partial"}}]}),
		Response.json({error:{message:"secret"}}),
	]) {
		await expect(analyzeSemantics(tone(),undefined,signal(),{...deps,fetch:(async()=>response) as typeof fetch})).rejects.toThrow(/Audio model/);
	}
});
test("cancellation prevents late consent and waits for subprocess close", async () => {
	const owner = new AbortController();
	let approve!: (value:boolean)=>void;
	const pending = waitForConsent(new Promise<boolean>(resolve=>{approve=resolve;}),owner.signal);
	owner.abort();
	await expect(pending).rejects.toThrow("cancelled");
	approve(true);
	const childOwner = new AbortController();
	const child = runProcess(process.execPath,["-e","setInterval(()=>{},1000)"],{signal:childOwner.signal});
	childOwner.abort();
	await expect(child).rejects.toThrow("cancelled");
});
test("headless and declined upload never start decoding; late dialog cannot revive a switched session", async () => {
	delete process.env.PIX_AUDIO_ANALYZE_ALLOW_UPLOAD;
	delete process.env.PI_OFFLINE;
	const cwd = await fixture();
	await writeFile(join(cwd,"audio.wav"),tone());
	const parent = fakePi(); registerAudioAnalyze(parent.pi);
	const tool = parent.tools.get("audio_analyze");
	const req = {operation:"semantic",path:"audio.wav"};
	const ctx = {cwd,hasUI:false,ui:{confirm:()=>{throw new Error("unexpected dialog");}}};
	await expect(tool.execute("x",req,undefined,undefined,ctx)).rejects.toThrow("user consent");
	await expect(tool.execute("x",req,undefined,undefined,{...ctx,hasUI:true,ui:{confirm:async()=>false}})).rejects.toThrow("declined");
	let entered!:()=>void, approve!:(value:boolean)=>void;
	const ready = new Promise<void>(r=>{entered=r;});
	const outcome = tool.execute("x",req,undefined,undefined,{...ctx,hasUI:true,ui:{confirm:()=>{entered(); return new Promise<boolean>(r=>{approve=r;});}}});
	const rejection = outcome.then(() => null, (error: Error) => error);
	await ready;
	for(const h of parent.hooks.get("session_before_switch") ?? []) h();
	expect((await rejection)?.message).toContain("cancelled");
	approve(true);
	await new Promise(resolve=>setImmediate(resolve));
	expect((await readdir(cwd)).sort()).toEqual([".git", "audio.wav"]);
});

test("dependency preflight checks both executables and escalates without installing", async () => {
	const { checkFfmpeg, requireFfmpeg } = await import("../src/audio-analyze/prerequisites.js");
	const commands: string[][] = [];
	const run = async (command: string, args: string[]) => {
		commands.push([command,...args]);
		if(command === "ffprobe") throw new Error("not found");
		return "ffmpeg version fixture";
	};
	const checked = await checkFfmpeg(signal(),run,"darwin");
	expect(checked).toEqual({ffmpeg:true,ffprobe:false,ready:false,installCommand:"brew install ffmpeg"});
	await expect(requireFfmpeg(signal(),{run,platform:"darwin"})).rejects.toThrow("NEEDS_USER");
	expect(commands.every(args=>args[1]==="-version")).toBe(true);
});

test("approved Homebrew install rechecks actual binaries; decline and Linux never install", async () => {
	const { requireFfmpeg } = await import("../src/audio-analyze/prerequisites.js");
	let installed = false, installs = 0, prompts = 0;
	const run = async (command:string,args:string[]) => {
		if(command==="brew" && args[0]==="--version") return "Homebrew fixture";
		if(command==="brew" && args[0]==="install") { installed=true; installs++; return ""; }
		if(installed) return command+" version fixture";
		throw new Error("missing");
	};
	await expect(requireFfmpeg(signal(),{run,platform:"linux",confirm:async()=>{prompts++;return true;}})).rejects.toThrow("NEEDS_USER");
	expect(prompts).toBe(0);
	await expect(requireFfmpeg(signal(),{run,platform:"darwin",confirm:async()=>false})).rejects.toThrow("declined");
	expect(installs).toBe(0);
	await requireFfmpeg(signal(),{run,platform:"darwin",confirm:async()=>true});
	expect(installs).toBe(1);
	await requireFfmpeg(signal(),{run,platform:"darwin",confirm:async()=>{throw new Error("unnecessary prompt");}});
	expect(installs).toBe(1);
});


test("speech padding preserves PCM and WAV format, adds exactly two seconds of silence", () => {
	const source = tone(22050);
	const padded = padSpeechWav(source);
	expect(padded.readUInt32LE(24)).toBe(22050);
	expect(padded.readUInt32LE(40)).toBe(3*22050*2);
	expect(padded.subarray(44,44+22050)).toEqual(Buffer.alloc(22050));
	expect(padded.subarray(44+22050,44+22050*3)).toEqual(source.subarray(44));
	expect(padded.subarray(44+22050*3)).toEqual(Buffer.alloc(22050*3));
	expect(() => padSpeechWav(Buffer.alloc(44))).toThrow("canonical PCM16 WAV");
});
test("semantic prompt treats the target as a hypothesis and supplies measured silence", async () => {
	const wav=tone();
	const metrics=await measurePcm(wav.subarray(44),16000,1);
	await analyzeSemantics(wav,"metal scrape",signal(),{
		env:{PIX_AUDIO_ANALYZE_ALLOW_UPLOAD:"1"},metrics,key:async()=>"fake",
		fetch:(async (_url:any,init:any)=>{
			const body=JSON.parse(init.body);
			expect(body.messages[0].content).toContain("target as a hypothesis");
			expect(body.messages[1].content[0].text).toContain("Measured duration: 1.000 s");
			expect(body.messages[1].content[0].text).toContain("0.0% of 20 ms windows");
			expect(body.messages[1].content[0].text).toContain("not a label or fact");
			return Response.json({choices:[{finish_reason:"stop",message:{content:"A tone, source unclear."}}]});
		}) as typeof fetch,
	});
});

test("wizard model changes are read from user-global config at each status call and selected for requests", async () => {
	const home=await fixture();
	process.env.HOME=home;
	const dir=join(home,".config","pi");
	await mkdir(dir,{recursive:true});
	const path=join(dir,"pi-tools-suite.jsonc");
	const selected="openrouter/google/gemini-2.5-flash";
	await writeFile(path,JSON.stringify({audioAnalyzeModel:selected}));
	expect(await readAudioModelRef()).toBe(selected);
	expect(semanticModel({PIX_AUDIO_ANALYZE_MODEL:"google/gemini-2.5-flash-lite"},selected)).toBe("google/gemini-2.5-flash");
	expect(semanticModel({},"google/gemini-2.5-flash")).toBeUndefined();
	expect(semanticAuthorized({},false,selected)).toBe(false);
	const p=fakePi();registerAudioAnalyze(p.pi);
	const status=async()=>JSON.parse((await p.tools.get("audio_analyze").execute("x",{operation:"status"},undefined,undefined,{cwd:home,hasUI:false})).content[0].text);
	expect((await status()).model).toBe("google/gemini-2.5-flash");
	const result=await analyzeSemantics(tone(),undefined,signal(),{
		env:{PIX_AUDIO_ANALYZE_ALLOW_UPLOAD:"1"},configuredModel:await readAudioModelRef(),key:async()=>"fake",
		fetch:(async (_url:any,init:any)=>{
			expect(JSON.parse(init.body).model).toBe("google/gemini-2.5-flash");
			return Response.json({choices:[{finish_reason:"stop",message:{content:"A tone."}}]});
		}) as typeof fetch,
	});
	expect(result.model).toBe("google/gemini-2.5-flash");
	await writeFile(path,"{}");
	delete process.env.PIX_AUDIO_ANALYZE_MODEL;
	expect((await status()).model).toBe(DEFAULT_AUDIO_MODEL);
});
