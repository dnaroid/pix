import { describe, expect, it, vi } from "vitest";
import { createElicitationStore } from "../app/elicitation.svelte";
import { createSessionActivityStore } from "../app/session-activity.svelte";
import { AcpClient, type AcpTransportHandlers } from "./acp-client";
import { PIX_SESSION_CATALOG_CHANGED_METHOD } from "../../../acp/src/acp/session-catalog-contract";

function project() {
  const dialogs = createElicitationStore({ activeSessionId: () => null, cancelQuestionImageOperation: vi.fn() });
  const activity = createSessionActivityStore();
  return {
    dialogs, onElicitation: dialogs.request, onSessionUpdate: vi.fn(), onSessionState: vi.fn(),
    onQueueState: vi.fn(), onQueueConsumed: vi.fn(), onForkReady: vi.fn(), onSessionCatalogChanged: vi.fn(),
    onProjectControl: vi.fn(async () => ({ ok: true as const })),
    onBeginActivityRequest: activity.beginRequest, onCompleteActivityRequest: activity.completeRequest,
    onCancelActivityRequest: activity.cancelRequest, onOpenActivity: activity.open,
  };
}

const confirm = {
  mode: "form", elicitationId: "same", message: "Continue?",
  requestedSchema: { properties: { value: { type: "boolean", _meta: { "_pix/ui-kind": "confirm" } } } },
};

function reply0(sent: { id: number }[], receive: (message: object) => void) {
  receive({ id: sent[1]!.id, result: {} });
}

async function fixture() {
  const a = project(), b = project();
  const projects = new Map([["/a", a], ["/b", b]]);
  const fallback = project();
  const onExit = vi.fn();
  let wire!: AcpTransportHandlers;
  const sent: { id: number; method: string; params: { sessionId: string; _meta: Record<string, string> }; result?: unknown }[] = [];
  const client = new AcpClient({
    start: async (handlers) => { wire = handlers; },
    stop: async () => {},
    send: async (line) => { sent.push(JSON.parse(line)); },
  }, { ...fallback, projectForWorkspace: (cwd) => projects.get(cwd), onExit });
  const receive = (message: object) => wire.onLine(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const reply = (id: number, result: unknown) => receive({ id, result });
  const event = (method: string, params: object, id?: number) => receive({ method, params, id });
  const ask = (id: number, scope: object) => event("elicitation/create", { ...confirm, ...scope }, id);
  const answer = (id: number) => sent.find((item) => item.id === id && !item.method)?.result;
  const start = client.start();
  await Promise.resolve();
  await Promise.resolve();
  reply(sent[0]!.id, { protocolVersion: 1, agentCapabilities: {} });
  await start;
  return { client, wire, projects, a, b, fallback, sent, receive, reply, event, ask, answer, onExit };
}

describe("one ACP generation with multiple project openings", () => {
  it("serves project control only for the project that owns the session", async () => {
    const { client, a, b, fallback, sent, event, reply, answer } = await fixture();
    try {
      const loading = client.loadSession("B", "/b");
      const owned = { sessionId: "B", _meta: sent[1]!.params._meta };
      reply(sent[1]!.id, {});
      await loading;
      event("pix/project/control", { ...owned, action: "init-git" }, 900);
      event("pix/project/control", { sessionId: "B", action: "init-git" }, 901);
      event("pix/project/control", { ...owned, action: "remove-git" }, 902);
      await vi.waitFor(() => expect(answer(902)).toMatchObject({ ok: false }));
      expect(answer(900)).toEqual({ ok: true });
      expect(answer(901)).toMatchObject({ ok: false });
      expect(b.onProjectControl).toHaveBeenCalledExactlyOnceWith({ action: "init-git" }, expect.any(AbortSignal));
      expect(a.onProjectControl).not.toHaveBeenCalled();
      expect(fallback.onProjectControl).not.toHaveBeenCalled();
    } finally { await client.dispose(); }
  });
  it("retires only confirmed session routes for the releasing opening", async () => {
    const { client, a, b, sent, event, reply } = await fixture();
    try {
      const first = client.loadSession("A", "/a");
      const second = client.loadSession("B", "/b");
      const A = { sessionId: "A", _meta: sent[1]!.params._meta };
      const B = { sessionId: "B", _meta: sent[2]!.params._meta };
      reply(sent[1]!.id, {});
      reply(sent[2]!.id, {});
      await Promise.all([first, second]);
      const release = client.releaseWorkspace("/a", a);
      expect(sent[3]).toMatchObject({ method: "pix/releaseWorkspace", params: { cwd: "/a" } });
      reply(sent[3]!.id, { released: false, releasedSessionIds: ["A", "B"] });
      await release;
      event("session/update", A);
      event("session/update", B);
      expect(a.onSessionUpdate).not.toHaveBeenCalled();
      expect(b.onSessionUpdate).toHaveBeenCalledOnce();
    } finally { await client.dispose(); }
  });
  it("routes simultaneous pre-response new/fork confirmations, streams and background events without using the visible project", async () => {
    const { client, a, b, sent, event, ask, reply, answer, fallback } = await fixture();
    try {
      const first = client.newSession("/a");
      const second = client.forkSession("source", "/b", "entry");
      const A = { sessionId: "A", _meta: sent[1]!.params._meta };
      const B = { sessionId: "B", _meta: sent[2]!.params._meta };
      expect(A._meta["pix.activityOwner"]).not.toEqual(B._meta["pix.activityOwner"]);
      ask(101, A);
      ask(102, B);
      event("session/update", A);
      expect(a.onSessionUpdate).toHaveBeenCalledOnce();
      expect(b.onSessionUpdate).not.toHaveBeenCalled();
      b.dialogs.answerForm(b.dialogs.pendingBySession.get("B")!, true);
      expect(a.dialogs.pendingBySession.has("A")).toBe(true);
      a.dialogs.answerForm(a.dialogs.pendingBySession.get("A")!, false);
      reply(sent[2]!.id, { sessionId: "B" });
      reply(sent[1]!.id, { sessionId: "A" });
      await Promise.all([first, second]);
      expect(answer(102)).toEqual({ action: "accept", content: { value: true } });
      expect(answer(101)).toEqual({ action: "cancel" });
      event("pix/session-state", { sessionId: "B", activityOwner: B._meta["pix.activityOwner"], channel: "state", data: {} });
      event("pix/session/queue_state", { ...A, items: [] });
      event("pix/session/queue_consumed", { ...B, message: { id: "m", promptText: "B", displayText: "B", images: [] } });
      event("pix/session/fork_ready", { ...A, sourceSessionId: "A", sessionId: "child", cwd: "/a" });
      event("pix/session/fork_ready", { ...A, sourceSessionId: "A", sessionId: "child", cwd: "/b" });
      event(PIX_SESSION_CATALOG_CHANGED_METHOD, { cwd: "/a" });
      event("session/update", { sessionId: "unknown" });
      event("session/update", { ...B, sessionId: "A" });
      expect(a.onSessionUpdate).toHaveBeenCalledOnce();
      expect(b.onSessionState).toHaveBeenCalledOnce();
      expect(a.onQueueState).toHaveBeenCalledOnce();
      expect(b.onQueueConsumed).toHaveBeenCalledOnce();
      expect(a.onForkReady).toHaveBeenCalledOnce();
      expect(a.onSessionCatalogChanged).toHaveBeenCalledWith("/a");
      expect(fallback.onSessionUpdate).not.toHaveBeenCalled();
      expect(fallback.dialogs.pendingBySession.size).toBe(0);
    } finally { await client.dispose(); }
  });

  it("cancels the exact Registry dialog on parent abort and rejects late requests", async () => {
    const { client, a, b, sent, ask, answer } = await fixture();
    const left = new AbortController(), right = new AbortController();
    const first = client.registryAction("/a", { action: "refresh" }, left.signal);
    const second = client.registryAction("/b", { action: "refresh" }, right.signal);
    const scope = (index: number) => ({ _meta: { "pix.parentRequestId": sent[index]!.id } });
    try {
      ask(101, scope(1));
      ask(102, scope(2));
      expect(a.dialogs.pendingUnscoped).not.toBeNull();
      left.abort();
      await expect(first).rejects.toThrow();
      expect(a.dialogs.pendingUnscoped).toBeNull();
      expect(b.dialogs.pendingUnscoped).not.toBeNull();
      ask(103, scope(1));
      b.dialogs.answerForm(b.dialogs.pendingUnscoped, true);
      right.abort();
      await expect(second).rejects.toThrow();
      for (const id of [101, 102, 103]) expect(answer(id)).toEqual({ action: "cancel" });
    } finally { await client.dispose(); }
  });

  it("shares one replay, retires its dialog on close and changes the token even within one opening", async () => {
    const { client, a, sent, event, ask, reply, answer } = await fixture();
    try {
      const first = client.loadSession("saved", "/a");
      const also = client.loadSession("saved", "/a");
      expect(sent.filter((item) => item.method === "session/load")).toHaveLength(1);
      const original = sent[1]!;
      reply(original.id, {});
      await Promise.all([first, also]);
      ask(101, original.params);
      expect(a.dialogs.pendingBySession.has("saved")).toBe(true);
      const closing = client.closeSession("saved");
      expect(a.dialogs.pendingBySession.size).toBe(0);
      reply(sent.at(-1)!.id, {});
      await closing;
      const loading = client.loadSession("saved", "/a");
      const current = sent.at(-1)!;
      expect(current.params._meta["pix.activityOwner"]).not.toBe(original.params._meta["pix.activityOwner"]);
      event("session/update", original.params);
      event("session/update", current.params);
      reply(current.id, {});
      await loading;
      expect(a.onSessionUpdate).toHaveBeenCalledExactlyOnceWith(current.params);
      expect(answer(101)).toEqual({ action: "cancel" });
    } finally { await client.dispose(); }
  });

  it("keeps the owner of a session whose close failed, so events and a retried project close still reach it", async () => {
    const { client, a, sent, event, receive } = await fixture();
    try {
      const load = client.loadSession("saved", "/a");
      reply0(sent, receive);
      await load;
      const params = sent[1]!.params;
      const closing = client.closeProject("/a", a);
      receive({ id: sent.at(-1)!.id, error: { code: -32000, message: "busy" } });
      expect(await closing).toHaveLength(1);
      event("session/update", params);
      expect(a.onSessionUpdate).toHaveBeenCalledExactlyOnceWith(params);
      const retry = client.closeProject("/a", a);
      expect(sent.at(-1)!.method).toBe("session/close");
      receive({ id: sent.at(-1)!.id, result: {} });
      expect(await retry).toEqual([]);
    } finally { await client.dispose(); }
  });

  it("checks the opening again at send time, even after the answer promise has settled", async () => {
    const { client, a, sent, ask, reply, answer } = await fixture();
    try {
      const load = client.loadSession("saved", "/a");
      reply(sent[1]!.id, {});
      await load;
      ask(101, sent[1]!.params);
      a.dialogs.answerForm(a.dialogs.pendingBySession.get("saved")!, true);
      await Promise.resolve();
      client.releaseProject(a);
      await new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
      expect(answer(101)).toEqual({ action: "cancel" });
    } finally { await client.dispose(); }
  });

  it("fences same-id reload, stale answer, stale generation and a late creation after reopen", async () => {
    const { client, projects, a, sent, reply, event, ask, answer, wire, onExit } = await fixture();
    try {
      const load = client.loadSession("saved", "/a");
      const old = { sessionId: "saved", _meta: sent[1]!.params._meta };
      event("session/update", old);
      reply(sent[1]!.id, {});
      await load;
      expect(a.onSessionUpdate).toHaveBeenCalledOnce();
      ask(101, old);
      a.dialogs.answerForm(a.dialogs.pendingBySession.get("saved")!, true);
      const closed = client.closeSession("saved");
      const close = sent.at(-1)!;
      client.releaseProject(a);
      const fresh = project();
      projects.set("/a", fresh);
      const reopen = client.loadSession("saved", "/a");
      expect(sent.at(-1)).toBe(close);
      reply(close.id, {});
      await closed;
      const next = sent.filter((s) => s.method === "session/load").at(-1)!;
      reply(next.id, {});
      await reopen;
      expect(answer(101)).toEqual({ action: "cancel" });
      event("session/update", old);
      const current = { ...old, _meta: next.params._meta };
      event("session/update", current);
      expect(fresh.onSessionUpdate).toHaveBeenCalledExactlyOnceWith(current);
      const pending = client.newSession("/a");
      client.releaseProject(fresh);
      projects.set("/a", project());
      reply(sent.at(-1)!.id, { sessionId: "orphan" });
      await Promise.resolve();
      expect(sent.at(-1)).toMatchObject({ method: "session/close", params: { sessionId: "orphan" } });
      reply(sent.at(-1)!.id, {});
      await expect(pending).rejects.toThrow(/closed/);
      wire.onExit({ generation: 1, requested: false, code: 1, success: false, error: null });
      event(PIX_SESSION_CATALOG_CHANGED_METHOD, { cwd: "/a" });
      expect(onExit).toHaveBeenCalledOnce();
      expect(projects.get("/a")!.onSessionCatalogChanged).not.toHaveBeenCalled();
    } finally { await client.dispose(); }
  });
});
