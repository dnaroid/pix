import assert from "node:assert/strict";
import { test } from "node:test";

import {
	PIX_GIT_ASSIST_METHOD,
	PIX_LSP_CONTROL_METHOD,
	PIX_CLEAR_TODOS_METHOD,
	PIX_DRAFT_CONFIG_METHOD,
	PIX_MODEL_ROUTING_STATUS_METHOD,
	PIX_MODEL_ROUTE_METHOD,
	PIX_REGISTRY_ACTION_METHOD,
	PIX_REGISTRY_DIFF_METHOD,
	PIX_TOOL_RESULT_METHOD,
	parseDesktopDraftConfigRequest,
	parseDesktopAgentControlRequest,
	parseDesktopModelRoutingStatusRequest,
	parseDesktopModelRouteRequest,
	parseDesktopGitAssistantRequest,
	parseDesktopLspControlRequest,
	parseDesktopRegistryActionRequest,
	parseDesktopRegistryDiffRequest,
	parseDesktopToolResultRequest,
} from "../src/acp/desktop-commands.js";

test("desktop agent control accepts explicit pending-pause withdrawal", () => {
	assert.deepEqual(parseDesktopAgentControlRequest({ sessionId: "session-1", action: "cancel-pause" }), {
		sessionId: "session-1", action: "cancel-pause",
	});
	assert.throws(() => parseDesktopAgentControlRequest({ sessionId: "session-1", action: "resume" }));
	assert.throws(() => parseDesktopAgentControlRequest({ sessionId: "", action: "cancel-pause" }));
});

test("desktop draft config is workspace-scoped and does not require a session id", () => {
	assert.equal(PIX_DRAFT_CONFIG_METHOD, "pix/session/draft_config");
	assert.deepEqual(parseDesktopDraftConfigRequest({ cwd: "/workspace", sessionId: "ignored" }), {
		cwd: "/workspace",
	});
	assert.deepEqual(parseDesktopDraftConfigRequest({
		cwd: "/workspace",
		modelRef: "openai-codex/gpt-5.6-sol",
		thinkingLevel: "high",
		refreshModelUsage: true,
	}), {
		cwd: "/workspace",
		modelRef: "openai-codex/gpt-5.6-sol",
		thinkingLevel: "high",
		refreshModelUsage: true,
	});
	assert.throws(() => parseDesktopDraftConfigRequest({ cwd: "" }));
	assert.throws(() => parseDesktopDraftConfigRequest({ cwd: "/workspace", refreshModelUsage: "yes" }));
	assert.deepEqual(parseDesktopDraftConfigRequest({ cwd: "/workspace", includeUsageCache: true }), { cwd: "/workspace", includeUsageCache: true });
	assert.throws(() => parseDesktopDraftConfigRequest({ cwd: "/workspace", includeUsageCache: "yes" }));
	assert.throws(() => parseDesktopDraftConfigRequest({}));
});

test("bulk project resource push is workspace-scoped without resource or artifact selection", () => {
	assert.deepEqual(parseDesktopRegistryActionRequest({ cwd: "/workspace", action: "push-project-resources" }), {
		cwd: "/workspace", action: "push-project-resources",
	});
	assert.throws(() => parseDesktopRegistryActionRequest({ cwd: "", action: "push-project-resources" }));
});

test("desktop model routing is workspace-scoped and validates first-prompt metadata", () => {
	assert.equal(PIX_MODEL_ROUTING_STATUS_METHOD, "pix/model/routing_status");
	assert.deepEqual(parseDesktopModelRoutingStatusRequest({ cwd: "/workspace" }), { cwd: "/workspace" });
	assert.throws(() => parseDesktopModelRoutingStatusRequest({ cwd: "" }));
	assert.equal(PIX_MODEL_ROUTE_METHOD, "pix/model/route");
	assert.deepEqual(parseDesktopModelRouteRequest({
		cwd: "/workspace",
		prompt: "Implement the subsystem",
		attachmentCount: 2,
	}), {
		cwd: "/workspace",
		prompt: "Implement the subsystem",
		attachmentCount: 2,
	});
	assert.deepEqual(parseDesktopModelRouteRequest({
		cwd: "/workspace",
		prompt: "",
		attachmentCount: 1.9,
	}), {
		cwd: "/workspace",
		prompt: "",
		attachmentCount: 1,
	});
	assert.throws(() => parseDesktopModelRouteRequest({ cwd: "", prompt: "x", attachmentCount: 0 }));
	assert.throws(() => parseDesktopModelRouteRequest({ cwd: "/workspace", prompt: "x", attachmentCount: -1 }));
	assert.throws(() => parseDesktopModelRouteRequest({ cwd: "/workspace", prompt: "x", attachmentCount: "1" }));
});

test("desktop tool-result lazy route is session/tool-call scoped and drops arbitrary path-like extras", () => {
	assert.equal(PIX_TOOL_RESULT_METHOD, "pix/session/tool_result");
	assert.deepEqual(parseDesktopToolResultRequest({
		sessionId: "session-1",
		toolCallId: "tool-1",
		path: "/tmp/pi-bash-not-a-route.log",
		fullOutputPath: "/tmp/pi-ast-grep-not-a-route/output.txt",
	}), {
		sessionId: "session-1",
		toolCallId: "tool-1",
	});
	assert.throws(() => parseDesktopToolResultRequest({ sessionId: "session-1", toolCallId: "" }));
	assert.throws(() => parseDesktopToolResultRequest({ toolCallId: "tool-1" }));
});

test("desktop todo clear is a private session-scoped command", () => {
	assert.equal(PIX_CLEAR_TODOS_METHOD, "pix/session/clear_todos");
});

test("desktop LSP monitoring rejects process and trust controls", () => {
	assert.equal(PIX_LSP_CONTROL_METHOD, "pix/session/lsp_control");
	assert.deepEqual(parseDesktopLspControlRequest({ sessionId: "s1", action: "status" }), { sessionId: "s1", action: "status" });
	for (const action of ["start", "stop", "restart", "trust"]) {
		assert.throws(() => parseDesktopLspControlRequest({ sessionId: "s1", action, id: "ts", root: "/workspace" }), /only supports status/);
	}
	assert.throws(() => parseDesktopLspControlRequest({ sessionId: "s1", action: "launch" }));
	assert.throws(() => parseDesktopLspControlRequest({ sessionId: "s1", action: "start", id: "" }));
	assert.throws(() => parseDesktopLspControlRequest({ sessionId: "s1", action: "stop", root: " " }));
});

test("desktop registry actions are workspace-scoped and validate resource/project targets", () => {
	for (const action of ["set-agent-model", "reset-agent-model"]) {
		const request = { cwd: "/workspace", action, type: "agent", name: "reviewer", ...(action === "set-agent-model" ? { model: "openai/model:high" } : {}) };
		assert.deepEqual(parseDesktopRegistryActionRequest(request), request);
		assert.throws(() => parseDesktopRegistryActionRequest({ ...request, type: "skill" }));
		assert.throws(() => parseDesktopRegistryActionRequest({ ...request, name: "../bad" }));
	}
	for (const model of ["pix:auto", "", "bad ref/model", "provider/model:invalid", null]) {
		assert.throws(() => parseDesktopRegistryActionRequest({ cwd: "/workspace", action: "set-agent-model", type: "agent", name: "reviewer", model }));
	}
	assert.equal(PIX_REGISTRY_ACTION_METHOD, "pix/registry/action");
	assert.deepEqual(parseDesktopRegistryActionRequest({ cwd: "/workspace", action: "refresh", sessionId: "ignored" }), {
		cwd: "/workspace",
		action: "refresh",
	});
	assert.deepEqual(parseDesktopRegistryActionRequest({ cwd: "/workspace", action: "configure" }), {
		cwd: "/workspace",
		action: "configure",
	});
	assert.deepEqual(parseDesktopRegistryActionRequest({
		cwd: "/workspace",
		action: "update",
		type: "skill",
		name: "pdf",
	}), {
		cwd: "/workspace",
		action: "update",
		type: "skill",
		name: "pdf",
	});
	assert.deepEqual(parseDesktopRegistryActionRequest({
		cwd: "/workspace",
		action: "pull-project",
		scope: "plans",
	}), {
		cwd: "/workspace",
		action: "pull-project",
		scope: "plans",
	});
	for (const action of ["push-project", "pull-project", "sync-project"] as const) {
		assert.throws(() => parseDesktopRegistryActionRequest({ cwd: "/workspace", action, scope: "todo" }));
		assert.deepEqual(parseDesktopRegistryActionRequest({ cwd: "/workspace", action, scope: "workspace" }), {
			cwd: "/workspace",
			action,
			scope: "workspace",
		});
	}
	assert.throws(() => parseDesktopRegistryActionRequest({ action: "refresh" }));
	for (const action of ["tags", "make-local", "toggle-scope", "install-global"] as const) {
		for (const type of ["skill", "agent"] as const) {
			assert.deepEqual(parseDesktopRegistryActionRequest({ cwd: "/workspace", action, type, name: "demo" }), {
				cwd: "/workspace", action, type, name: "demo",
			});
			assert.throws(() => parseDesktopRegistryActionRequest({ cwd: "/workspace", action, type, name: "../bad" }));
		}
	}
	assert.throws(() => parseDesktopRegistryActionRequest({ cwd: "/workspace", action: "remove", type: "skill", name: "../bad" }));
	const restore = { cwd: "/workspace", action: "restore", type: "agent", name: "helper", revision: "0123abcd" };
	assert.deepEqual(parseDesktopRegistryActionRequest({ ...restore, extra: true }), restore);
	const preview = { ...restore, action: "history", generation: "f".repeat(64) };
	assert.deepEqual(parseDesktopRegistryActionRequest(preview), preview);
	assert.throws(() => parseDesktopRegistryActionRequest({ ...preview, generation: undefined }));
	assert.throws(() => parseDesktopRegistryActionRequest({ ...restore, generation: "bad" }));
	for (const revision of [undefined, "", "HEAD~1", "main", "0123", "--force", "0123abcd ".repeat(2)]) {
		assert.throws(() => parseDesktopRegistryActionRequest({ ...restore, revision }));
	}
	assert.throws(() => parseDesktopRegistryActionRequest({ cwd: "/workspace", action: "pull-project", scope: "skills" }));
});

test("desktop registry diff is workspace-scoped and validates one reusable resource target", () => {
	assert.equal(PIX_REGISTRY_DIFF_METHOD, "pix/registry/diff");
	assert.deepEqual(parseDesktopRegistryDiffRequest({
		cwd: "/workspace",
		type: "skill",
		name: "pdf",
		sessionId: "ignored",
	}), {
		cwd: "/workspace",
		type: "skill",
		name: "pdf",
		mode: "compare",
	});
	assert.deepEqual(parseDesktopRegistryDiffRequest({ cwd: "/workspace", type: "agent", name: "reviewer.v2", mode: "merge" }), {
		cwd: "/workspace",
		type: "agent",
		name: "reviewer.v2",
		mode: "merge",
	});
	assert.throws(() => parseDesktopRegistryDiffRequest({ type: "skill", name: "pdf" }));
	assert.throws(() => parseDesktopRegistryDiffRequest({ cwd: "", type: "skill", name: "pdf" }));
	assert.throws(() => parseDesktopRegistryDiffRequest({ cwd: "/workspace", type: "project", name: "tasks" }));
	assert.throws(() => parseDesktopRegistryDiffRequest({ cwd: "/workspace", name: "pdf" }));
	assert.throws(() => parseDesktopRegistryDiffRequest({ cwd: "/workspace", type: "skill" }));
	assert.throws(() => parseDesktopRegistryDiffRequest({ cwd: "/workspace", type: "skill", name: "../bad" }));
	assert.throws(() => parseDesktopRegistryDiffRequest({ cwd: "/workspace", type: "skill", name: "-leading" }));
});

test("desktop Git assistant accepts bounded review and commit-message diffs", () => {
	assert.equal(PIX_GIT_ASSIST_METHOD, "pix/git/assist");
	assert.deepEqual(parseDesktopGitAssistantRequest({
		cwd: "/tmp/project",
		kind: "review",
		diff: "diff --git a/a.ts b/a.ts\n+const ready = true;",
	}), {
		cwd: "/tmp/project",
		kind: "review",
		diff: "diff --git a/a.ts b/a.ts\n+const ready = true;",
	});
	assert.deepEqual(parseDesktopGitAssistantRequest({
		cwd: "/tmp/project",
		kind: "commit-message",
		diff: "+feature",
	}), {
		cwd: "/tmp/project",
		kind: "commit-message",
		diff: "+feature",
	});
	assert.throws(() => parseDesktopGitAssistantRequest({ cwd: "", kind: "review", diff: "+x" }));
	assert.throws(() => parseDesktopGitAssistantRequest({ cwd: "/tmp/project", kind: "review", diff: "" }));
	assert.throws(() => parseDesktopGitAssistantRequest({ cwd: "/tmp/project", kind: "other", diff: "+x" }));
	assert.throws(() => parseDesktopGitAssistantRequest({ cwd: "/tmp/project", kind: "review", diff: "x".repeat(200_001) }));
});

test("migration preview accepts only bounded lists of absolute paths", () => {
	const request = { cwd: "/p", action: "migration-preview", projects: ["/p"] };
	assert.deepEqual(parseDesktopRegistryActionRequest(request), request);
	for (const projects of [[".."], [null], Array(101).fill("/p")]) {
		assert.throws(() => parseDesktopRegistryActionRequest({ ...request, projects }));
	}
});

test("Registry batch requires one action, safe unique names and reviewed revisions", () => {
	const item = { action: "link", type: "skill", name: "demo", scope: "global" };
	const request = { cwd: "/p", action: "batch", generation: "a".repeat(64), items: [item] };
	assert.deepEqual(parseDesktopRegistryActionRequest(request), request);
	for (const items of [[], [item, item], [item, { ...item, name: "other", action: "unlink" }],
		[{ ...item, action: "restore" }], [{ ...item, name: "../a" }], [{ ...item, scope: "project" }]]) {
		assert.throws(() => parseDesktopRegistryActionRequest({ ...request, items }));
	}
});
