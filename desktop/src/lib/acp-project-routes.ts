import type { CreateElicitationRequest, CreateElicitationResponse, LoadSessionResponse } from "@agentclientprotocol/sdk";
import { parseProjectControlAction, type ProjectControlResponse } from "../../../acp/src/acp/project-control-contract";
import type { AcpClientHandlers, AcpProjectHandlers } from "./acp-client-types";
import { AcpGuardedResponse } from "./acp-json-rpc";
import { isRecord } from "./acp-response-parsers";

export type RequestRoute = {
  project: AcpProjectHandlers;
  cwd: string;
  signal: AbortSignal;
  abort: () => void;
};

type SessionRoute = RequestRoute & { token: string; sessionId?: string; loading?: Promise<LoadSessionResponse> };

function sessionRoute(project: AcpProjectHandlers, cwd: string, sessionId?: string): SessionRoute {
  const controller = new AbortController();
  return { project, token: crypto.randomUUID(), cwd, sessionId, signal: controller.signal, abort: () => controller.abort() };
}

/** One table per transport generation. Only outgoing requests establish ownership. */
export class AcpProjectRoutes {
  private readonly pending = new Map<string, SessionRoute>();
  private readonly sessions = new Map<string, SessionRoute>();
  private readonly registry = new Set<RequestRoute>();
  private readonly closing = new Map<string, Promise<unknown>>();
  private disposed = false;

  constructor(private readonly handlers: AcpClientHandlers, private readonly forgetPrompt: (id: string) => void) {}

  project(cwd: string): AcpProjectHandlers | undefined {
    if (this.disposed) return undefined;
    return this.handlers.projectForWorkspace ? this.handlers.projectForWorkspace(cwd) : this.handlers;
  }

  private requireProject(cwd: string): AcpProjectHandlers {
    const project = this.project(cwd);
    if (!project) throw new Error("Project is no longer open");
    return project;
  }

  private current(route: RequestRoute): boolean {
    return !route.signal.aborted && this.project(route.cwd) === route.project;
  }

  registryRequest(cwd: string): RequestRoute {
    const controller = new AbortController();
    const route = {
      cwd, project: this.requireProject(cwd), signal: controller.signal,
      abort: () => { this.registry.delete(route); controller.abort(); },
    };
    this.registry.add(route);
    return route;
  }

  async create<T extends { sessionId: string }>(
    cwd: string, send: (token?: string) => Promise<T>, discard: (id: string) => Promise<unknown>,
  ): Promise<T> {
    const project = this.requireProject(cwd);
    if (!this.handlers.projectForWorkspace && !project.onBeginActivityRequest) return send();
    const route = sessionRoute(project, cwd);
    const { token } = route;
    this.pending.set(token, route);
    try {
      project.onBeginActivityRequest?.(token);
      const result = await send(token);
      const id = result.sessionId;
      if (!id || (route.sessionId && route.sessionId !== id) || this.sessions.has(id)) {
        throw new Error("Conflicting ACP session identity");
      }
      if (!this.current(route)) {
        if (!this.disposed) await discard(id);
        throw new Error("Project closed during session creation");
      }
      route.sessionId = id;
      if (this.handlers.projectForWorkspace) this.sessions.set(id, route);
      project.onCompleteActivityRequest?.(token, id);
      return result;
    } finally {
      this.pending.delete(token);
      if (!route.sessionId || this.sessions.get(route.sessionId) !== route) route.abort();
      project.onCancelActivityRequest?.(token);
    }
  }

  async load(sessionId: string, cwd: string, send: (token?: string) => Promise<LoadSessionResponse>): Promise<LoadSessionResponse> {
    const project = this.requireProject(cwd);
    if (!this.handlers.projectForWorkspace) return send(project.onOpenActivity?.(sessionId));
    const closing = this.closing.get(sessionId);
    if (closing) await closing;
    if (this.project(cwd) !== project) throw new Error("Project closed during session load");
    const previous = this.sessions.get(sessionId);
    if (previous && previous.project !== project) throw new Error("Session belongs to another project");
    if (previous?.loading) return previous.loading;
    const route = previous ?? sessionRoute(project, cwd, sessionId);
    project.onOpenActivity?.(sessionId, route.token);
    // History replay and startup questions can arrive before session/load returns.
    this.sessions.set(sessionId, route);
    try {
      route.loading = send(route.token).then((result) => {
        if (!this.current(route)) throw new Error("Session closed during load");
        return result;
      });
      return await route.loading;
    } catch (error) {
      if (route !== previous && this.sessions.get(sessionId) === route) this.forget(sessionId);
      throw error;
    } finally {
      route.loading = undefined;
    }
  }

  private forget(id: string): void {
    this.forgetPrompt(id);
    const route = this.sessions.get(id);
    this.sessions.delete(id);
    route?.abort();
    for (const pending of this.pending.values()) if (pending.sessionId === id) pending.abort();
  }

  async close<T>(id: string, send: () => Promise<T>): Promise<T> {
    const previous = this.sessions.get(id);
    this.forget(id);
    const operation = send();
    this.closing.set(id, operation);
    try { return await operation; }
    catch (error) {
      // The session still runs: keep its owner (same activity token) so its
      // events stay routed and a retried project close still finds it.
      if (previous?.sessionId && !this.disposed && !this.sessions.has(id)
        && this.project(previous.cwd) === previous.project) {
        const controller = new AbortController();
        this.sessions.set(id, { ...previous, loading: undefined, signal: controller.signal, abort: () => controller.abort() });
      }
      throw error;
    }
    finally { if (this.closing.get(id) === operation) this.closing.delete(id); }
  }

  private session(params: Record<string, unknown>, id: unknown): SessionRoute | undefined {
    if (typeof id !== "string" || !id) return;
    const token = params.activityOwner ?? (isRecord(params._meta) ? params._meta["pix.activityOwner"] : undefined);
    if (typeof token !== "string" || !token) return;
    const route = this.sessions.get(id) ?? this.pending.get(token);
    if (!route || route.token !== token || !this.current(route) || (route.sessionId && route.sessionId !== id)) return;
    route.sessionId = id;
    return route;
  }

  event(params: unknown, fork = false): AcpProjectHandlers | undefined {
    if (this.disposed) return;
    if (!this.handlers.projectForWorkspace) return this.handlers;
    if (isRecord(params)) {
      const route = this.session(params, fork ? params.sourceSessionId : params.sessionId);
      if (route && (!fork || route.cwd === params.cwd)) return route.project;
    }
    this.handlers.onDiagnostic?.("Ignored unowned or obsolete ACP session event");
    return;
  }

  async ask(request: CreateElicitationRequest, parent?: RequestRoute): Promise<CreateElicitationResponse | AcpGuardedResponse> {
    if (this.disposed) return { action: "cancel" };
    if (!this.handlers.projectForWorkspace) return this.handlers.onElicitation(request);
    const params = request as Record<string, unknown>;
    const route = params.sessionId === undefined ? parent : this.session(params, params.sessionId);
    if (!route || !this.current(route)) return { action: "cancel" };
    const result = await route.project.onElicitation(request, route.signal);
    return new AcpGuardedResponse(() => this.current(route) ? result : { action: "cancel" });
  }

  /** `pix_project` requests act on the project that owns the calling session. */
  async control(params: unknown): Promise<ProjectControlResponse> {
    const action = parseProjectControlAction(params);
    if (!action || !isRecord(params)) return { ok: false, error: "Invalid project control request." };
    const route = this.handlers.projectForWorkspace ? this.session(params, params.sessionId) : undefined;
    const project = this.handlers.projectForWorkspace ? route?.project : this.handlers;
    if (this.disposed || !project?.onProjectControl) return { ok: false, error: "The project is no longer open." };
    return project.onProjectControl(action, route?.signal);
  }

  /** Sessions owned by this opening. Aborted pending creations discard their session on reply. */
  closeProject(project: AcpProjectHandlers): string[] {
    for (const route of this.pending.values()) if (route.project === project) route.abort();
    return [...this.sessions].flatMap(([id, route]) => route.project === project ? [id] : []);
  }

  retireReleased(project: AcpProjectHandlers, ids: readonly string[]): void {
    for (const id of ids) if (this.sessions.get(id)?.project === project) this.forget(id);
  }

  release(project: AcpProjectHandlers): void {
    for (const [id, route] of this.sessions) if (route.project === project) this.forget(id);
    for (const route of this.pending.values()) if (route.project === project) route.abort();
    for (const route of this.registry) if (route.project === project) route.abort();
  }

  dispose(): void {
    this.disposed = true;
    for (const route of this.sessions.values()) route.abort();
    for (const route of this.pending.values()) route.abort();
    for (const route of this.registry) route.abort();
    this.pending.clear();
    this.sessions.clear();
    this.closing.clear();
  }
}
