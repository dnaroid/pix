import { setImmediate as yieldImmediate } from "node:timers/promises";
import { constants } from "node:fs";
import { chmod, mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { PROJECT_ARTIFACTS_DIR } from "../artifact-paths.js";
import { findProjectRoot } from "../lib/project.js";
import { runProcess } from "./process.mjs";

const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const MAX_SECONDS = 120;
const FORMATS = "wav,mp3,flac,ogg,mov,aiff,matroska,webm,aac";
const INPUT = ["-protocol_whitelist", "file,pipe", "-format_whitelist", FORMATS];
const FFMPEG = ["-hide_banner", "-nostdin", "-threads", "1", "-filter_threads", "1", "-filter_complex_threads", "1"];
const PNG_LIMIT = 4 * 1024 * 1024;

export interface InspectOptions {
	path: string;
	startSeconds?: number;
	durationSeconds?: number;
	audioTrack?: number;
}

export interface AudioMetrics {
	durationSeconds: number;
	sampleRate: number;
	channels: number;
	peakDbfs: number | null;
	rmsDbfs: number | null;
	fullScaleSampleFraction: number;
	silenceFraction: number;
	dcOffset: number[];
	stereoCorrelation: number | null;
}

function inside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

export async function resolveAudioFile(cwd: string, path: string, workspaceRoot?: string): Promise<string> {
	if (!path.trim() || path.includes("\0") || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) throw new Error("Provide a local audio file path.");
	const root = await realpath(workspaceRoot ?? findProjectRoot(cwd));
	const source = await realpath(resolve(cwd, path));
	if (!inside(root, source)) throw new Error("Audio file must be inside the current project.");
	const info = await stat(source);
	if (!info.isFile() || !info.size || info.size > MAX_SOURCE_BYTES) throw new Error("Expected a nonempty regular audio file up to 64 MiB.");
	return source;
}

export async function makeWork(cwd: string, workspaceRoot?: string): Promise<string> {
	const root = await realpath(workspaceRoot ?? findProjectRoot(cwd));
	const artifacts = join(root, PROJECT_ARTIFACTS_DIR);
	// Refuse external symlinked artifact parents before creating any files.
	await mkdir(join(root, ".pi"), { recursive: true, mode: 0o700 });
	if (!inside(root, await realpath(join(root, ".pi")))) throw new Error("Project artifact directory escapes project.");
	await mkdir(artifacts, { recursive: true, mode: 0o700 });
	if (!inside(root, await realpath(artifacts))) throw new Error("Project artifact directory escapes project.");
	const work = await mkdtemp(join(artifacts, "audio-analyze-"));
	await chmod(work, 0o700);
	return work;
}

async function snapshotSource(source: string, work: string, signal: AbortSignal): Promise<string> {
	// Snapshot one opened regular file so probe, decode and optional upload refer to the same bytes.
	const input = await open(source, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
	try {
		const before = await input.stat();
		if (!before.isFile() || before.size <= 0 || before.size > MAX_SOURCE_BYTES) throw new Error("Invalid audio file size or type.");
		const bytes = Buffer.alloc(before.size);
		let offset = 0;
		while (offset < bytes.length) {
			signal.throwIfAborted();
			const { bytesRead } = await input.read(bytes, offset, Math.min(1024 * 1024, bytes.length - offset), offset);
			if (!bytesRead) throw new Error("Audio file changed during read.");
			offset += bytesRead;
		}
		const after = await input.stat();
		if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error("Audio file changed during read.");
		const target = join(work, "source.media");
		await writeFile(target, bytes, { mode: 0o600 });
		return target;
	} finally { await input.close(); }
}

function db(value: number): number | null {
	return value > 0 ? Math.round(2000 * Math.log10(value)) / 100 : null;
}

/** Metrics on the decoded PCM, not a perceptual classification or true-peak/LUFS measurement. */
export async function measurePcm(pcm: Buffer, sampleRate: number, channels: number, signal?: AbortSignal): Promise<AudioMetrics> {
	const frames = pcm.length / (2 * channels);
	if (!Number.isInteger(frames) || frames <= 0 || !Number.isInteger(sampleRate) || sampleRate <= 0 || ![1, 2].includes(channels)) throw new Error("Invalid decoded audio.");
	const sums = Array<number>(channels).fill(0);
	const squares = Array<number>(channels).fill(0);
	let peak = 0, full = 0, cross = 0, silent = 0, blockSquare = 0, blockFrames = 0;
	const blockSize = Math.max(1, Math.round(sampleRate * .02));
	const threshold = 10 ** (-45 / 10);
	for (let f = 0; f < frames; f++) {
		if (f % 65536 === 0) { signal?.throwIfAborted(); await yieldImmediate(); }
		let first = 0;
		for (let c = 0; c < channels; c++) {
			const raw = pcm.readInt16LE((f * channels + c) * 2);
			const v = raw / 32768;
			sums[c] += v;
			squares[c] += v * v;
			blockSquare += v * v;
			peak = Math.max(peak, Math.abs(v));
			if (raw === -32768 || raw === 32767) full++;
			if (c === 0) first = v; else cross += first * v;
		}
		blockFrames++;
		if (blockFrames === blockSize || f === frames - 1) {
			if (blockSquare / (blockFrames * channels) < threshold) silent += blockFrames;
			blockSquare = blockFrames = 0;
		}
	}
	const variance = squares.map((value, i) => Math.max(0, value - sums[i] ** 2 / frames));
	const denominator = channels === 2 ? Math.sqrt(variance[0] * variance[1]) : 0;
	const correlation = denominator ? Math.max(-1, Math.min(1, (cross - sums[0] * sums[1] / frames) / denominator)) : null;
	return {
		durationSeconds: frames / sampleRate, sampleRate, channels,
		peakDbfs: db(peak), rmsDbfs: db(Math.sqrt(squares.reduce((a, b) => a + b, 0) / (frames * channels))),
		fullScaleSampleFraction: full / (frames * channels), silenceFraction: silent / frames,
		dcOffset: sums.map(sum => sum / frames), stereoCorrelation: correlation,
	};
}

export function wavFromPcm(pcm: Buffer, sampleRate: number, channels: number): Buffer {
	const header = Buffer.alloc(44);
	header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4);
	header.write("WAVEfmt ", 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
	header.writeUInt16LE(channels, 22); header.writeUInt32LE(sampleRate, 24);
	header.writeUInt32LE(sampleRate * channels * 2, 28); header.writeUInt16LE(channels * 2, 32);
	header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
	return Buffer.concat([header, pcm]);
}

export async function inspectAudio(
	cwd: string, options: InspectOptions, signal: AbortSignal,
	semantic?: (wav: Buffer, signal: AbortSignal, metrics: AudioMetrics) => Promise<{ model: string; description: string }>,
	workspaceRoot?: string,
) {
	signal.throwIfAborted();
	const source = await resolveAudioFile(cwd, options.path, workspaceRoot);
	const start = options.startSeconds ?? 0;
	if (!Number.isFinite(start) || start < 0 || (options.durationSeconds !== undefined &&
		(!Number.isFinite(options.durationSeconds) || options.durationSeconds <= 0 || options.durationSeconds > MAX_SECONDS))) throw new Error("Choose a positive range of at most 120 seconds.");
	const work = await makeWork(cwd, workspaceRoot);
	const snapshot = join(work, "source.media");
	const rawPath = join(work, "decoded.pcm");
	const wavPath = join(work, "decoded.wav");
	const pngPath = join(work, "spectrogram.png");
	let keepImage = false;
	try {
		await snapshotSource(source, work, signal);
		const raw = await runProcess("ffprobe", ["-v", "error", ...INPUT, "-show_entries",
			"format=duration,format_name:stream=index,codec_type,codec_name,sample_rate,channels,duration", "-of", "json", snapshot],
			{ signal, timeout: 15_000 });
		const probe = JSON.parse(raw);
		const tracks = (probe.streams ?? []).filter((stream: any) => stream.codec_type === "audio");
		if (!tracks.length) throw new Error("No audio track found.");
		if (options.audioTrack === undefined && tracks.length !== 1) throw new Error("Multiple audio tracks: select audioTrack (zero-based audio stream ordinal).");
		const track = tracks[options.audioTrack ?? 0];
		if (!track) throw new Error("Selected audio track does not exist.");
		const originalRate = Number(track.sample_rate), originalChannels = Number(track.channels);
		if (!Number.isInteger(originalRate) || originalRate < 1 || originalRate > 384000 || !Number.isInteger(originalChannels) || originalChannels < 1 || originalChannels > 8) throw new Error("Unsupported audio channel count or sample rate.");
		const streamDuration = Number(track.duration);
		const total = Number.isFinite(streamDuration) && streamDuration > 0 ? streamDuration : Number(probe.format?.duration);
		const duration = options.durationSeconds ?? (total - start);
		if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_SECONDS + .000001 || (Number.isFinite(total) && start >= total))
			throw new Error("Audio range exceeds 120 seconds or has unknown duration; specify startSeconds and durationSeconds.");
		if (semantic && duration > 30.000001) throw new Error("Semantic audio analysis is limited to 30 seconds; select a shorter range.");
		const rate = Math.min(48000, originalRate), channels = Math.min(2, originalChannels);
		// Limit decoded output by duration AND bytes, regardless of container metadata.
		const maxBytes = Math.ceil((duration + .1) * rate) * channels * 2;
		await runProcess("ffmpeg", [...FFMPEG, "-v", "error", ...INPUT, "-i", snapshot, "-map", "0:" + track.index,
			"-ss", String(start), "-t", String(duration), "-vn", "-sn", "-dn", "-ar", String(rate), "-ac", String(channels),
			"-c:a", "pcm_s16le", "-f", "s16le", "-fs", String(maxBytes), "-y", rawPath], { signal, timeout: 30_000 });
		const info = await stat(rawPath);
		if (!info.size || info.size > maxBytes || info.size % (channels * 2)) throw new Error("Decoded audio exceeds limits or is empty.");
		const pcm = await readFile(rawPath);
		signal.throwIfAborted();
		const metrics = await measurePcm(pcm, rate, channels, signal);
		const wav = wavFromPcm(pcm, rate, channels);
		await writeFile(wavPath, wav, { mode: 0o600 });
		// Legend adds margins; scale both panels to a common width before stacking.
		const graph = "[0:a]asplit=2[w][s];[w]showwavespic=s=1000x180:colors=0x5bc0eb:scale=lin[wout];[s]showspectrumpic=s=1000x400:legend=1:scale=log:fscale=log:color=intensity[sout];[wout]scale=1100:-1[ww];[sout]scale=1100:-1[ss];[ww][ss]vstack=inputs=2[out]";
		await runProcess("ffmpeg", [...FFMPEG, "-v", "error", "-i", wavPath, "-filter_complex", graph, "-map", "[out]",
			"-frames:v", "1", "-c:v", "png", "-y", pngPath], { signal, timeout: 30_000 });
		const pngInfo = await stat(pngPath);
		if (!pngInfo.size || pngInfo.size > PNG_LIMIT) throw new Error("Generated spectrogram exceeds image limit.");
		const image = await readFile(pngPath);
		signal.throwIfAborted();
		const heard = semantic ? await semantic(wav, signal, metrics) : undefined;
		signal.throwIfAborted();
		const result = {
			metrics,
			source: { codec: String(track.codec_name ?? "unknown"), sampleRate: originalRate, channels: originalChannels, track: options.audioTrack ?? 0, startSeconds: start },
			spectrogramPath: relative(await realpath(workspaceRoot ?? findProjectRoot(cwd)), pngPath),
			semantic: heard ? { status: "analyzed", ...heard } : { status: "not_requested" },
			notes: [
				"Metrics describe decoded PCM16, max 48 kHz and two channels; full-scale samples do not prove source clipping.",
				"Silence fraction uses 20 ms RMS windows below -45 dBFS. These are sample peaks, not true peak or LUFS.",
				"Image: waveform above, log-frequency spectrogram below. Local metrics alone cannot identify sound meaning.",
				...(heard ? ["Model descriptions are hypotheses; verify source identity and timing against recordings and measured data."] : []),
				...(metrics.durationSeconds + .05 < duration ? ["Audio ended before the requested range."] : []),
			],
		};
		keepImage = true;
		return { result, image };
	} finally {
		// Do not retain source or decoded audio. The requested visualization alone survives success.
		if (!keepImage) await rm(work, { recursive: true, force: true });
		else await Promise.all([snapshot, rawPath, wavPath].map(path => rm(path, { force: true })));
	}
}
