/** Reply in request order, including null for unset scalar settings. */
export function workspaceConfiguration(params: unknown, settings: unknown): unknown[] {
  const items = (params as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [settings ?? {}];
  return items.map(item => {
    // Roslyn treats even {} as a configured binlog path and writes into cwd.
    if (item?.section === "projects.dotnet_binary_log_path") return null;
    return settings ?? {};
  });
}
