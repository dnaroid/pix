export type BatchItem = {
	action: "link" | "unlink" | "publish" | "restore";
	type: "skill" | "agent";
	name: string;
	scope: "project" | "global";
	projectKey?: string;
	revision?: string;
	generation?: string;
};
export type RegistryBatch = { action: "batch"; generation: string; items: BatchItem[] };
export type BatchResult = { id: string; error?: string };

export function validGeneration(value: unknown): value is string {
	return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function validBatch(value: Record<string, unknown>): boolean {
	const items = value.items;
	if (!validGeneration(value.generation) || !Array.isArray(items) || !items.length || items.length > 100) return false;
	const ids = new Set<string>();
	const name = (s: unknown) => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(s) && !s.includes("..");
	return items.every(i => {
		if (!i || !["link", "unlink", "publish", "restore"].includes(i.action) || i.action !== items[0].action
			|| !["skill","agent"].includes(i.type) || !name(i.name)
			|| !(i.scope === "project" ? name(i.projectKey) : i.scope === "global" && i.projectKey === undefined)) return false;
		const id = i.type + ":" + i.name.toLowerCase();
		if (ids.has(id)) return false;
		ids.add(id);
		return i.action === "restore"
			? validGeneration(i.generation) && typeof i.revision === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(i.revision)
			: i.generation === undefined && i.revision === undefined;
	});
}
