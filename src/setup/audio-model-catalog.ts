/** OpenRouter audio-input metadata, which the current Pi model schema omits. */
export const DEFAULT_AUDIO_MODEL_REF = "openrouter/google/gemini-2.5-flash-lite";
export function isAudioModelRef(ref: string): boolean {
	return ref.length <= 256 && /^openrouter\/[a-z0-9_.-]+\/[a-z0-9_.:/-]+$/i.test(ref)
		&& !ref.startsWith("openrouter/openrouter/") && !ref.endsWith(":batch");
}

export function audioRefsFromCatalog(value: unknown): Set<string> {
	const entries = (value as { data?: unknown } | null)?.data;
	const result = new Set<string>();
	if (!Array.isArray(entries)) return result;
	for (const entry of entries) {
		const ref = "openrouter/" + (typeof entry?.id === "string" ? entry.id : "");
		const input = entry?.architecture?.input_modalities;
		const output = entry?.architecture?.output_modalities;
		if (isAudioModelRef(ref) && Array.isArray(input) && input.includes("audio")
			&& Array.isArray(output) && output.includes("text")) result.add(ref);
	}
	return result;
}

/** No credentials, project content or audio are sent by this metadata request. */
export async function listAudioModelRefs(fetcher: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<Set<string>> {
	const fallback = new Set([DEFAULT_AUDIO_MODEL_REF]);
	if (/^(1|true|yes|on)$/i.test(env.PI_OFFLINE ?? "")) return fallback;
	try {
		const response = await fetcher("https://openrouter.ai/api/v1/models?input_modalities=audio", {
			signal: AbortSignal.timeout(3500), redirect: "error",
		});
		if (!response.ok) { await response.body?.cancel(); return fallback; }
		return audioRefsFromCatalog(await response.json());
	} catch { return fallback; }
}
