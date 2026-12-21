import { RETIRED_AGY_MODEL_MESSAGE, isRetiredAgyModel } from "@cortexkit/antigravity-auth-core";
import type { AssistantMessage, TextContent } from "@earendil-works/pi-ai";
import { modelDefinitions } from "./models";

// Google retires a route without failing the request: the response is HTTP 200
// and the stream carries one plain sentence instead of an answer (observed
// 2026-12-20 on gemini-3.5-flash-low: "Gemini 3.5 Flash is no longer available.
// Please switch to Gemini 3.7 Flash in the latest version of Antigravity.").
const RETIRED_NOTICE = /.+ is no longer available\. Please switch to .+ in the latest version of Antigravity\.?/i;
const RETIRED_NOTICE_MAX_LENGTH = 400;

/** The retirement notice a successful response carried instead of an answer. */
export function retiredModelNotice(content: AssistantMessage["content"]): string | undefined {
	if (content.some((block) => block.type === "toolCall")) return undefined;
	const text = content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join("")
		.replace(/\s+/g, " ")
		.trim();
	return text.length <= RETIRED_NOTICE_MAX_LENGTH && RETIRED_NOTICE.test(text) ? text : undefined;
}

/** Error for a catalog model whose live route answered with a retirement notice. */
export function retiredModelError(modelId: string, actualModel: string, notice: string): Error {
	// The upstream predicate is only explanatory here: it also matches routes
	// the free plan still serves (for example gemini-3.8-flash-tiered), so it
	// must not decide whether a request is sent.
	const registry = isRetiredAgyModel(actualModel)
		? "The installed @cortexkit/antigravity-auth-core registry already lists this route as retired."
		: "The installed @cortexkit/antigravity-auth-core registry does not list this route as retired yet.";
	return new Error([
		`Antigravity model is retired: route "${actualModel}" (model "${modelId}") answered with a notice instead of a result: "${notice}"`,
		`Upstream guidance: ${RETIRED_AGY_MODEL_MESSAGE}`,
		registry,
		`Models registered by this suite: ${modelDefinitions.map((model) => model.id).join(", ")}.`,
	].join(" "));
}
