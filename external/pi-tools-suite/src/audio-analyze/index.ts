import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { inspectAudio, makeWork, resolveAudioFile, type AudioMetrics } from "./inspect.js";
import { analyzeSemantics, semanticAuthorized, semanticModel, readAudioModelRef } from "./semantic.js";
import { runProcess, waitForConsent } from "./process.mjs";
import { suiteDiagnostics } from "../lib/suite-diagnostics.js";
import { preservesToolSelection } from "../lib/tool-search-exposure.js";
import toolSearch from "../tool-search/index.js";
import { checkFfmpeg, requireFfmpeg } from "./prerequisites.js";

const fileParams = {
	path: Type.String({ minLength: 1, maxLength: 4096 }),
	startSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
	durationSeconds: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 120 })),
	audioTrack: Type.Optional(Type.Integer({ minimum: 0, maximum: 255 })),
};
const language = Type.Optional(Type.String({ minLength: 2, maxLength: 64 }));
const requestSchema = Type.Union([
	Type.Object({ operation: Type.Literal("status") }, { additionalProperties: false }),
	Type.Object({ operation: Type.Literal("inspect"), ...fileParams }, { additionalProperties: false }),
	Type.Object({ operation: Type.Literal("semantic"), ...fileParams,
		expected: Type.Optional(Type.String({ maxLength: 2000 })) }, { additionalProperties: false }),
	Type.Object({ operation: Type.Literal("transcribe"), ...fileParams, language }, { additionalProperties: false }),
	Type.Object({ operation: Type.Literal("microphone"), seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })), language }, { additionalProperties: false }),
]);
export const audioAnalyzeParameters = Type.Object({
	operation: Type.Union(["status","inspect","semantic","transcribe","microphone"].map(value => Type.Literal(value))),
	path: Type.Optional(fileParams.path),
	startSeconds: fileParams.startSeconds,
	durationSeconds: fileParams.durationSeconds,
	audioTrack: fileParams.audioTrack,
	expected: Type.Optional(Type.String({ maxLength: 2000, description: "Desired sound and evaluation criteria (semantic only)." })),
	language,
	seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 30, description: "Microphone duration only." })),
}, { additionalProperties: false });

function textResult(data: unknown) {
	return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }], details: {} };
}

export function registerAudioAnalyze(pi: ExtensionAPI, explicitChild = false, workspaceRoot?: string): void {
	// A trusted standalone host supplies its exact selected workspace, not a parent Git root.
	const headless = workspaceRoot !== undefined;
	let active: AbortController | undefined;
	let done: Promise<void> | undefined;
	let closed = false;
	pi.on("session_before_switch", () => { active?.abort(); });
	pi.on("session_shutdown", async (_event, ctx) => {
		closed = true;
		active?.abort();
		const pending = done;
		if (!pending) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const clean = await Promise.race([pending.then(() => true), new Promise<boolean>(resolve => {
				timer = setTimeout(() => resolve(false), 3000);
			})]);
			if (!clean) suiteDiagnostics.report("warn", "audio-analyze", "shutdown-cleanup-timeout", ctx.cwd, {}, ctx);
		} finally { clearTimeout(timer); }
	});
	pi.registerTool({
		name: "audio_analyze", label: "Audio Analyze",
		exposure: explicitChild ? "direct" : "deferred",
		description: (headless ? "Headless Code: status checks dependencies and model, inspect analyzes a selected workspace file locally and returns metrics plus spectrogram (120s). semantic describes sounds; transcribe returns speech (30s each). Cloud modes require a user-owned PIX_AUDIO_ANALYZE_ALLOW_UPLOAD=1 grant and OpenRouter credentials. Missing FFmpeg/FFprobe returns NEEDS_USER; no microphone capture, no interactive installation." : "Inspect audio/video sound tracks, sound effects and game recordings. inspect: local waveform, spectrogram, PCM metrics (120s). semantic: describe actual audio and compare with expected sound using the configured audio model via OpenRouter (30s). transcribe: verbatim speech in its original language (30s). microphone: macOS default audio input only with interactive confirmation, then cloud transcription (1–30s). status: prerequisites. Local project file only. Cloud modes send audio to the selected provider and can incur charges; require user consent or user environment opt-in. No system capture. Missing FFmpeg/FFprobe triggers a user-approved installation or a NEEDS_USER dependency blocker."),
		parameters: headless ? Type.Object({
			operation: Type.Union(["status","inspect","semantic","transcribe"].map(value => Type.Literal(value))),
			path: Type.Optional(fileParams.path),
			startSeconds: fileParams.startSeconds,
			durationSeconds: fileParams.durationSeconds,
			audioTrack: fileParams.audioTrack,
			expected: Type.Optional(Type.String({ maxLength: 2000, description: "Desired sound and evaluation criteria (semantic only)." })),
			language,
		}, { additionalProperties: false }) : audioAnalyzeParameters,
		async execute(_id, params, signal, update, ctx) {
			if (headless && params.operation === "microphone") throw new Error("Microphone is unavailable in headless mode.");
			if (!Check(requestSchema, params)) throw new Error("Invalid audio_analyze request.");
			if (closed) throw new Error("Audio session is closed.");
			if (active) throw new Error("Audio analysis is busy in this session.");
			const owner = new AbortController();
			let finish!: () => void;
			done = new Promise<void>(resolve => { finish = resolve; });
			active = owner;
			const abort = () => owner.abort();
			signal?.addEventListener("abort", abort, { once: true });
			if (signal?.aborted) abort();
			const progress = (text: string) => update?.({ content: [{ type: "text" as const, text }], details: {} });
			let captureDir: string | undefined;
			try {
				owner.signal.throwIfAborted();
				if (params.operation === "status") {
					const prerequisites = await checkFfmpeg(owner.signal);
					const configuredModel = await readAudioModelRef();
					return textResult({ ...prerequisites, model: semanticModel(process.env, configuredModel) ?? null, unattendedCloudAllowed: semanticAuthorized(process.env, false, configuredModel),
						microphone: process.platform === "darwin" && ctx.hasUI && !explicitChild,
						notes: ["Missing dependencies require user-approved installation; status never installs anything.", "Cloud modes need user authorization and OpenRouter credentials."] });
				}
				const cloud = params.operation !== "inspect";
				const captureSeconds = "seconds" in params && typeof params.seconds === "number" ? params.seconds : 30;
				const env = { ...process.env };
				const configuredModel = cloud ? await readAudioModelRef() : undefined;
				const sourcePath = params.operation === "microphone" ? undefined : await resolveAudioFile(ctx.cwd, params.path!, workspaceRoot);
				let consent = false;
				if (params.operation === "microphone" && (explicitChild || process.platform !== "darwin" || !ctx.hasUI))
					throw new Error("Microphone requires an interactive macOS parent session.");
				if (cloud && !semanticAuthorized(env, true, configuredModel)) throw new Error("Cloud audio analysis is unavailable in offline mode or with an invalid model.");
				// Microphone always needs live confirmation; unattended file uploads
				// require a user-owned environment grant.
				if (cloud && (params.operation === "microphone" || !semanticAuthorized(env, false, configuredModel))) {
					if (!ctx.hasUI || explicitChild) throw new Error("Cloud audio requires user consent; for unattended files set PIX_AUDIO_ANALYZE_ALLOW_UPLOAD=1 in the user environment.");
					const source = params.operation === "microphone"
						? `Record the default audio input for ${captureSeconds}s. Check that the selected input is a microphone, not loopback.`
						: `Send an audio excerpt (at most 30 seconds) from ${params.path}.`;
					consent = await waitForConsent(ctx.ui.confirm("Allow cloud audio analysis?",
						`${source} Audio will be sent to OpenRouter / ${semanticModel(env, configuredModel)} and charges may apply. Stop cancels local work but cannot retract an already sent request.`,
						{ signal: owner.signal }), owner.signal);
					owner.signal.throwIfAborted();
					if (!consent) throw new Error("Audio upload declined.");
				}
				await requireFfmpeg(owner.signal, {
					confirm: ctx.hasUI && !explicitChild ? (title, message) => ctx.ui.confirm(title, message, { signal: owner.signal }) : undefined,
					progress,
				});
				const transcribe = params.operation === "transcribe" || params.operation === "microphone";
				const language = transcribe && "language" in params ? params.language : undefined;
				const expected = params.operation === "semantic" ? params.expected : undefined;
				const semantic = cloud ? (wav: Buffer, abortSignal: AbortSignal, metrics: AudioMetrics) =>
					analyzeSemantics(wav, expected, abortSignal, { env, consent, transcribe, language, metrics, configuredModel }) : undefined;
				let options;
				if (params.operation === "microphone") {
					captureDir = await makeWork(ctx.cwd);
					const path = join(captureDir, "microphone.wav");
					const seconds = captureSeconds;
					progress("Recording the default audio input; Stop cancels.");
					await runProcess("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-f", "avfoundation", "-i", ":default",
						"-t", String(seconds), "-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", "-y", path],
						{ signal: owner.signal, timeout: (seconds + 30) * 1000 });
					options = { path, durationSeconds: seconds };
				} else {
					options = { path: sourcePath!, startSeconds: params.startSeconds, durationSeconds: params.durationSeconds, audioTrack: params.audioTrack };
				}
				owner.signal.throwIfAborted();
				progress(cloud ? "Inspecting local audio and requesting the configured audio model." : "Inspecting audio locally.");
				const { result, image } = await inspectAudio(ctx.cwd, options, owner.signal, semantic, workspaceRoot);
				owner.signal.throwIfAborted();
				const output = { ...result, operation: params.operation,
					...(transcribe && "description" in result.semantic ? { transcript: result.semantic.description } : {}) };
				// Text-only models still get the numerical metrics and a local image path.
				if (headless && image.length > 2.5 * 1024 * 1024) output.notes.push("Spectrogram exceeds the inline MCP image budget; read the saved PNG separately.");
				const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
					{ type: "text", text: JSON.stringify(output, null, 2) },
				];
				if ((!headless || image.length <= 2.5 * 1024 * 1024) && ctx.model?.input?.includes("image")) content.push({ type: "image", data: image.toString("base64"), mimeType: "image/png" });
				return { content, details: { operation: params.operation, spectrogramPath: result.spectrogramPath } };
			} catch (error) {
				suiteDiagnostics.report(owner.signal.aborted ? "debug" : "warn", "audio-analyze", "operation-failed", ctx.cwd, {}, ctx);
				throw error;
			} finally {
				try { if (captureDir) await rm(captureDir, { recursive: true, force: true }); }
				finally {
					signal?.removeEventListener("abort", abort);
					if (active === owner) { active = undefined; done = undefined; }
					finish();
				}
			}
		},
	});
}

export default function audioAnalyze(pi: ExtensionAPI): void {
	// Restricted children get this capability only through their explicit work-tool selection.
	if (preservesToolSelection()) return;
	registerAudioAnalyze(pi);
	// Expose the generic search entry, never the audio schema, even when the
	// optional suite-wide deferred-web/session switch is off.
	toolSearch(pi);
}
