import type { RegistryPropagationReport, RegistryPropagationResource } from "../../../acp/src/acp/registry-propagation-contract";

export type RegistryPropagationSummary = {
  readonly level: "success" | "warning";
  readonly message: string;
  readonly detail?: string;
};

function projectName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function label({ type, name }: RegistryPropagationResource): string {
  return `${type} ${name}`;
}

type PropagatorOptions = {
  run: (resources: readonly RegistryPropagationResource[] | undefined) => Promise<RegistryPropagationReport>;
  onReport: (report: RegistryPropagationReport) => void;
  onError: (error: unknown) => void;
};

/**
 * Serializes post-push propagation. Requests arriving during a run are
 * coalesced into one follow-up; `undefined` resources means "every clean update".
 */
export class RegistryUpdatePropagator {
  private running = false;
  private destroyed = false;
  private pending: Map<string, RegistryPropagationResource> | "all" | undefined;

  constructor(private readonly options: PropagatorOptions) {}

  request(resources?: readonly RegistryPropagationResource[]): void {
    if (this.destroyed) return;
    if (!resources || this.pending === "all") this.pending = "all";
    else {
      const next = this.pending ?? new Map<string, RegistryPropagationResource>();
      for (const resource of resources) next.set(`${resource.type}:${resource.name}`, resource);
      this.pending = next;
    }
    if (!this.running) void this.drain();
  }

  destroy(): void {
    this.destroyed = true;
    this.pending = undefined;
  }

  private async drain(): Promise<void> {
    this.running = true;
    try {
      while (this.pending && !this.destroyed) {
        const batch = this.pending;
        this.pending = undefined;
        try {
          const report = await this.options.run(batch === "all" ? undefined : [...batch.values()]);
          if (!this.destroyed) this.options.onReport(report);
        } catch (error) {
          if (!this.destroyed) this.options.onError(error);
        }
      }
    } finally {
      this.running = false;
    }
  }
}

/** One status-bar notification per batch; `undefined` when nothing happened. */
export function summarizeRegistryPropagation(report: RegistryPropagationReport): RegistryPropagationSummary | undefined {
  const { updated, conflicts, failures } = report;
  if (!updated.length && !conflicts.length && !failures.length) return undefined;
  const byResource = new Map<string, string[]>();
  for (const entry of updated) {
    const key = label(entry);
    byResource.set(key, [...(byResource.get(key) ?? []), projectName(entry.project)]);
  }
  const parts = [...byResource].map(([resource, projects]) =>
    `${resource} → ${projects.length} project${projects.length === 1 ? "" : "s"}`);
  const lines = [
    ...[...byResource].map(([resource, projects]) => `Updated ${resource}: ${projects.join(", ")}`),
    ...conflicts.map((entry) => `Skipped ${label(entry)} in ${projectName(entry.project)}: ${
      entry.reason === "local-edit-race" ? "edited during update" : "local changes, needs Merge"}`),
    ...failures.map((entry) => `Failed ${entry.type ? `${entry.type} ${entry.name} in ` : ""}${projectName(entry.project)}: ${entry.error}`),
  ];
  const skipped = conflicts.length + failures.length;
  const message = parts.length
    ? `Registry updated ${parts.join("; ")}${skipped ? `; ${skipped} skipped` : ""}.`
    : `Registry update skipped in ${skipped} place${skipped === 1 ? "" : "s"}.`;
  return { level: skipped ? "warning" : "success", message, detail: lines.join("\n") };
}
