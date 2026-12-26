import { DEFAULT_HEADS_UP_CONFIG, DEFAULT_HEADS_UP_MODEL } from "../../../src/bundled-extensions/heads-up/config";

export const DEFAULT_DESKTOP_CONFIG_JSONC = String.raw`{
  "$schema": "https://unpkg.com/pi-ui-extend/schemas/pix-desktop.json",
  "defaultModel": { "modelRef": "openai-codex/gpt-6.2-sol", "fallbackModels": [], "thinking": "medium" },
  "modelRouting": {
    "enabled": false,
    "default": false,
    "modelRef": "openrouter/~typesafe/jev-latest",
    "fallbackModels": [],
    "defaultTier": "standard",
    "tiers": [
      { "id": "simple", "description": "Simple questions, lookups, explanations, and small localized edits.", "modelRef": "openrouter/~openai/gpt-luna-latest", "thinking": "minimal" },
      { "id": "standard", "description": "Normal implementation work, routine debugging, and moderate multi-file changes.", "modelRef": "openrouter/~openai/gpt-terra-latest", "thinking": "medium" },
      { "id": "complex", "description": "Complex debugging, architecture, broad refactors, and tasks with multiple interacting systems.", "modelRef": "openrouter/~openai/gpt-sol-latest", "thinking": "high" },
      { "id": "expert", "description": "Exceptionally difficult, ambiguous, or high-risk work requiring maximum reasoning depth.", "modelRef": "openrouter/~openai/gpt-astra-latest", "thinking": "xhigh" }
    ]
  },
  "search": { "ragModelRef": "", "ragThinking": "medium" },
  // Empty fields inherit the Tools Suite judge settings, never the Search model.
  "knowledgeCheck": { "modelRef": "", "thinking": "", "reportLanguage": "" },
  "ignoreContextFiles": false,
  "headsUp": {
    "enabled": false,
    "model": "${DEFAULT_HEADS_UP_MODEL}",
    "minTurns": ${DEFAULT_HEADS_UP_CONFIG.minTurns},
    "minIntervalMs": ${DEFAULT_HEADS_UP_CONFIG.minIntervalMs},
    "maxChecksPerHour": ${DEFAULT_HEADS_UP_CONFIG.maxChecksPerHour},
    "maxInputChars": ${DEFAULT_HEADS_UP_CONFIG.maxInputChars},
    "maxInputCharsPerHour": ${DEFAULT_HEADS_UP_CONFIG.maxInputCharsPerHour},
    "maxTokens": ${DEFAULT_HEADS_UP_CONFIG.maxTokens},
    "timeoutMs": ${DEFAULT_HEADS_UP_CONFIG.timeoutMs},
    "noticeTtlMs": ${DEFAULT_HEADS_UP_CONFIG.noticeTtlMs}
  },
  "promptEnhancer": { "modelRef": "openai-codex/gpt-6-luna", "fallbackModels": [] },
  "autocomplete": {
    "modelRef": "openai-codex/gpt-6-luna",
    "fallbackModels": ["zai/glm-5.3-flash"],
    "debounceMs": 350,
    "timeoutMs": 3000,
    "maxTokens": 48,
    "maxPromptTokens": 4000,
    "includeRecentMessages": 6
  },
  "selectionAssist": { "modelRef": "openai-codex/gpt-6-luna", "fallbackModels": ["zai/glm-5.3-flash"], "language": "ru" },
  "sessionTitle": { "modelRef": "openai-codex/gpt-6-luna", "fallbackModels": ["zai/glm-5.3-flash"] },
  "dictation": {
    "apiKey": "",
    "language": "en",
    "model": "nova-3"
  },
  "desktop": {
    "theme": "system",
    "trayOnly": false,
    "logPanelEnabled": false,
    "notifications": {
      "enabled": true,
      "usePix": false
    },
    "git": {
      "reviewModelRef": "openai-codex/gpt-6-luna:medium",
      "reviewFallbackModels": [],
      "commitMessageModelRef": "openai-codex/gpt-6-luna:minimal",
      "commitMessageFallbackModels": []
    }
  }
}
`;
