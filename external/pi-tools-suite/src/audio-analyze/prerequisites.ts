import { runProcess, waitForConsent } from "./process.mjs";

type Runner = typeof runProcess;
type InstallPlan = { executable: string; args: string[]; command: string; automatic: boolean };
type CheckResult = { ffmpeg: boolean; ffprobe: boolean; ready: boolean; installCommand: string };

export function installPlan(platform = process.platform): InstallPlan {
	switch (platform) {
		case "darwin": return { executable: "brew", args: ["install", "ffmpeg"], command: "brew install ffmpeg", automatic: true };
		case "win32": return { executable: "winget", args: ["install", "--id", "Gyan.FFmpeg", "--exact"], command: "winget install --id Gyan.FFmpeg --exact", automatic: false };
		case "linux": return { executable: "", args: [], command: "Install ffmpeg using the system package manager (e.g. apt install ffmpeg, dnf install ffmpeg, or pacman -S ffmpeg).", automatic: false };
		default: return { executable: "", args: [], command: "Install FFmpeg and FFprobe and make them available on PATH.", automatic: false };
	}
}

async function available(name: string, signal: AbortSignal, run: Runner): Promise<boolean> {
	try {
		const output = await run(name, ["-version"], { signal, timeout: 5000 });
		return output.startsWith(name + " version ");
	} catch { signal.throwIfAborted(); return false; }
}

export async function checkFfmpeg(signal: AbortSignal, run: Runner = runProcess, platform = process.platform): Promise<CheckResult> {
	const [ffmpeg, ffprobe] = await Promise.all(["ffmpeg", "ffprobe"].map(name => available(name, signal, run)));
	signal.throwIfAborted();
	return { ffmpeg, ffprobe, ready: ffmpeg && ffprobe, installCommand: installPlan(platform).command };
}

export class AudioDependencyError extends Error {
	readonly code = "NEEDS_USER";
	constructor(readonly prerequisites: CheckResult, reason: string) {
		super(`NEEDS_USER: FFmpeg/FFprobe unavailable. ${reason} Missing: ${[!prerequisites.ffmpeg && "ffmpeg", !prerequisites.ffprobe && "ffprobe"].filter(Boolean).join(", ")}. ${prerequisites.installCommand}. After installation, ensure both commands are on PATH and retry audio_analyze.`);
		this.name = "AudioDependencyError";
	}
}

export async function requireFfmpeg(signal: AbortSignal, options: {
	confirm?: (title: string, message: string) => Promise<boolean>;
	progress?: (message: string) => void;
	run?: Runner;
	platform?: NodeJS.Platform;
} = {}): Promise<void> {
	const run = options.run ?? runProcess;
	const platform = options.platform ?? process.platform;
	const current = await checkFfmpeg(signal, run, platform);
	if (current.ready) return;
	const plan = installPlan(platform);
	// No shell, sudo, arbitrary installer URLs, or installation from a child.
	if (!plan.automatic || !options.confirm) throw new AudioDependencyError(current, "User installation required.");
	try { await run(plan.executable, ["--version"], { signal, timeout: 5000 }); }
	catch { signal.throwIfAborted(); throw new AudioDependencyError(current, "Homebrew not available; install FFmpeg manually."); }
	const approved = await waitForConsent(options.confirm("Install FFmpeg?", "Audio analysis requires FFmpeg and FFprobe. Run brew install ffmpeg on this Mac? This installs system dependencies and may download packages."), signal);
	signal.throwIfAborted();
	if (!approved) throw new AudioDependencyError(current, "Installation declined.");
	options.progress?.("Installing FFmpeg with Homebrew (user approved).");
	try { await run(plan.executable, plan.args, { signal, timeout: 600_000, maxOutputBytes: 4 * 1024 * 1024 }); }
	catch { signal.throwIfAborted(); throw new AudioDependencyError(current, "Homebrew installation did not complete successfully."); }
	const checked = await checkFfmpeg(signal, run, platform);
	if (!checked.ready) throw new AudioDependencyError(checked, "Installed commands are still not available in this process.");
}
