import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AGY_CLI_CHANGE_LIST, AGY_CLI_VERSION, ANTIGRAVITY_CLIENT_ID, ANTIGRAVITY_CLIENT_SECRET } from "@cortexkit/antigravity-auth-core";
import { normalizeContext } from "@earendil-works/pi-ai";
import { modelDefinitions } from "../src/antigravity-auth/models.js";

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const originalNodeEnv = process.env.NODE_ENV;
const originalTestAuthPath = process.env.PI_TOOLS_SUITE_TEST_AUTH_PATH;
const originalOpencodeConfigDir = process.env.OPENCODE_CONFIG_DIR;
const originalAntigravityClientId = process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_ID;
const originalAntigravityClientSecret = process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_SECRET;
const originalFetch = globalThis.fetch;
const tempDirs: string[] = [];
const testClientId = "test-antigravity-client-id";
const testClientSecret = "test-antigravity-client-secret";

class FakePi {
	providers = new Map<string, any>();
	messages: any[] = [];
	handlers = new Map<string, any[]>();
	registerMessageRenderer() {}
	registerCommand() {}
	registerProvider(name: string, provider: any) { this.providers.set(name, provider); }
	on(event: string, handler: any) {
		const handlers = this.handlers.get(event) ?? [];
		handlers.push(handler);
		this.handlers.set(event, handlers);
	}
	async emit(event: string, payload: any, ctx: any) {
		for (const handler of this.handlers.get(event) ?? []) await handler(payload, ctx);
	}
	sendMessage(message: any) { this.messages.push(message); }
}

function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "antigravity-auth-test-"));
	tempDirs.push(dir);
	return dir;
}

function writeJson(file: string, data: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf-8");
}

function antigravityCredential(overrides: Record<string, unknown> = {}) {
	return {
		type: "oauth",
		access: "access-0|project-0",
		refresh: "refresh-0|project-0",
		expires: Date.now() + 60_000,
		email: "first@example.com",
		oauthClient: { clientId: testClientId, clientSecret: testClientSecret },
		activeIndex: 0,
		accounts: [
			{ email: "first@example.com", refreshToken: "refresh-0", projectId: "project-0" },
			{ email: "second@example.com", refreshToken: "refresh-1", projectId: "project-1" },
		],
		...overrides,
	};
}

function writeOpencodeAccounts(configDir: string, accounts: Array<Record<string, unknown>>, activeIndex = 0): void {
	writeJson(path.join(configDir, "antigravity-accounts.json"), { version: 4, accounts, activeIndex });
}

async function loadProvider(agentDir: string) {
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.NODE_ENV = "test";
	process.env.PI_TOOLS_SUITE_TEST_AUTH_PATH = path.join(agentDir, "auth.json");
	process.env.OPENCODE_CONFIG_DIR = path.join(agentDir, "opencode");
	const { default: antigravityAuth } = await import("../src/antigravity-auth/index.js");
	const pi = new FakePi();
	await antigravityAuth(pi as any);
	const provider = pi.providers.get("antigravity");
	const modelDef = provider.models.find((model: any) => model.id === "gemini-3-flash-preview");
	const model = { ...modelDef, provider: "antigravity", api: provider.api, baseUrl: provider.baseUrl };
	return { pi, provider, model };
}

async function runSimpleStream(provider: any, model: any, options?: any) {
	const stream = provider.streamSimple(model, {
		messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
	}, options);
	return await stream.result();
}

async function refreshViaRegisteredOAuth(agentDir: string, signal = new AbortController().signal) {
	const { provider } = await loadProvider(agentDir);
	const auth = JSON.parse(fs.readFileSync(path.join(agentDir, "auth.json"), "utf-8"));
	return await provider.oauth.refreshToken(auth.antigravity, signal);
}

// The route now depends on the model's own thinkingLevelMap, so the stub
// must carry the real catalog entry, not a bare id.
function antigravityModelStub(id: string): any {
	const definition: any = modelDefinitions.find((model) => model.id === id) ?? {};
	return {
		provider: "antigravity",
		api: "antigravity-unified-gateway",
		baseUrl: "https://example.invalid",
		input: ["text"],
		maxTokens: 8192,
		contextWindow: 1_000_000,
		reasoning: true,
		antigravityProjectId: "project-1",
		...definition,
		id,
		name: definition.name ?? id,
	};
}

async function buildAntigravityPayload(id: string, options?: any) {
	const { buildPayload } = await import("../src/antigravity-auth/payload.js");
	return buildPayload(antigravityModelStub(id), {
		messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
	} as any, options);
}

function payloadModel(payload: Record<string, unknown>): string {
	return payload.model as string;
}

function payloadThinkingConfig(payload: Record<string, unknown>): Record<string, unknown> {
	const request = payload.request as { generationConfig?: { thinkingConfig?: Record<string, unknown> } };
	return request.generationConfig?.thinkingConfig ?? {};
}

afterEach(() => {
	if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
	if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
	else process.env.NODE_ENV = originalNodeEnv;
	if (originalTestAuthPath === undefined) delete process.env.PI_TOOLS_SUITE_TEST_AUTH_PATH;
	else process.env.PI_TOOLS_SUITE_TEST_AUTH_PATH = originalTestAuthPath;
	if (originalOpencodeConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
	else process.env.OPENCODE_CONFIG_DIR = originalOpencodeConfigDir;
	if (originalAntigravityClientId === undefined) delete process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_ID;
	else process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_ID = originalAntigravityClientId;
	if (originalAntigravityClientSecret === undefined) delete process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_SECRET;
	else process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_SECRET = originalAntigravityClientSecret;
	globalThis.fetch = originalFetch;
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe.serial("Antigravity account rotation", () => {
	test.serial("clamps the SDK max reasoning level to Antigravity high", async () => {
		const { buildPayload } = await import("../src/antigravity-auth/payload.js");
		const payload = buildPayload({
			id: "gemini-3-flash-preview",
			provider: "antigravity",
			api: "antigravity",
			name: "Gemini 3 Flash",
			baseUrl: "https://example.invalid",
			input: ["text"],
			maxTokens: 8192,
			contextWindow: 1_000_000,
			reasoning: true,
			antigravityProjectId: "project-1",
		} as any, {
			messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
		} as any, { reasoning: "max" } as any);

		const request = payload.request as { generationConfig: { thinkingConfig: Record<string, unknown> } };
		expect(request.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "high", includeThoughts: true });
	});

	test.serial("identifies Pix only for the stock Pi opening line, preserving subsequent instructions", async () => {
		const { buildPayload } = await import("../src/antigravity-auth/payload.js");
		const stock = "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.";
		const pix = "You are a coding assistant in Pix, powered by the pi coding agent harness. Help users inspect files, run commands, and modify code.";
		const sent = (systemPrompt: string) => {
			const context = normalizeContext({ systemPrompt, messages: [{ role: "user", content: "hi", timestamp: 1 }] });
			const payload = buildPayload(antigravityModelStub("antigravity-gemini-4-hydrogen"), context);
			return (payload.request as { systemInstruction: { parts: Array<{ text: string }> } }).systemInstruction.parts[0]?.text;
		};
		const profile = process.env.PIX_CONFIG_PROFILE;
		try {
			process.env.PIX_CONFIG_PROFILE = "desktop";
			expect(sent(stock)).toBe(pix);
			expect(sent(`${stock}\n\nRules\n${stock}`)).toBe(`${pix}\n\nRules\n${stock}`);
			expect(sent(`${stock} Custom`)).toBe(`${stock} Custom`);
		} finally {
			if (profile === undefined) delete process.env.PIX_CONFIG_PROFILE;
			else process.env.PIX_CONFIG_PROFILE = profile;
		}
	});

	test.serial("replays the current system prompt and tools from the Pi transcript", async () => {
		const { buildPayload } = await import("../src/antigravity-auth/payload.js");
		const tool = (name: string) => ({
			name,
			description: `${name} description`,
			parameters: { type: "object", properties: {} },
		});
		const context = normalizeContext({
			systemPrompt: "Base instructions",
			tools: [tool("old_tool")],
			messages: [
				{
					role: "system",
					content: "Updated instructions",
					toolsAdded: [tool("new_tool")],
					toolsRemoved: [{ name: "old_tool" }],
					timestamp: 1,
				},
				{ role: "user", content: "hello", timestamp: 2 },
			],
		});

		const payload = buildPayload(antigravityModelStub("gemini-3-flash-preview"), context);
		const request = payload.request as {
			systemInstruction: { parts: Array<{ text: string }> };
			tools: Array<{ functionDeclarations: Array<{ name: string }> }>;
		};
		expect(request.systemInstruction.parts[0]?.text).toContain("Base instructions");
		expect(request.systemInstruction.parts[0]?.text).toContain("Updated instructions");
		expect(request.tools[0]?.functionDeclarations.map((declaration) => declaration.name)).toEqual(["new_tool"]);
	});

	test.serial("strips uniqueItems from tool schemas without mutating the transcript", async () => {
		const { buildPayload } = await import("../src/antigravity-auth/payload.js");
		const sources = {
			type: "array",
			uniqueItems: true,
			minItems: 1,
			items: { type: "string", enum: ["code"] },
		};
		const parameters = {
			type: "object",
			properties: {
				sources,
				groups: { type: "array", uniqueItems: false, items: { type: "object", properties: { sources } } },
			},
			required: ["sources"],
		};
		const context = normalizeContext({
			tools: [{ name: "project_search", description: "Search", parameters }],
			messages: [{ role: "user", content: "hello", timestamp: 1 }],
		});
		const originalContext = JSON.stringify(context);
		const payload = buildPayload(antigravityModelStub("antigravity-gemini-3.8-flash"), context);
		const request = payload.request as {
			tools: Array<{ functionDeclarations: Array<{ parameters: unknown }> }>;
		};
		const cleanSources = { type: "array", minItems: 1, items: { type: "string", enum: ["code"] } };
		expect(request.tools[0]?.functionDeclarations[0]?.parameters).toEqual({
			type: "object",
			properties: {
				sources: cleanSources,
				groups: { type: "array", items: { type: "object", properties: { sources: cleanSources } } },
			},
			required: ["sources"],
		});
		expect(JSON.stringify(context)).toBe(originalContext);
	});

	test.serial("preserves Antigravity OAuth client credentials when Pi auth storage refreshes", async () => {
		const agentDir = tempDir();
		writeJson(path.join(agentDir, "auth.json"), {
			antigravity: antigravityCredential({ expires: 0 }),
		});
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "https://oauth2.googleapis.com/token") {
				const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ""));
				expect(body.get("client_id")).toBe(testClientId);
				expect(body.get("client_secret")).toBe(testClientSecret);
				return new Response(JSON.stringify({ access_token: "access-1", expires_in: 3600 }), { status: 200, headers: { "content-type": "application/json" } });
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const refreshed = await refreshViaRegisteredOAuth(agentDir);

		expect((refreshed as any).oauthClient).toEqual({ clientId: testClientId, clientSecret: testClientSecret });
		expect((refreshed as any).accounts).toHaveLength(2);
	});

	test.serial("propagates the SDK cancellation signal to OAuth refresh", async () => {
		const agentDir = tempDir();
		writeJson(path.join(agentDir, "auth.json"), {
			antigravity: antigravityCredential({ expires: 0 }),
		});
		const controller = new AbortController();
		controller.abort();
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			expect(String(input)).toBe("https://oauth2.googleapis.com/token");
			expect(init?.signal).toBe(controller.signal);
			throw new DOMException("Aborted", "AbortError");
		};

		await expect(refreshViaRegisteredOAuth(agentDir, controller.signal)).rejects.toThrow("Aborted");
	});

	test.serial("applies nullable header deletion markers before raw fetch", async () => {
		const agentDir = tempDir();
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		let requestHeaders: Headers | undefined;
		let requestUrl = "";
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/v1internal:streamGenerateContent")) {
				requestUrl = url;
				requestHeaders = new Headers(init?.headers);
				return new Response('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}}\n\n', {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model, {
			headers: {
				"Content-Type": null,
				"X-Test-Header": "present",
				"X-Goog-User-Project": "must-not-leak",
				"X-Goog-Api-Client": "old-client",
				"Client-Metadata": "old-metadata",
				"anthropic-beta": "old-thinking-header",
			},
		});

		expect(result.stopReason).toBe("stop");
		expect(requestUrl).toStartWith("https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent");
		expect(requestHeaders?.has("Content-Type")).toBeFalse();
		expect(requestHeaders?.get("X-Test-Header")).toBe("present");
		expect(requestHeaders?.get("User-Agent")).toBe(
			`antigravity/cli/${AGY_CLI_VERSION} (aidev_client; os_type=${process.platform === "win32" ? "windows" : process.platform}; arch=${process.arch === "x64" ? "amd64" : process.arch === "ia32" ? "386" : process.arch}; cl=${AGY_CLI_CHANGE_LIST}; auth_method=consumer)`,
		);
		expect(AGY_CLI_VERSION).toMatch(/^1\.5\./);
		expect(requestHeaders?.get("Accept-Encoding")).toBe("gzip");
		expect(requestHeaders?.has("Accept")).toBeFalse();
		expect(requestHeaders?.has("X-Goog-User-Project")).toBeFalse();
		expect(requestHeaders?.has("X-Goog-Api-Client")).toBeFalse();
		expect(requestHeaders?.has("Client-Metadata")).toBeFalse();
		expect(requestHeaders?.has("anthropic-beta")).toBeFalse();
	});

	test.serial("falls back to the native Antigravity OAuth client when auth.json has no client metadata", async () => {
		const { getGoogleOAuthClientCredentials } = await import("../src/antigravity-auth/auth-store.js");
		delete process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_ID;
		delete process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_SECRET;

		expect(getGoogleOAuthClientCredentials()).toEqual({
			clientId: ANTIGRAVITY_CLIENT_ID,
			clientSecret: ANTIGRAVITY_CLIENT_SECRET,
		});
	});

	test.serial("uses the native agy bootstrap shape for project discovery", async () => {
		const { LOAD_ENDPOINTS, STREAM_ENDPOINTS } = await import("../src/antigravity-auth/constants.js");
		const { getAntigravityBootstrapHeaders, getAntigravityLoadCodeAssistMetadata } = await import("../src/antigravity-auth/headers.js");
		const headers = new Headers(getAntigravityBootstrapHeaders("access-token"));

		expect(LOAD_ENDPOINTS).toEqual([
			"https://daily-cloudcode-pa.googleapis.com",
			"https://cloudcode-pa.googleapis.com",
		]);
		expect(STREAM_ENDPOINTS).toEqual(LOAD_ENDPOINTS);
		expect(headers.get("Authorization")).toBe("Bearer access-token");
		expect(headers.get("Content-Type")).toBe("application/json");
		expect(headers.get("Accept-Encoding")).toBe("gzip");
		expect(headers.get("User-Agent")).toContain(`antigravity/cli/${AGY_CLI_VERSION}`);
		expect(headers.has("X-Goog-Api-Client")).toBeFalse();
		expect(headers.has("Client-Metadata")).toBeFalse();
		expect(headers.has("X-Goog-User-Project")).toBeFalse();
		expect(getAntigravityLoadCodeAssistMetadata()).toEqual({ ideType: "ANTIGRAVITY" });
	});

	test.serial("uses Antigravity OAuth client credentials from the environment when auth.json has only accounts", async () => {
		const agentDir = tempDir();
		process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_ID = testClientId;
		process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_SECRET = testClientSecret;
		writeJson(path.join(agentDir, "auth.json"), {
			antigravity: {
				type: "oauth",
				access: "",
				refresh: "refresh-0|project-0",
				expires: 0,
				email: "first@example.com",
				activeIndex: 0,
				accounts: [{ email: "first@example.com", refreshToken: "refresh-0", projectId: "project-0" }],
			},
		});
		let refreshClientId = "";
		let refreshClientSecret = "";
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "https://oauth2.googleapis.com/token") {
				const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ""));
				refreshClientId = body.get("client_id") ?? "";
				refreshClientSecret = body.get("client_secret") ?? "";
				return new Response(JSON.stringify({ access_token: "access-1", expires_in: 3600 }), { status: 200, headers: { "content-type": "application/json" } });
			}
			if (url.includes("/v1internal:streamGenerateContent")) {
				return new Response('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } });
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("stop");
		expect(result.rawStopReason).toBe("STOP");
		expect(refreshClientId).toBeTruthy();
		expect(refreshClientSecret).toBeTruthy();
	});

	test.serial("fails when an Antigravity stream ends without a finish reason", async () => {
		const agentDir = tempDir();
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		(globalThis as any).fetch = async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v1internal:streamGenerateContent")) {
				return new Response('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"lookup","args":{"query":"partial"}}}]}}]}}\n\n', {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("stream ended without a finish reason");
	});

	test.serial("accepts only JSON object function-call arguments", async () => {
		const agentDir = tempDir();
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		(globalThis as any).fetch = async (input: RequestInfo | URL) => {
			if (String(input).includes("/v1internal:streamGenerateContent")) {
				return new Response('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"lookup","args":["not-an-object"]}}]},"finishReason":"STOP"}]}}\n\n', {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}
			throw new Error(`Unexpected fetch ${input}`);
		};

		const { provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("toolUse");
		expect(result.content).toContainEqual(expect.objectContaining({ type: "toolCall", name: "lookup", arguments: {} }));
	});

	test.serial("notifies the UI when an Antigravity model turn fails without auth", async () => {
		const agentDir = tempDir();
		writeJson(path.join(agentDir, "auth.json"), {});
		const notifications: Array<{ message: string; type: string | undefined }> = [];
		const ui = { notify: (message: string, type?: string) => notifications.push({ message, type }) };
		const { pi, provider, model } = await loadProvider(agentDir);

		const result = await runSimpleStream(provider, model);
		await pi.emit("message_end", { message: result }, { ui });
		await pi.emit("message_end", { message: result }, { ui });

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("No Antigravity OAuth account found");
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.type).toBe("error");
		expect(notifications[0]?.message).toContain("Antigravity request failed: No Antigravity OAuth account found");
		expect(notifications[0]?.message).toContain(path.join(agentDir, "auth.json"));
		expect(pi.messages.filter((message) => message.details?.kind === "provider-failure")).toHaveLength(0);
	});

	test.serial("does not auto-import opencode Antigravity accounts at request time", async () => {
		const agentDir = tempDir();
		writeJson(path.join(agentDir, "auth.json"), {});
		writeOpencodeAccounts(path.join(agentDir, "opencode"), [
			{ email: "opencode@example.com", refreshToken: "opencode-refresh", projectId: "opencode-project", enabled: true },
		]);
		let fetchCalls = 0;
		(globalThis as any).fetch = async () => {
			fetchCalls += 1;
			throw new Error("fetch should not be called without an auth.json Antigravity account");
		};

		const { provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("No Antigravity OAuth account found in Pi auth");
		expect(fetchCalls).toBe(0);
		const auth = JSON.parse(fs.readFileSync(path.join(agentDir, "auth.json"), "utf-8"));
		expect(auth.antigravity).toBeUndefined();
	});

	test.serial("emits all-accounts-exhausted marker only after trying every account for the model", async () => {
		const agentDir = tempDir();
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		const streamAuthorizations: string[] = [];
		const tokenRefreshes: string[] = [];
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "https://oauth2.googleapis.com/token") {
				const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ""));
				expect(body.get("client_id")).toBe(testClientId);
				expect(body.get("client_secret")).toBe(testClientSecret);
				tokenRefreshes.push(body.get("refresh_token") ?? "");
				return new Response(JSON.stringify({ access_token: "access-1", expires_in: 3600 }), { status: 200, headers: { "content-type": "application/json" } });
			}
			if (url.includes("/v1internal:streamGenerateContent")) {
				streamAuthorizations.push(new Headers(init?.headers as HeadersInit).get("authorization") ?? "");
				return new Response("quota exceeded", { status: 429 });
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { pi, provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("ANTIGRAVITY_ALL_ACCOUNTS_EXHAUSTED");
		expect(result.errorMessage).toContain("model=gemini-3-flash-preview");
		expect(streamAuthorizations).toEqual(["Bearer access-0", "Bearer access-1"]);
		expect(tokenRefreshes).toEqual(["refresh-1"]);
		expect(pi.messages.filter((message) => message.details?.kind === "switch")).toHaveLength(1);
		expect(JSON.parse(fs.readFileSync(path.join(agentDir, "auth.json"), "utf-8")).antigravity.activeIndex).toBe(1);
	});

	test.serial("retries a capacity wave on the same account with backoff and succeeds without rotating", async () => {
		const agentDir = tempDir();
		process.env.PI_TOOLS_SUITE_ANTIGRAVITY_CAPACITY_RETRY_DELAYS_MS = "0,0,0";
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		const streamAuthorizations: string[] = [];
		let streamRequests = 0;
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "https://oauth2.googleapis.com/token") {
				throw new Error("a capacity wave must not trigger an account refresh");
			}
			if (url.includes("/v1internal:streamGenerateContent")) {
				streamRequests += 1;
				streamAuthorizations.push(new Headers(init?.headers as HeadersInit).get("authorization") ?? "");
				if (streamRequests <= 2) return new Response(JSON.stringify({ error: { code: 503, message: "No capacity available for model on the server", status: "UNAVAILABLE", details: [{ reason: "MODEL_CAPACITY_EXHAUSTED" }] } }), { status: 503 });
				return new Response('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}}\n\n', {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("stop");
		expect(result.content).toContainEqual(expect.objectContaining({ type: "text", text: "ok" }));
		// daily + prod endpoints answer 503 for the first attempt (2 requests), then the
		// retry on the same account succeeds on the first endpoint (1 request).
		expect(streamAuthorizations).toEqual(["Bearer access-0", "Bearer access-0", "Bearer access-0"]);
		expect(JSON.parse(fs.readFileSync(path.join(agentDir, "auth.json"), "utf-8")).antigravity.activeIndex).toBe(0);
	});

	test.serial("retries a capacity wave that the prod endpoint reports as a bare 429 RESOURCE_EXHAUSTED", async () => {
		const agentDir = tempDir();
		process.env.PI_TOOLS_SUITE_ANTIGRAVITY_CAPACITY_RETRY_DELAYS_MS = "0,0,0";
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		const streamAuthorizations: string[] = [];
		let attempts = 0;
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "https://oauth2.googleapis.com/token") {
				throw new Error("a capacity wave must not trigger an account refresh");
			}
			if (url.includes("/v1internal:streamGenerateContent")) {
				streamAuthorizations.push(new Headers(init?.headers as HeadersInit).get("authorization") ?? "");
				// Observed 2026-12-21: the daily endpoint blames capacity, the prod endpoint
				// repeats it as a bare 429 whose body looks exactly like a spent quota.
				if (url.startsWith("https://daily-cloudcode-pa.googleapis.com")) attempts += 1;
				if (attempts <= 2) {
					if (url.startsWith("https://daily-cloudcode-pa.googleapis.com")) {
						return new Response(JSON.stringify({ error: { code: 503, message: "No capacity available for model gemini-helium-low on the server", status: "UNAVAILABLE", details: [{ reason: "MODEL_CAPACITY_EXHAUSTED" }] } }), { status: 503 });
					}
					return new Response(JSON.stringify({ error: { code: 429, message: "Resource has been exhausted (e.g. check quota).", status: "RESOURCE_EXHAUSTED" } }), { status: 429 });
				}
				return new Response('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}}\n\n', {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("stop");
		expect(result.content).toContainEqual(expect.objectContaining({ type: "text", text: "ok" }));
		// Two failed attempts (daily + prod each), then the third attempt succeeds on daily.
		expect(streamAuthorizations).toEqual(["Bearer access-0", "Bearer access-0", "Bearer access-0", "Bearer access-0", "Bearer access-0"]);
		expect(JSON.parse(fs.readFileSync(path.join(agentDir, "auth.json"), "utf-8")).antigravity.activeIndex).toBe(0);
	});

	test.serial("retries a bare 429 once then rotates without claiming quota exhaustion", async () => {
		const agentDir = tempDir();
		process.env.PI_TOOLS_SUITE_ANTIGRAVITY_CAPACITY_RETRY_DELAYS_MS = "0,0,0";
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		const streamAuthorizations: string[] = [];
		const tokenRefreshes: string[] = [];
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "https://oauth2.googleapis.com/token") {
				const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ""));
				tokenRefreshes.push(body.get("refresh_token") ?? "");
				return new Response(JSON.stringify({ access_token: "access-1", expires_in: 3600 }), { status: 200, headers: { "content-type": "application/json" } });
			}
			if (url.includes("/v1internal:streamGenerateContent")) {
				streamAuthorizations.push(new Headers(init?.headers as HeadersInit).get("authorization") ?? "");
				return new Response(JSON.stringify({ error: { code: 429, message: "Resource has been exhausted (e.g. check quota).", status: "RESOURCE_EXHAUSTED" } }), { status: 429 });
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).not.toContain("ANTIGRAVITY_ALL_ACCOUNTS_EXHAUSTED");
		expect(result.errorMessage).toContain("ANTIGRAVITY_ROUTE_UNAVAILABLE");
		expect(result.errorMessage).toContain("check /usage");
		expect(streamAuthorizations).toEqual(["Bearer access-0", "Bearer access-0", "Bearer access-1"]);
		expect(tokenRefreshes).toEqual(["refresh-1"]);
	});

	test.serial("preserves capacity across bare 429s, but never masks a terminal 403", async () => {
		const agentDir = tempDir();
		process.env.PI_TOOLS_SUITE_ANTIGRAVITY_CAPACITY_RETRY_DELAYS_MS = "0,0";
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		const { provider, model } = await loadProvider(agentDir);
		for (const terminal of [429, 403]) {
			let calls = 0;
			(globalThis as any).fetch = async () => {
				calls++;
				if (calls === 1) return new Response("MODEL_CAPACITY_EXHAUSTED", { status: 429 });
				if (calls === 2) return new Response("RESOURCE_EXHAUSTED", { status: 429 });
				return new Response(terminal === 403 ? "VALIDATION_REQUIRED" : "RESOURCE_EXHAUSTED", { status: terminal });
			};
			const result = await runSimpleStream(provider, model);
			expect(result.errorMessage).toContain(terminal === 403 ? "VALIDATION_REQUIRED" : "ANTIGRAVITY_ROUTE_BUSY");
			expect(result.errorMessage).not.toContain("ALL_ACCOUNTS_EXHAUSTED");
			expect(calls).toBe(terminal === 403 ? 3 : 4);
		}
	});

	test.serial("reports a capacity wave without rotating accounts after backoff", async () => {
		const agentDir = tempDir();
		process.env.PI_TOOLS_SUITE_ANTIGRAVITY_CAPACITY_RETRY_DELAYS_MS = "0,0,0";
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		const streamAuthorizations: string[] = [];
		const tokenRefreshes: string[] = [];
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "https://oauth2.googleapis.com/token") {
				const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ""));
				tokenRefreshes.push(body.get("refresh_token") ?? "");
				return new Response(JSON.stringify({ access_token: "access-1", expires_in: 3600 }), { status: 200, headers: { "content-type": "application/json" } });
			}
			if (url.includes("/v1internal:streamGenerateContent")) {
				streamAuthorizations.push(new Headers(init?.headers as HeadersInit).get("authorization") ?? "");
				return new Response("server busy", { status: 503 });
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { pi, provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("ANTIGRAVITY_ROUTE_BUSY");
		expect(result.errorMessage).toContain("no free capacity for this route");
		expect(result.errorMessage).not.toContain("ALL_ACCOUNTS_EXHAUSTED");
		expect(streamAuthorizations).toEqual(Array<string>(8).fill("Bearer access-0"));
		expect(tokenRefreshes).toEqual([]);
		expect(pi.messages.filter((message) => message.details?.kind === "switch")).toHaveLength(0);
	});

	test.serial("stops retrying a capacity wave when the request is aborted", async () => {
		const agentDir = tempDir();
		process.env.PI_TOOLS_SUITE_ANTIGRAVITY_CAPACITY_RETRY_DELAYS_MS = "60000,60000,60000";
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		let streamRequests = 0;
		(globalThis as any).fetch = async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v1internal:streamGenerateContent")) {
				streamRequests += 1;
				return new Response("overloaded", { status: 503 });
			}
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { provider, model } = await loadProvider(agentDir);
		const controller = new AbortController();
		const stream = provider.streamSimple(model, { messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }] }, { signal: controller.signal });
		setTimeout(() => controller.abort(), 20);
		const result = await stream.result();

		expect(result.stopReason).toBe("aborted");
		// Only the first attempt (both endpoints) is sent; the 60 s backoff is interrupted.
		expect(streamRequests).toBe(2);
	});
});

describe.serial("Antigravity model catalog and live route mapping", () => {
	test.serial("registers only routes that answer on the free plan, without image-output models", async () => {
		const { modelDefinitions } = await import("../src/antigravity-auth/models.js");
		const ids = modelDefinitions.map((model: any) => model.id);

		expect(ids).toEqual([
			"antigravity-gemini-4-helium",
			"antigravity-gemini-4-hydrogen",
			"antigravity-gemini-4-hydrogen-sonar",
			"antigravity-gemini-3.8-flash",
			"antigravity-gemini-3.5-flash-lite",
			"antigravity-gemini-3.1-flash-lite",
			"antigravity-gemini-3-flash",
			// Gemini CLI mirror surface.
			"gemini-2.5-flash",
			"gemini-3-flash-preview",
		]);
		expect(ids.some((id: string) => id.includes("image"))).toBeFalse();
	});

	test.serial("routes every catalog model to a live route at every Pi thinking level", async () => {
		const { modelDefinitions } = await import("../src/antigravity-auth/models.js");
		const level = (thinkingLevel: string) => ({ thinkingLevel, includeThoughts: true });
		const budget = (thinkingBudget: number) => ({ thinkingBudget, includeThoughts: true });
		const lite = { undefined: level("low"), minimal: level("minimal"), low: level("low"), medium: level("medium"), high: level("high"), xhigh: level("high") };
		// A Gemini 4 tiered route: one backend route and thinking level per Pi level.
		const tiers = (prefix: string) => {
			const route = (l: string) => `${prefix}-${l}`;
			return {
				undefined: { route: route("low"), config: level("low") },
				minimal: { route: route("low"), config: level("low") },
				low: { route: route("low"), config: level("low") },
				medium: { route: route("medium"), config: level("medium") },
				high: { route: route("high"), config: level("high") },
				xhigh: { route: route("xhigh"), config: level("xhigh") },
			};
		};
		const flat = (route: string, configs: Record<string, unknown>) => Object.fromEntries(Object.entries(configs).map(([l, config]) => [l, { route, config }]));
		const expected: Record<string, Record<string, { route: string; config: unknown }>> = {
			// Helium's backend route has no "4-", unlike its catalog id.
			"antigravity-gemini-4-helium": tiers("gemini-helium"),
			"antigravity-gemini-4-hydrogen": tiers("gemini-4-hydrogen"),
			"antigravity-gemini-4-hydrogen-sonar": flat("gemini-4-hydrogen-sonar", { undefined: level("low"), minimal: level("low"), low: level("low"), medium: level("medium"), high: level("high"), xhigh: level("high") }),
			// The free plan serves 3.8 Flash through one tiered route.
			"antigravity-gemini-3.8-flash": flat("gemini-3.8-flash-tiered", { undefined: level("medium"), minimal: level("low"), low: level("low"), medium: level("medium"), high: level("high"), xhigh: level("high") }),
			"antigravity-gemini-3.5-flash-lite": flat("gemini-3.5-flash-lite", lite),
			"antigravity-gemini-3.1-flash-lite": flat("gemini-3.1-flash-lite", lite),
			"antigravity-gemini-3-flash": flat("gemini-3-flash", lite),
			"gemini-3-flash-preview": flat("gemini-3-flash", lite),
			"gemini-2.5-flash": flat("gemini-2.5-flash", { undefined: budget(8192), minimal: budget(8192), low: budget(8192), medium: budget(16384), high: budget(32768), xhigh: budget(32768) }),
		};

		expect(Object.keys(expected).sort()).toEqual(modelDefinitions.map((model: any) => model.id).sort());
		for (const [id, levels] of Object.entries(expected)) {
			for (const reasoning of [undefined, "minimal", "low", "medium", "high", "xhigh"]) {
				const payload = await buildAntigravityPayload(id, { reasoning });
				const { route, config } = levels[String(reasoning)];
				expect(payloadModel(payload)).toBe(route);
				expect(payloadThinkingConfig(payload)).toEqual(config);
			}
		}
	});

	test.serial("refuses a model without a registered live route instead of sending it", async () => {
		for (const id of ["antigravity-gemini-3.5-flash", "antigravity-gemini-3.7-flash", "antigravity-gemini-3.1-pro", "antigravity-claude-sonnet-4-6-thinking", "antigravity-gpt-oss-120b-medium", "gemini-3.1-pro-preview", "antigravity-gemini-4-neon"]) {
			await expect(buildAntigravityPayload(id)).rejects.toThrow(`No live Antigravity route is registered for model "${id}"`);
		}
	});
});

describe.serial("Antigravity retired-model notices", () => {
	test.serial("detects only a standalone retirement notice", async () => {
		const { retiredModelNotice } = await import("../src/antigravity-auth/retired.js");
		const notice = "Gemini 3.5 Flash is no longer available. Please switch to Gemini 3.7 Flash in the latest version of Antigravity.";
		const text = (value: string) => ({ type: "text", text: value });

		// The notice may be split across SSE chunks and lines.
		expect(retiredModelNotice([text("Gemini 3.5 Flash is no longer"), text(" available.\n Please switch to Gemini 3.7 Flash in the latest version of Antigravity.")] as any)).toBe(notice);
		expect(retiredModelNotice([] as any)).toBeUndefined();
		expect(retiredModelNotice([text("OK")] as any)).toBeUndefined();
		// A longer answer that merely quotes the notice is still an answer.
		expect(retiredModelNotice([text(`${notice} ${"Details follow. ".repeat(40)}`)] as any)).toBeUndefined();
		// A tool call is a result even when its text mentions the notice.
		expect(retiredModelNotice([text(notice), { type: "toolCall", id: "call_1", name: "read", arguments: {} }] as any)).toBeUndefined();
	});

	test.serial("explains a retired route with the upstream registry state and guidance", async () => {
		const { retiredModelError } = await import("../src/antigravity-auth/retired.js");
		const { RETIRED_AGY_MODEL_MESSAGE, isRetiredAgyModel } = await import("@cortexkit/antigravity-auth-core");

		expect(isRetiredAgyModel("gemini-3.5-flash-low")).toBe(true);
		expect(isRetiredAgyModel("gemini-3-flash")).toBe(false);
		const known = retiredModelError("antigravity-gemini-3.5-flash", "gemini-3.5-flash-low", "notice");
		const unknown = retiredModelError("antigravity-gemini-3-flash", "gemini-3-flash", "notice");
		expect(known.message).toContain("already lists this route as retired");
		expect(unknown.message).toContain("does not list this route as retired yet");
		for (const message of [known.message, unknown.message]) {
			expect(message).toContain(RETIRED_AGY_MODEL_MESSAGE);
			expect(message).toContain('"notice"');
		}
		expect(unknown.message).toContain('route "gemini-3-flash" (model "antigravity-gemini-3-flash")');
		expect(unknown.message).toContain("antigravity-gemini-4-hydrogen-sonar");
	});

	test.serial("fails a stream that carries a retirement notice without rotating accounts", async () => {
		const agentDir = tempDir();
		writeJson(path.join(agentDir, "auth.json"), { antigravity: antigravityCredential() });
		let streamRequests = 0;
		(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/v1internal:streamGenerateContent")) {
				streamRequests += 1;
				expect(String(init?.body)).toContain('"model":"gemini-3-flash"');
				const events = [
					{ response: { candidates: [{ content: { role: "model", parts: [{ text: "Gemini 3.5 Flash is no longer available." }] } }] } },
					{ response: { candidates: [{ content: { role: "model", parts: [{ text: " Please switch to Gemini 3.7 Flash in the latest version of Antigravity." }] }, finishReason: "STOP" }] } },
				];
				return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { status: 200 });
			}
			// No token refresh and no next-account failover: an HTTP 200 notice is
			// not an account failure.
			throw new Error(`Unexpected fetch ${url}`);
		};

		const { provider, model } = await loadProvider(agentDir);
		const result = await runSimpleStream(provider, model);

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain('Antigravity model is retired: route "gemini-3-flash"');
		expect(result.errorMessage).toContain("no longer available");
		expect(result.content).toEqual([]);
		expect(streamRequests).toBe(1);
	});
});
