import { resolve } from "node:path";
import { DesktopSearchService, SearchUnavailableError, type SearchServiceOptions } from "./service.js";
import { SessionIdlePolicy } from "./session-idle.js";
import type { SearchIndexRequest } from "./contract.js";

type Lane = { service: DesktopSearchService; pins: number };

/** A read can supersede an old visible workspace, but never a manual index.
 * Keep just the foreground service and any lanes pinned by explicit callers. */
export class WindowSearch {
  private readonly lanes = new Map<string, Lane>();
  private readonly policies = new Map<string, SessionIdlePolicy>();
  private readonly retiring = new Set<Promise<void>>();
  private foreground?: string;
  private disposed = false;

  constructor(
    private readonly options: SearchServiceOptions,
    private readonly report: (error: unknown) => void,
    private readonly commits?: { watch?(cwd: string): void; unwatch?(cwd: string): Promise<void> },
  ) {}

  private policy(root: string) {
    let policy = this.policies.get(root);
    if (!policy) this.policies.set(root, policy = new SessionIdlePolicy(root));
    return policy;
  }

  private retire(root: string) {
    const lane = this.lanes.get(root);
    if (!lane || lane.pins || this.foreground === root) return;
    this.lanes.delete(root);
    const pending = lane.service.dispose().catch(this.report).finally(() => this.retiring.delete(pending));
    this.retiring.add(pending);
  }

  private lane(root: string): Lane {
    if (this.disposed) throw new SearchUnavailableError("Search unavailable");
    let lane = this.lanes.get(root);
    if (!lane) {
      const service = new DesktopSearchService({ ...this.options, sharedIdlePolicy: key => this.policy(key) });
      this.lanes.set(root, lane = { service, pins: 0 });
    }
    return lane;
  }

  private visible(cwd: string) {
    const root = resolve(cwd);
    const lane = this.lane(root);
    const previous = this.foreground;
    this.foreground = root;
    if (previous && previous !== root) {
      void this.commits?.unwatch?.(previous).catch(this.report);
      this.retire(previous);
    }
    return lane.service;
  }

  query(...args: Parameters<DesktopSearchService["query"]>) { return this.visible(args[0].cwd).query(...args); }
  queryTasks(...args: Parameters<DesktopSearchService["queryTasks"]>) { return this.visible(args[0].cwd).queryTasks(...args); }
  config(...args: Parameters<DesktopSearchService["config"]>) { return this.visible(args[0].cwd).config(...args); }
  async sync(...args: Parameters<DesktopSearchService["sync"]>) {
    const root = resolve(args[0].cwd);
    const service = this.visible(root);
    const result = await service.sync(...args);
    if (this.foreground === root && this.lanes.get(root)?.service === service && !args[1]?.aborted) {
      this.commits?.watch?.(root);
    }
    return result;
  }

  async index(request: SearchIndexRequest, signal?: AbortSignal) {
    const root = resolve(request.cwd);
    const lane = this.lane(root);
    lane.pins++;
    try { return await lane.service.index(request, signal); }
    finally { lane.pins--; this.retire(root); }
  }

  changed(cwd: string) { this.lanes.get(resolve(cwd))?.service.changed(cwd); }

  async sessionActivity(cwd: string, id: string, running: boolean) {
    if (this.disposed) return;
    const root = resolve(cwd);
    const lane = this.lanes.get(root);
    if (lane) await lane.service.sessionActivity(root, id, running);
    else await this.policy(root).observe(id, running);
  }

  async release(cwd: string): Promise<boolean> {
    const root = resolve(cwd);
    const lane = this.lanes.get(root);
    if (this.disposed || lane?.pins) return false;
    if (this.foreground === root) delete this.foreground;
    this.lanes.delete(root);
    const retired = [...this.retiring];
    await Promise.all([...retired, lane?.service.dispose(), this.commits?.unwatch?.(root)]);
    if (this.disposed || this.lanes.has(root)) return false;
    const policy = this.policies.get(root);
    this.policies.delete(root);
    await policy?.dispose();
    return !this.disposed && !this.lanes.has(root) && !this.policies.has(root);
  }

  async dispose() {
    this.disposed = true;
    const lanes = [...this.lanes.values()];
    this.lanes.clear();
    await Promise.all([...this.retiring, ...lanes.map(lane => lane.service.dispose().catch(this.report))]);
    await Promise.all([...this.policies.values()].map(policy => policy.dispose().catch(this.report)));
    this.policies.clear();
  }
}
