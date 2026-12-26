import { SESSION_MAX_FILE_MIB } from "./project-search/session-size-settings.mjs";
import { codeDefaults, knowledgeDefaults } from "./project-search/source-extension-settings.mjs";

// Default user config written when pi-tools-suite.jsonc is missing.
export const DEFAULT_PI_TOOLS_SUITE_CONFIG_JSONC = String.raw`{
  "$schema": "https://unpkg.com/pi-ui-extend/schemas/pi-tools-suite.json",
  // Select a Wiki contradiction judge explicitly (provider/model). Desktop can override each field.
  // The judge is independent of Search and session models; report language: en or ru.
  "knowledgeCheck": { "modelRef": "", "thinking": "low", "reportLanguage": "en" },
  // Model Wizard > Agents > Audio (optional, defaults to Gemini 2.5 Flash Lite).
  // "audioAnalyzeModel": "openrouter/google/gemini-2.5-flash-lite",
  // Complete extension lists. Empty arrays disable the corresponding category.
  "search": {
    // Optional OpenRouter reranking across Code/Knowledge/Sessions/Tasks/Commits.
    // Uploads query and candidate text; charges may apply. Empty disables it.
    // "rerankerModel": "voyageai/rerank-3-lite",
    // Skip saved session files larger than this limit (1–64 MiB); history is unchanged.
    "sessionMaxFileMiB": ${SESSION_MAX_FILE_MIB},
    "codeExtensions": ${JSON.stringify(codeDefaults)},
    "knowledgeExtensions": ${JSON.stringify(knowledgeDefaults)}
  },
  "disabledModules": [
    // "dcp"
  ],
  // Hide selected bundled async-subagent roles. Project-local .pi/agents/*.md
  // files with the same names remain available and can intentionally replace them.
  "disabledBuiltinAgents": [
    // "oracle",
    // "ui-qa"
  ],
  // Primary model choices for bundled explicit-model roles. Fallbacks stay in
  // their authored order; project-local replacements are not affected.
  // Later layers merge per role; null restores the current suite default.
  // Frontier/automatic roles (oracle) use frontierModels instead.
  "builtinAgentModels": {
    // "research": "provider/model:high"
  },
  // Secret firewall is deliberately opt-in for now. Flip this to true to enable
  // high-confidence outbound redaction plus session-history hygiene.
  "modules": {
    // SDK QuickJS scripts alongside ordinary tools. Reload extensions or restart
    // the session after changing module switches.
    "codemode": true,
    "credential-firewall": false,
    // Telegram bridge: one forum topic per running Pix session. Needs bot
    // credentials in ~/.config/pi/telegram-bridge.jsonc; set true to enable.
    "telegram-bridge": false,
    // Experimental: keep session/web_search/web_fetch out of the prompt until
    // the model loads them with tool_search.
    "tool-search": false,
    // Safe non-store cleanup: removes only SDK truncation metadata text proven
    // to duplicate the already-visible result. Set false to disable it.
    "truncation-metadata-normalizer": true
  },
  "secretFirewall": {
    "sessionHygiene": true,
    "notify": true
  },
  // Background shell jobs (Bash/shell run_in_background). notifyOnExit "context"
  // adds an exit notice at the next turn boundary while the agent is running;
  // idle sessions only get a UI notification. Use "ui-only" or "off" to opt out.
  "backgroundShell": {
    "notifyOnExit": "context",
    "maxJobsPerSession": 8
  },
  // Private Git repository used as the reusable resource registry. Create the
  // repo first, then set remote with /registry configure <git-url>.
  "resourceRegistry": {
    // "remote": "git@github.com:you/pix-resources.git",
    "branch": "main"
    // Optional per-project override. Normally the project key is derived from
    // the current repository's Git origin and stored under registry/projects/.
    // "projectKey": "github.com__you__my-project"
  },
  // When true, todo items may carry a per-task thinking level and the todo
  // module will switch/restore Pi's thinking level as in-progress tasks change.
  "todoThinking": true,
  // Limit per-todo thinking to min/max for matching models. Equal bounds force
  // one level. Supports provider/model or bare-model keys with * / ? globs.
  // Set an inherited key to null in a later config layer to remove it.
  "todoThinkingOverrides": {
    "zai/glm-5.4": { "min": "max", "max": "max" }
  },
  // Vision-capable model used by the coding-discipline lookup tool for blind-model
  // screenshot/image questions. Remove or set to null to disable lookup.
  "lookupModel": "zai/glm-5.3-flash",
  "lookupFallbackModels": [],
  // Frontier models used by frontier-selecting sub-agent roles, in preference
  // order: oracle requires another vendor for every parent, including fallback;
  // implement-core owns a separate model list. A new
  // frontier release is just a new entry here. Per entry: "vendor" (inferred
  // from the model id when omitted), "expensive", "enabled": false to stop
  // selecting it, "aliases" (globs recognizing the same model under other
  // refs), and "roles" (limit the entry to listed roles).
  "frontierModels": [
    { "model": "openai-codex/gpt-6.3-astra", "expensive": true, "aliases": ["*gpt*astra*"], "roles": ["oracle"] },
    { "model": "zai/glm-5.4" },
    { "model": "anthropic/claude-opus-5-6", "expensive": true, "aliases": ["*opus*"] }
  ],
  // Economy mode: no sub-agent role selects an "expensive" frontier model.
  // Also toggled by PI_TOOLS_SUITE_ECONOMY=1/0.
  "economy": false,
  // Experimental: omit thinking of earlier turns from model requests for every
  // provider. The session and transcript keep it. PI_TOOLS_SUITE_PRUNE_HISTORICAL_THINKING=1/0.
  "pruneHistoricalThinking": false,
  // Shell/Bash aliases accept a workdir only inside the project or a /shell-workdir
  // session grant. false allows any existing directory. Only this user-level file
  // (or PI_TOOLS_SUITE_RESTRICT_SHELL_WORKDIR=1/0) applies; project config is ignored.
  // This is a working-directory boundary, not a filesystem sandbox.
  "restrictShellWorkdir": true,
  // /brainstorm council. Without "models" the roster is the enabled frontierModels
  // (in order, max 6); set "models" to pin an explicit 2–6 model roster instead.
  // Unavailable models never substitute: a round needs "quorum" successful
  // participants (default roster − 1, min 2); missing ones are recorded as gaps.
  // The protocol is written to outputDir (outside docs/); finalize publish=true
  // copies only the final proposal to docs/brainstorms/.
  "brainstorm": {
    "thinking": "high",
    "thinkingOverrides": { "zai/glm-5.4": "max" },
    "timeoutSeconds": 600,
    "outputDir": ".pi/brainstorms"
  },
  "terminalBell": { "sound": true },
  // comment-checker: nudges the agent to remove AI-slop code comments it just
  // added via write/edit/apply_patch. Net-new comments are classified and a
  // short notice is appended to the tool result when they look unnecessary
  // (filler phrasing, restating code, decorative separators, generic
  // paraphrasing). TODO/FIXME, license headers, docstrings, pragmas, linter
  // directives, and shebangs are never flagged. Strictness:
  //   "conservative" — only obvious AI-slop (filler/decorative);
  //   "balanced"     — + restate-code + generic-explanation (default);
  //   "aggressive"   — any non-valuable net-new comment.
  "commentChecker": { "enabled": true, "strictness": "balanced" },
  // code-health: /health scans the whole project for code-agent anti-patterns
  // (large files/functions, duplicates, import cycles, unused files/exports,
  // swallowed errors, any/suppressions, focused/skipped tests, stubs,
  // V2/old/backup copies, stray session files) and ranks hotspots by
  // findings × size × git churn. "astGrep": "auto" uses the optional syntax-aware
  // engine when its binary is installed, otherwise built-in regex rules.
  // Per-file results are cached by content hash.
  "codeHealth": { "enabled": true, "astGrep": "auto", "maxFileLines": 500, "maxFunctionLines": 80, "exclude": [] },
  "dcp": {
    "enabled": true,
    // Write a JSONL debug log of DCP context/prune/compress events to
    // ~/.pi/agent/dcp-debug.jsonl. Also overridable via env
    // PI_DCP_DEBUG=1 / PI_DCP_DEBUG_LOG=/path. Off by default.
    // The log is size-limited and rotated: when it reaches debugLog.maxBytes
    // (default 5 MB) it is renamed to .1, pushing older backups down and
    // dropping the oldest past debugLog.maxBackups (default 3).
    "debug": false,
    "debugLog": { "maxBytes": 5242880, "maxBackups": 3 },
    "manualMode": { "enabled": false },
    "strategies": {
      "emergencyCurrentTurnPruning": {
        // Disabling this turns off same-turn candidates and lossy pruning;
        // non-destructive emergency reminders remain active.
        "enabled": true,
        "hardContextPercent": 0.82,
        "targetContextPercent": 0.70,
        "patience": 2,
        "keepRecentToolPairs": 8,
        "minOutputTokens": 500,
        "maxSuggestions": 8,
        "protectedTools": []
      }
    },
    "modelOverrides": {
      // Claude family policies also apply to provider-prefixed aliases.
      // These are local DCP heuristics, not Anthropic API compaction triggers.
      "*claude*sonnet*": {
        "compress": {
          "minContextPercent": "22%",
          "maxContextPercent": "40%",
          "autoCandidates": { "minContextPercent": 0.22 },
          "messageMode": { "minContextPercent": 0.22 }
        }
      },
      "*claude*opus*": {
        "compress": {
          "minContextPercent": "26%",
          "maxContextPercent": "44%",
          "autoCandidates": { "minContextPercent": 0.26 },
          "messageMode": { "minContextPercent": 0.26 }
        }
      },
      "*claude*haiku*": {
        "compress": {
          "minContextPercent": "20%",
          "maxContextPercent": "38%",
          "autoCandidates": { "minContextPercent": 0.20 },
          "messageMode": { "minContextPercent": 0.20 }
        }
      },
      // DCP policy reviewed 2026-09-14. Engineering starting points, not
      // provider-certified optima. Keep candidate/message availability aligned
      // with each model's routine compression threshold.
      "openai-codex/gpt-5*": {
        "compress": {
          "minContextPercent": "26%",
          "maxContextPercent": "46%",
          "autoCandidates": { "minContextPercent": 0.26 },
          "messageMode": { "minContextPercent": 0.26 }
        }
      },
      "openai-codex/gpt-5.4-mini": {
        "compress": {
          "minContextPercent": "20%",
          "maxContextPercent": "38%",
          "autoCandidates": { "minContextPercent": 0.20 },
          "messageMode": { "minContextPercent": 0.20 }
        }
      },
      "openai-codex/gpt-6.3-astra": {
        "compress": {
          "minContextPercent": "26%",
          "maxContextPercent": "46%",
          "autoCandidates": { "minContextPercent": 0.26 },
          "messageMode": { "minContextPercent": 0.26 }
        }
      },
      "zai/*": {
        "compress": {
          "minContextPercent": "16%",
          "maxContextPercent": "30%",
          "autoCandidates": { "minContextPercent": 0.16 },
          "messageMode": { "minContextPercent": 0.16 }
        }
      },
      // GLM-5.4 and GLM-5.3-Flash expose ~1M-token windows. Use 8%/15%
      // (~80K/~150K) as a conservative long-session policy while other zai/*
      // models keep 16%/30%.
      "zai/glm-5.4": {
        "compress": {
          "minContextPercent": "8%",
          "maxContextPercent": "15%",
          "autoCandidates": { "minContextPercent": 0.08 },
          "messageMode": { "minContextPercent": 0.08 }
        }
      },
      "zai/glm-5.3-flash": {
        "compress": {
          "minContextPercent": "8%",
          "maxContextPercent": "15%",
          "autoCandidates": { "minContextPercent": 0.08 },
          "messageMode": { "minContextPercent": 0.08 }
        }
      },
      "antigravity/*sonnet*": {
        "compress": {
          "minContextPercent": "22%",
          "maxContextPercent": "40%",
          "autoCandidates": { "minContextPercent": 0.22 },
          "messageMode": { "minContextPercent": 0.22 }
        }
      },
      "antigravity/gemini-3.1-pro*": {
        "compress": {
          "minContextPercent": "24%",
          "maxContextPercent": "42%",
          "autoCandidates": { "minContextPercent": 0.24 },
          "messageMode": { "minContextPercent": 0.24 }
        }
      },
      "antigravity/gemini-3-flash*": {
        "compress": {
          "minContextPercent": "18%",
          "maxContextPercent": "34%",
          "autoCandidates": { "minContextPercent": 0.18 },
          "messageMode": { "minContextPercent": 0.18 }
        }
      },
      "antigravity/gemini-2.5-flash*": {
        "compress": {
          "minContextPercent": "18%",
          "maxContextPercent": "32%",
          "autoCandidates": { "minContextPercent": 0.18 },
          "messageMode": { "minContextPercent": 0.18 }
        }
      },
      "antigravity/antigravity-claude-opus-4-6-thinking": {
        "compress": {
          "minContextPercent": "26%",
          "maxContextPercent": "44%",
          "autoCandidates": { "minContextPercent": 0.26 },
          "messageMode": { "minContextPercent": 0.26 }
        }
      },
      "antigravity/antigravity-gemini-3.1-pro": {
        "compress": {
          "minContextPercent": "24%",
          "maxContextPercent": "42%",
          "autoCandidates": { "minContextPercent": 0.24 },
          "messageMode": { "minContextPercent": 0.24 }
        }
      },
      "antigravity/antigravity-gemini-3.8-flash": {
        "compress": {
          "minContextPercent": "18%",
          "maxContextPercent": "34%",
          "autoCandidates": { "minContextPercent": 0.18 },
          "messageMode": { "minContextPercent": 0.18 }
        }
      }
    },
    "compress": {
      "minContextPercent": "20%",
      "maxContextPercent": "55%",
      "nudgeFrequency": 1,
      "iterationNudgeThreshold": 4,
      "nudgeForce": "strong",
      "autoCandidates": { "minContextPercent": 0.2 },
      "messageMode": { "minContextPercent": 0.2 },
      "autoCompress": {
        "enabled": false,
        "patience": 2,
        "summarizerModel": ["zai/glm-5.3-flash"],
        "summarizerFallbackModels": ["openai-codex/gpt-6-luna"],
        "timeoutMs": 20000
      }
    }
  },
  "toolRenderer": {},
  "promptCommands": {
    "commands": {
      "commit": { "prompt": "Commit all changes" }
    }
  },
  // LSP language servers. TypeScript/JavaScript is enabled by default;
  // uncomment additional server blocks after installing their binaries.
  "lsp": {
    "servers": [
      {
        "id": "typescript",
        "include": [
          "**/*.ts",
          "**/*.tsx",
          "**/*.js",
          "**/*.jsx",
          "**/*.mjs"
        ],
        "exclude": [
          "**/node_modules/**",
          "**/.next/**"
        ],
        "rootMarkers": [
          "tsconfig.json",
          "package.json"
        ],
        "bin": "typescript-language-server",
        "args": [
          "--stdio"
        ],
        "languageIdByExtension": {
          ".ts": "typescript",
          ".tsx": "typescriptreact",
          ".js": "javascript",
          ".jsx": "javascriptreact",
          ".mjs": "javascript"
        }
      }
      // ,
      // {
      //   "id": "svelte",
      //   "include": [
      //     "**/*.svelte"
      //   ],
      //   "exclude": [
      //     "**/node_modules/**"
      //   ],
      //   "rootMarkers": [
      //     "svelte.config.js",
      //     "package.json"
      //   ],
      //   "bin": "svelteserver",
      //   "args": [
      //     "--stdio"
      //   ],
      //   "startupTimeoutMs": 30000,
      //   "diagnosticsWaitMs": 30000,
      //   "languageIdByExtension": {
      //     ".svelte": "svelte"
      //   }
      // }
      // ,
      // {
      //   "id": "python",
      //   "include": [
      //     "**/*.py",
      //     "**/*.pyi"
      //   ],
      //   "exclude": [
      //     "**/.git/**",
      //     "**/node_modules/**",
      //     "**/__pycache__/**",
      //     "**/.venv/**",
      //     "**/venv/**",
      //     "**/.tox/**",
      //     "**/.mypy_cache/**",
      //     "**/.ruff_cache/**"
      //   ],
      //   "rootMarkers": [
      //     "pyproject.toml",
      //     "setup.py",
      //     "setup.cfg",
      //     "requirements.txt",
      //     "Pipfile",
      //     "poetry.lock",
      //     ".git"
      //   ],
      //   "bin": "pylsp",
      //   "args": [],
      //   "languageIdByExtension": {
      //     ".py": "python",
      //     ".pyi": "python"
      //   }
      // }
      // ,
      // {
      //   "id": "csharp",
      //   "include": [
      //     "**/*.cs",
      //     "**/*.csx"
      //   ],
      //   "exclude": [
      //     "**/.git/**",
      //     "**/node_modules/**",
      //     "**/bin/**",
      //     "**/obj/**",
      //     "**/.vs/**",
      //     "**/Library/**",
      //     "**/Temp/**",
      //     "**/Logs/**"
      //   ],
      //   "rootMarkers": [
      //     "*.sln",
      //     "*.csproj",
      //     "global.json",
      //     "Directory.Build.props",
      //     "Directory.Packages.props",
      //     "Packages/manifest.json",
      //     "ProjectSettings/ProjectVersion.txt",
      //     ".git"
      //   ],
      //   "bin": "~/.dotnet/tools/roslyn-language-server",
      //   "args": [
      //     "--stdio",
      //     "--autoLoadProjects",
      //     "--logLevel",
      //     "Error"
      //   ],
      //   "startupTimeoutMs": 30000,
      //   "diagnosticsWaitMs": 15000,
      //   "languageIdByExtension": {
      //     ".cs": "csharp",
      //     ".csx": "csharp"
      //   }
      // }
      // ,
      // {
      //   "id": "gdscript",
      //   "include": [
      //     "**/*.gd",
      //     "**/*.gdshader",
      //     "**/*.gdshaderinc"
      //   ],
      //   "exclude": [
      //     "**/.git/**",
      //     "**/node_modules/**",
      //     "**/.godot/**",
      //     "**/imported/**"
      //   ],
      //   "rootMarkers": [
      //     "project.godot"
      //   ],
      //   "bin": "bash",
      //   "args": [
      //     "-lc",
      //     "port=$(python3 -c 'import socket; s=socket.socket(); s.bind((\\"127.0.0.1\\", 0)); print(s.getsockname()[1]); s.close()'); log=\\"\${TMPDIR:-/tmp}/pi-godot-lsp-\${1##*/}-\${port}.log\\"; godot --headless --editor --path \\"$1\\" --lsp-port \\"$port\\" >\\"$log\\" 2>&1 & pid=$!; cleanup(){ kill \\"$pid\\" 2>/dev/null || true; wait \\"$pid\\" 2>/dev/null || true; }; trap 'cleanup; exit 143' TERM INT HUP; trap cleanup EXIT; for i in $(seq 1 80); do nc -z 127.0.0.1 \\"$port\\" 2>/dev/null && break; if ! kill -0 \\"$pid\\" 2>/dev/null; then cat \\"$log\\" >&2; exit 1; fi; sleep 0.25; done; if ! nc -z 127.0.0.1 \\"$port\\" 2>/dev/null; then echo \\"Godot LSP did not open 127.0.0.1:$port; see $log\\" >&2; exit 1; fi; nc 127.0.0.1 \\"$port\\"; status=$?; exit $status",
      //     "pi-godot-lsp",
      //     "{root}"
      //   ],
      //   "startupTimeoutMs": 30000,
      //   "diagnosticsWaitMs": 6000,
      //   "idleTimeoutMs": 240000,
      //   "languageIdByExtension": {
      //     ".gd": "gdscript",
      //     ".gdshader": "gdshader",
      //     ".gdshaderinc": "gdshader"
      //   }
      // }
      // ,
      // {
      //   "id": "ruby",
      //   "include": [
      //     "**/*.rb",
      //     "**/*.rake",
      //     "**/Gemfile",
      //     "**/Rakefile",
      //     "**/*.gemspec"
      //   ],
      //   "exclude": [
      //     "**/.git/**",
      //     "**/node_modules/**",
      //     "**/vendor/bundle/**",
      //     "**/.bundle/**",
      //     "**/tmp/**",
      //     "**/log/**"
      //   ],
      //   "rootMarkers": [
      //     "Gemfile.lock",
      //     "*.gemspec",
      //     "Rakefile",
      //     ".ruby-version",
      //     ".git"
      //   ],
      //   "bin": "ruby-lsp",
      //   "args": [],
      //   "startupTimeoutMs": 60000,
      //   "diagnosticsWaitMs": 10000,
      //   "languageIdByExtension": {
      //     ".rb": "ruby",
      //     ".rake": "ruby",
      //     ".gemspec": "ruby"
      //   }
      // }
      // ,
      // {
      //   "id": "rust",
      //   "include": [
      //     "**/*.rs"
      //   ],
      //   "exclude": [
      //     "**/.git/**",
      //     "**/node_modules/**",
      //     "**/target/**"
      //   ],
      //   "rootMarkers": [
      //     "Cargo.toml",
      //     "rust-project.json",
      //     ".git"
      //   ],
      //   "bin": "rust-analyzer",
      //   "args": [],
      //   "startupTimeoutMs": 20000,
      //   "diagnosticsWaitMs": 20000,
      //   "pullDiagnostics": false,
      //   "waitForPublishDiagnostics": true,
      //   "languageIdByExtension": {
      //     ".rs": "rust"
      //   }
      // }
      // ,
      // {
      //   "id": "markdown",
      //   "include": [
      //     "**/*.md",
      //     "**/*.markdown",
      //     "**/*.mdown",
      //     "**/*.mkd",
      //     "**/*.mmd",
      //     "**/*.mermaid"
      //   ],
      //   "exclude": [
      //     "**/.git/**",
      //     "**/node_modules/**"
      //   ],
      //   "rootMarkers": [
      //     ".git"
      //   ],
      //   "bin": "vscode-markdown-language-server",
      //   "args": [
      //     "--stdio"
      //   ],
      //   "startupTimeoutMs": 15000,
      //   "diagnosticsWaitMs": 5000,
      //   "languageIdByExtension": {
      //     ".md": "markdown",
      //     ".markdown": "markdown",
      //     ".mdown": "markdown",
      //     ".mkd": "markdown",
      //     ".mmd": "markdown",
      //     ".mermaid": "markdown"
      //   },
      //   "initializationOptions": {
      //     "markdownFileExtensions": [
      //       "md",
      //       "markdown",
      //       "mdown",
      //       "mkd",
      //       "mmd",
      //       "mermaid"
      //     ]
      //   },
      //   "settings": {
      //     "markdown": {
      //       "validate": {
      //         "enabled": true,
      //         "referenceLinks": {
      //           "enabled": "error"
      //         },
      //         "fragmentLinks": {
      //           "enabled": "error"
      //         },
      //         "fileLinks": {
      //           "enabled": "error",
      //           "markdownFragmentLinks": "inherit"
      //         },
      //         "unusedLinkDefinitions": {
      //           "enabled": "hint"
      //         },
      //         "duplicateLinkDefinitions": {
      //           "enabled": "warning"
      //         },
      //         "ignoredLinks": []
      //       }
      //     }
      //   }
      // }
    ]
  }
}
`;
