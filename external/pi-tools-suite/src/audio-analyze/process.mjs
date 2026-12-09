import { spawn } from "node:child_process";

// Resolve only after close: cleanup must never race a child still writing audio.
export function runProcess(command, args, { signal, timeout = 60000, maxOutputBytes = 1024 * 1024 } = {}) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
        let stdout = "", bytes = 0, failure, escalation;
        const kill = (name) => {
            if (!child.pid) return;
            try { if (process.platform === "win32") child.kill(name); else process.kill(-child.pid, name); } catch (error) {
                if (error.code !== "ESRCH") child.kill(name);
            }
        };
        const stop = (error) => {
            if (failure) return;
            failure = error;
            kill("SIGTERM");
            escalation = setTimeout(() => kill("SIGKILL"), 1000);
        };
        const abort = () => stop(new Error("Audio cancelled"));
        const timer = setTimeout(() => stop(new Error("Audio stage timed out")), timeout);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
        child.stdin.on("error", () => {}); // Early exit may close stdin before the consent write.
        child.stdin.end();
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (data) => {
            bytes += Buffer.byteLength(data);
            if (bytes > maxOutputBytes) stop(new Error("Audio output limit exceeded"));
            else stdout += data;
        });
        // Drain stderr, but never return raw decoder output (paths and media metadata).
        child.stderr.resume();
        child.on("error", () => { failure ??= new Error("Audio executable could not start"); });
        child.on("close", (code) => {
            clearTimeout(timer);
            clearTimeout(escalation);
            signal?.removeEventListener("abort", abort);
            if (failure) reject(failure);
            else if (code !== 0) reject(new Error(`Audio process failed (exit ${code ?? "signal"})`));
            else resolve(stdout);
        });
    });
}

// ACP hosts may ignore the dialog's signal option. A late answer must not start capture or upload.
export function waitForConsent(promise, signal) {
    return new Promise((resolve, reject) => {
        const abort = () => {
            signal.removeEventListener("abort", abort);
            reject(new Error("Audio cancelled"));
        };
        signal.addEventListener("abort", abort, { once: true });
        Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
        if (signal.aborted) abort();
    });
}
