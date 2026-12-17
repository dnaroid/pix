import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { lock } from "proper-lockfile";
import { withRegistryLibrary } from "../src/registry/library/lock.js";
import { DesktopRegistryService } from "../src/registry/service.js";
import { registryLibraryDir } from "../src/registry/library/location.js";

const moduleUrl = new URL("../src/registry/library/lock.ts", import.meta.url).href;
const configUrl = new URL("../src/registry/library/location.ts", import.meta.url).href;
const artifacts = fileURLToPath(new URL("../../.pi/artifacts/", import.meta.url));
const children: ChildProcess[] = [];
let root: string;
let originalHome: string | undefined;

beforeEach(async () => {
	originalHome = process.env.HOME;
	await fs.mkdir(artifacts, { recursive: true });
	root = await fs.mkdtemp(join(artifacts, "registry-cache-test-"));
	process.env.HOME = root;
});

afterEach(async () => {
	for (const child of children.splice(0)) {
		if (child.exitCode !== null || child.signalCode !== null) continue;
		const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
		child.kill("SIGKILL");
		await exited;
	}
	if (originalHome === undefined) delete process.env.HOME;
	else process.env.HOME = originalHome;
	await fs.rm(root, { recursive: true, force: true });
});

test("an aborted queued Registry operation settles without letting followers bypass the owner", { timeout: 10_000 }, async () => {
	let enter!: () => void;
	let release!: () => void;
	const entered = new Promise<void>((resolve) => { enter = resolve; });
	const released = new Promise<void>((resolve) => { release = resolve; });
	const first = withRegistryLibrary(async () => { enter(); await released; });
	await entered;
	const cancelled = new AbortController();
	const queued = withRegistryLibrary(async () => assert.fail("cancelled operation ran"), cancelled.signal);
	let nextEntered = false;
	try {
		cancelled.abort();
		await assert.rejects(queued, { name: "AbortError" });
		const next = withRegistryLibrary(async () => { nextEntered = true; });
		assert.equal(nextEntered, false);
		release();
		await next;
		assert.equal(nextEntered, true);
	} finally { release(); await first; }
});

function worker(body: string): { child: ChildProcess; waitFor: (message: string) => Promise<void> } {
	const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
		import { promises as fs } from "node:fs";
		import { withRegistryLibrary } from ${JSON.stringify(moduleUrl)};
		import { registryLibraryDir } from ${JSON.stringify(configUrl)};
		${body}
		process.disconnect();
	`], {
		cwd: resolve(dirname(fileURLToPath(import.meta.url)), ".."),
		env: { ...process.env },
		stdio: ["ignore", "ignore", "pipe", "ipc"],
	});
	children.push(child);
	const seen = new Set<string>();
	const waiters = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
	let failure: Error | undefined;
	let stderr = "";
	child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
	child.on("message", (message) => {
		const name = String(message);
		seen.add(name);
		waiters.get(name)?.resolve();
		waiters.delete(name);
	});
	function fail(error: Error): void {
		failure = error;
		for (const waiter of waiters.values()) waiter.reject(error);
		waiters.clear();
	}
	child.on("error", fail);
	child.on("exit", (code, signal) => fail(new Error(`Worker exited (${code ?? signal}): ${stderr}`)));
	return {
		child,
		waitFor(message) {
			if (seen.has(message)) return Promise.resolve();
			if (failure) return Promise.reject(failure);
			return new Promise<void>((resolve, reject) => { waiters.set(message, { resolve, reject }); });
		},
	};
}

test("library path and contents are reused across ACP processes", { timeout: 15_000 }, async () => {
	const first = worker(`
		await withRegistryLibrary(async () => {
			await fs.mkdir(registryLibraryDir(), { recursive: true });
			await fs.writeFile(registryLibraryDir() + "/marker", "reused");
		});
		process.send("done");
	`);
	await first.waitFor("done");
	const second = worker(`
		await withRegistryLibrary(async () => {
			if (await fs.readFile(registryLibraryDir() + "/marker", "utf8") !== "reused") throw Error("Not reused");
		});
		process.send("done");
	`);
	await second.waitFor("done");
	assert.equal(registryLibraryDir(), join(root, ".pi", "registry"));
	assert.deepEqual(await fs.readdir(join(root, ".pi")), ["registry"]);
});

test("cross-process lock survives library replacement and releases before the next owner", { timeout: 15_000 }, async () => {
	const first = worker(`
		await withRegistryLibrary(async () => {
			await fs.mkdir(registryLibraryDir(), { recursive: true });
			await fs.rm(registryLibraryDir(), { recursive: true });
			process.send("held");
			await new Promise(resolve => process.once("message", resolve));
			await fs.mkdir(registryLibraryDir());
			await fs.writeFile(registryLibraryDir() + "/marker", "first completed");
		});
		process.send("done");
	`);
	await first.waitFor("held");
	await assert.rejects(lock(registryLibraryDir(), { realpath: false }), { code: "ELOCKED" });
	const next = withRegistryLibrary(async () => {
		assert.equal(await fs.readFile(join(registryLibraryDir(), "marker"), "utf8"), "first completed");
	});
	first.child.send("release");
	await next;
	await first.waitFor("done");
	assert.equal(await fs.stat(`${registryLibraryDir()}.lock`).catch(() => undefined), undefined);
});

test("failed operations release the filesystem lock and preserve the local queue", async () => {
	let release!: () => void;
	const held = new Promise<void>((resolve) => { release = resolve; });
	const order: string[] = [];
	const failure = withRegistryLibrary(async () => {
		order.push("first");
		await held;
		throw new Error("action failed");
	});
	const rejected = assert.rejects(failure, /action failed/);
	const second = withRegistryLibrary(async () => { order.push("second"); return 42; });
	release();
	await rejected;
	assert.equal(await second, 42);
	assert.deepEqual(order, ["first", "second"]);
	const releaseLock = await lock(registryLibraryDir(), { realpath: false });
	await releaseLock();
});

test("a stale crashed-owner lock is reclaimed without requiring a checkout", async () => {
	const key = registryLibraryDir();
	await fs.mkdir(`${key}.lock`, { recursive: true });
	const stale = new Date(Date.now() - 180_000);
	await fs.utimes(`${key}.lock`, stale, stale);
	assert.equal(await withRegistryLibrary(async () => "recovered"), "recovered");
	assert.equal(await fs.stat(`${key}.lock`).catch(() => undefined), undefined);
});

test("an aborted signal stops waiting for a held lock", async () => {
	const key = registryLibraryDir();
	await fs.mkdir(dirname(key), { recursive: true });
	const releaseHeld = await lock(key, { realpath: false });
	const controller = new AbortController();
	let ran = false;
	const waiting = withRegistryLibrary(async () => { ran = true; }, controller.signal);
	setTimeout(() => controller.abort(new Error("shutdown")), 50);
	await assert.rejects(waiting, /shutdown/);
	assert.equal(ran, false);
	await releaseHeld();
	assert.equal(await withRegistryLibrary(async () => "next"), "next");
});

test("service dispose kills in-flight registry Git and releases the checkout lock", { timeout: 15_000 }, async () => {
	// Regression: an ACP killed mid-refresh left the lock held for the 120s stale
	// window, so every project's refresh timed out after a restart.
	const configHome = join(root, "home");
	await fs.mkdir(join(configHome, ".config", "pi"), { recursive: true });
	await fs.writeFile(join(configHome, ".config", "pi", "pi-tools-suite.jsonc"), JSON.stringify({ resourceRegistry: { remote: "file:///nonexistent-registry", branch: "main" } }));
	const outerHome = process.env.HOME;
	process.env.HOME = configHome;
	let started!: () => void;
	const gitStarted = new Promise<void>((resolve) => { started = resolve; });
	let aborted = false;
	const service = new DesktopRegistryService({
		exec: (_command, _args, options) => new Promise((_resolve, reject) => {
			started();
			options.signal?.addEventListener("abort", () => { aborted = true; reject(options.signal?.reason); }, { once: true });
		}),
	});
	try {
		const cwd = join(root, "project");
		await fs.mkdir(cwd, { recursive: true });
		const action = service.action({ action: "refresh" }, {
			cwd, hasUI: false,
			ui: { confirm: async () => false, input: async () => undefined, editor: async () => undefined, notify: () => undefined },
		});
		await gitStarted;
		await assert.rejects(lock(registryLibraryDir(), { realpath: false }), { code: "ELOCKED" });
		await service.dispose();
		assert.equal(aborted, true);
		await action.catch(() => undefined);
		assert.equal(await fs.stat(`${registryLibraryDir()}.lock`).catch(() => undefined), undefined);
		await assert.rejects(service.action({ action: "refresh" }, {
			cwd, hasUI: false,
			ui: { confirm: async () => false, input: async () => undefined, editor: async () => undefined, notify: () => undefined },
		}), /shutting down/);
	} finally {
		process.env.HOME = outerHome;
	}
});

test("request cancellation kills registry Git, releases the lock and keeps the service usable", { timeout: 15_000 }, async () => {
	// Regression: a Desktop RPC timeout sent $/cancel_request, but Registry work
	// kept holding the shared checkout lock and blocked other projects.
	const configHome = join(root, "home");
	await fs.mkdir(join(configHome, ".config", "pi"), { recursive: true });
	await fs.writeFile(join(configHome, ".config", "pi", "pi-tools-suite.jsonc"), JSON.stringify({ resourceRegistry: { remote: "file:///nonexistent-registry", branch: "main" } }));
	const outerHome = process.env.HOME;
	process.env.HOME = configHome;
	let started!: () => void;
	let gitStarted = new Promise<void>((resolve) => { started = resolve; });
	let gitCalls = 0;
	const service = new DesktopRegistryService({
		exec: (_command, _args, options) => new Promise((_resolve, reject) => {
			gitCalls += 1;
			started();
			options.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
		}),
	});
	const ctx = (cwd: string) => ({
		cwd, hasUI: false,
		ui: { confirm: async () => false, input: async () => undefined, editor: async () => undefined, notify: () => undefined },
	});
	try {
		const cwd = join(root, "project");
		await fs.mkdir(cwd, { recursive: true });
		const controller = new AbortController();
		const action = service.action({ action: "refresh" }, ctx(cwd), controller.signal);
		await gitStarted;
		await assert.rejects(lock(registryLibraryDir(), { realpath: false }), { code: "ELOCKED" });
		controller.abort(new Error("request cancelled"));
		await assert.rejects(action, /request cancelled/);
		assert.equal(gitCalls, 1, "a cancelled request starts no further Git or snapshot work");
		assert.equal(await fs.stat(`${registryLibraryDir()}.lock`).catch(() => undefined), undefined);
		// Cancelling one request must not poison the service for the next one.
		gitStarted = new Promise<void>((resolve) => { started = resolve; });
		const next = service.action({ action: "refresh" }, ctx(cwd));
		await gitStarted;
		assert.equal(gitCalls, 2);
		await service.dispose();
		await next.catch(() => undefined);
	} finally {
		process.env.HOME = outerHome;
	}
});
