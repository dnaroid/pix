export const QUESTION_TOOL_DESCRIPTION = {
	name: "question",
	label: "Question",
	description: "Ask the user 1–5 single- or multi-select questions, each with 2–5 choices plus an implicit custom answer.",
	promptSnippet: "Ask the user structured choice questions.",
	promptGuidelines: [
		"Use question when you need the user's answer before you can continue: alternatives, direction, a risky step or ambiguity. Do not use question merely to offer optional follow-ups after finishing; end the turn instead (in Pix Desktop, with a pix-actions checklist).",
		"Every choice must include both value and label. Put per-choice explanations, including risks and tradeoffs, in choices[].description.",
		"Put any needed context and explanation in the assistant message before calling question, without repeating the question or listing its choices there. Keep each prompt a short, self-contained question; do not copy the preceding explanation into the form. Always include the question prompt, not just choices.",
	],
};
