import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
  type BashSpawnContext,
  type ExtensionAPI,
  type ExtensionToolContext,
  type ToolDefinition,
  type ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import { claudeAliasToolDescriptions, codexAliasToolDescriptions } from "../tool-descriptions";
import { applyPatch } from "./apply-patch";
import { registerShellWorkdir } from "./shell-workdir";
import { withShellReadHint } from "./shell-read-hint";
import { registerAliasSkillsPrompt } from "./skills-prompt";
import { backgroundShellTools, isBackgroundShellAvailable, startBackgroundJob } from "../background-shell/service.js";
import {
  detectModelProfile,
  prepareApplyPatchArgs,
  selectSuitableToolsForModel,
  toEditArgs,
  toGrepArgs,
  toReadArgs,
  toShellCommand,
  toWriteArgs,
  type ModelProfile,
} from "./tool-args";

const CLAUDE_ALIAS_TOOL_DESCRIPTIONS = claudeAliasToolDescriptions(false);
const CODEX_ALIAS_TOOL_DESCRIPTIONS = codexAliasToolDescriptions(false);
const CLAUDE_ALIAS_TOOLS = Object.values(CLAUDE_ALIAS_TOOL_DESCRIPTIONS).map((tool) => tool.name);
const CODEX_ALIAS_TOOLS = ["read", ...Object.values(CODEX_ALIAS_TOOL_DESCRIPTIONS).map((tool) => tool.name)];
const BUILTIN_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;
const LEGACY_MANAGED_TOOLS = ["LS", "shell_command"];
/** Background job readers: Claude-style aliases for the Claude profile, native names otherwise. */
const CLAUDE_BACKGROUND_TOOLS = ["BashOutput", "KillShell"];
const NATIVE_BACKGROUND_TOOLS = ["shell_output", "shell_kill"];
const MANAGED_TOOLS = new Set([...CLAUDE_ALIAS_TOOLS, ...CODEX_ALIAS_TOOLS, ...BUILTIN_TOOLS, ...LEGACY_MANAGED_TOOLS, ...CLAUDE_BACKGROUND_TOOLS, ...NATIVE_BACKGROUND_TOOLS]);
const MAX_BUILTIN_DEFINITIONS = 64;

function isStaleExtensionContextError(error: unknown): boolean {
	return error instanceof Error && /ctx is stale|stale ctx|stale after session replacement|stale after.*reload/i.test(error.message);
}

function ignoreStaleExtensionContextError(error: unknown): void {
	if (!isStaleExtensionContextError(error)) throw error;
}

type ShellAliasInput = {
  command?: string;
  description?: string;
  cwd?: string;
  workdir?: string;
  timeout?: number;
  timeout_ms?: number;
  run_in_background?: boolean;
  max_runtime?: number;
};

const RUN_IN_BACKGROUND_DESCRIPTION = "Start the command as a background job and return immediately with a job id; read output with shell_output/BashOutput and stop it with shell_kill/KillShell. Use for dev servers, watchers and long test runs.";
const MAX_RUNTIME_DESCRIPTION = "Background only: optional wall-clock limit in seconds after which the job is stopped";

function requireBackgroundShell(): void {
  if (!isBackgroundShellAvailable()) throw new Error("run_in_background requires the background-shell module (disabled or unsupported on this platform)");
}

type BashToolDefinition = ReturnType<typeof createBashToolDefinition>;
type AnyToolDefinition = ToolDefinition<any, any, any>;
type BuiltinToolName = (typeof BUILTIN_TOOLS)[number];
export interface ModelToolsDependencies {
  createReadToolDefinition: (cwd: string, options?: any) => AnyToolDefinition;
  createEditToolDefinition: (cwd: string, options?: any) => AnyToolDefinition;
  createWriteToolDefinition: (cwd: string, options?: any) => AnyToolDefinition;
  createBashToolDefinition: (cwd: string, options?: any) => AnyToolDefinition;
  createGrepToolDefinition: (cwd: string, options?: any) => AnyToolDefinition;
  createFindToolDefinition: (cwd: string, options?: any) => AnyToolDefinition;
  createLsToolDefinition: (cwd: string, options?: any) => AnyToolDefinition;
}
type ModelToolsRuntime = {
  dependencies: ModelToolsDependencies;
  builtinDefinitions: Map<string, AnyToolDefinition>;
};
type RenderContext = {
  args: any;
  cwd: string;
  [key: string]: any;
};
type RenderTheme = Parameters<NonNullable<BashToolDefinition["renderCall"]>>[1];

const DEFAULT_MODEL_TOOLS_DEPENDENCIES: ModelToolsDependencies = {
  createReadToolDefinition,
  createEditToolDefinition,
  createWriteToolDefinition,
  createBashToolDefinition,
  createGrepToolDefinition,
  createFindToolDefinition,
  createLsToolDefinition,
};

function createModelToolsRuntime(overrides: Partial<ModelToolsDependencies> = {}): ModelToolsRuntime {
  return {
    dependencies: { ...DEFAULT_MODEL_TOOLS_DEPENDENCIES, ...overrides },
    builtinDefinitions: new Map(),
  };
}

function timeoutSeconds(input: { timeout?: number; timeout_ms?: number }): number | undefined {
  if (typeof input.timeout === "number") return input.timeout;
  if (typeof input.timeout_ms === "number") return Math.max(1, Math.ceil(input.timeout_ms / 1000));
  return undefined;
}

function createBuiltinDefinition(runtime: ModelToolsRuntime, name: BuiltinToolName, cwd: string): AnyToolDefinition {
  const dependencies = runtime.dependencies;
  switch (name) {
    case "read":
      return dependencies.createReadToolDefinition(cwd);
    case "edit":
      return dependencies.createEditToolDefinition(cwd);
    case "write":
      return dependencies.createWriteToolDefinition(cwd);
    case "bash":
      return dependencies.createBashToolDefinition(cwd);
    case "grep":
      return dependencies.createGrepToolDefinition(cwd);
    case "find":
      return dependencies.createFindToolDefinition(cwd);
    case "ls":
      return dependencies.createLsToolDefinition(cwd);
  }
}

function getRenderDefinition(runtime: ModelToolsRuntime, name: BuiltinToolName, cwd: string): AnyToolDefinition {
  const key = `${name}:${cwd}`;
  const existing = runtime.builtinDefinitions.get(key);
  if (existing) {
    runtime.builtinDefinitions.delete(key);
    runtime.builtinDefinitions.set(key, existing);
    return existing;
  }
  const definition = createBuiltinDefinition(runtime, name, cwd);
  if (runtime.builtinDefinitions.size >= MAX_BUILTIN_DEFINITIONS) {
    const oldestKey = runtime.builtinDefinitions.keys().next().value;
    if (oldestKey) runtime.builtinDefinitions.delete(oldestKey);
  }
  runtime.builtinDefinitions.set(key, definition);
  return definition;
}

function toBashRenderArgs(input: ShellAliasInput): { command: string; timeout?: number } {
  return { command: toShellCommand(input), timeout: timeoutSeconds(input) };
}

function withRenderArgs(context: unknown, args: unknown): RenderContext {
  return { ...(context as RenderContext), args };
}

function replaceRenderedTitle(text: string, builtinName: BuiltinToolName, aliasLabel: string): string {
  return aliasLabel === builtinName ? text : text.replace(builtinName, aliasLabel);
}

function applyAliasToolTitle(component: unknown, builtinName: BuiltinToolName, aliasLabel: string): boolean {
  if (aliasLabel === builtinName || !component || typeof component !== "object") return false;
  const target = component as { text?: unknown; setText?: (text: string) => void; children?: unknown[]; invalidate?: () => void };
  if (typeof target.text === "string") {
    const next = replaceRenderedTitle(target.text, builtinName, aliasLabel);
    if (next !== target.text) {
      if (typeof target.setText === "function") target.setText(next);
      else target.text = next;
      return true;
    }
    return false;
  }
  let changed = false;
  for (const child of target.children ?? []) changed = applyAliasToolTitle(child, builtinName, aliasLabel) || changed;
  if (changed) target.invalidate?.();
  return changed;
}

function renderAliasCall(
  runtime: ModelToolsRuntime,
  name: BuiltinToolName,
  args: unknown,
  theme: RenderTheme,
  context: unknown,
  aliasLabel: string = name,
) {
  const renderContext = context as RenderContext;
  const renderCall = getRenderDefinition(runtime, name, renderContext.cwd).renderCall;
  if (!renderCall) throw new Error(`${name} renderer is unavailable`);
  const component = renderCall(args, theme, withRenderArgs(renderContext, args) as any);
  applyAliasToolTitle(component, name, aliasLabel);
  return component;
}

function renderAliasResult(
  runtime: ModelToolsRuntime,
  name: BuiltinToolName,
  args: unknown,
  result: unknown,
  options: ToolRenderResultOptions,
  theme: RenderTheme,
  context: unknown,
  aliasLabel: string = name,
) {
  const renderContext = context as RenderContext;
  const renderResult = getRenderDefinition(runtime, name, renderContext.cwd).renderResult;
  if (!renderResult) throw new Error(`${name} renderer is unavailable`);
  const component = renderResult(
    result as Parameters<NonNullable<AnyToolDefinition["renderResult"]>>[0],
    options,
    theme,
    withRenderArgs(renderContext, args) as any,
  );
  applyAliasToolTitle((renderContext.state as { callComponent?: unknown } | undefined)?.callComponent, name, aliasLabel);
  applyAliasToolTitle(component, name, aliasLabel);
  return component;
}

function renderShellAliasCall(runtime: ModelToolsRuntime, args: ShellAliasInput, theme: RenderTheme, context: unknown) {
  return renderAliasCall(runtime, "bash", toBashRenderArgs(args), theme, context, "shell");
}

function renderShellAliasResult(runtime: ModelToolsRuntime, result: unknown, options: ToolRenderResultOptions, theme: RenderTheme, context: unknown) {
  const args = toBashRenderArgs((context as RenderContext).args as ShellAliasInput);
  return renderAliasResult(runtime, "bash", args, result, options, theme, context, "shell");
}

type BuiltinAliasOptions<Input> = {
  name: string;
  label: string;
  description: string;
  parameters: TSchema;
  builtinName: BuiltinToolName;
  toArgs: (params: Input) => unknown;
  renderShell?: "self";
  validate?: (params: Input) => void;
  background?: (params: Input, ctx: ExtensionToolContext) => Promise<unknown> | undefined;
  mapResult?: <R>(params: Input, result: R) => R;
};

function registerBuiltinAlias<Input>(runtime: ModelToolsRuntime, pi: ExtensionAPI, options: BuiltinAliasOptions<Input>): void {
  pi.registerTool(
    defineTool({
      name: options.name,
      label: options.label,
      description: options.description,
      parameters: options.parameters,
      renderShell: options.renderShell,
      renderCall: (params, theme, context) =>
        renderAliasCall(runtime, options.builtinName, options.toArgs(params as Input), theme, context, options.label),
      renderResult: (result, renderOptions, theme, context) =>
        renderAliasResult(
          runtime,
          options.builtinName,
          options.toArgs((context as RenderContext).args as Input),
          result,
          renderOptions,
          theme,
          context,
          options.label,
        ),
      async execute(id, params, signal, onUpdate, ctx) {
        const input = params as Input;
        options.validate?.(input);
        const background = options.background?.(input, ctx);
        if (background) return background as any;
        const result = await createBuiltinDefinition(runtime, options.builtinName, ctx.cwd).execute(
          id,
          options.toArgs(input),
          signal,
          onUpdate,
          ctx,
        );
        return options.mapResult ? options.mapResult(input, result) : result;
      },
    }),
  );
}

function registerClaudeAliases(runtime: ModelToolsRuntime, pi: ExtensionAPI, repoDiscovery: boolean): void {
  const descriptions = claudeAliasToolDescriptions(repoDiscovery);

  registerBuiltinAlias(runtime, pi, {
    ...descriptions.Read,
    builtinName: "read",
    parameters: Type.Object({
      file_path: Type.String({ description: "Path to the file to read" }),
      offset: Type.Optional(Type.Number({ description: "Line number to start reading from" })),
      limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),
    }),
    toArgs: toReadArgs,
  });

  registerBuiltinAlias(runtime, pi, {
    ...descriptions.Edit,
    builtinName: "edit",
    parameters: Type.Object({
      file_path: Type.String({ description: "Path to the file to edit" }),
      old_string: Type.String({ description: "Exact text to replace" }),
      new_string: Type.String({ description: "Replacement text" }),
      replace_all: Type.Optional(Type.Boolean({ description: "Not supported by this adapter" })),
    }),
    renderShell: "self",
    toArgs: toEditArgs,
    validate: (params: { replace_all?: boolean }) => {
      if (params.replace_all) throw new Error("Edit.replace_all is not supported by the Pi edit adapter");
    },
  });

  registerBuiltinAlias(runtime, pi, {
    ...descriptions.Write,
    builtinName: "write",
    parameters: Type.Object({
      file_path: Type.String({ description: "Path to the file to write" }),
      content: Type.String({ description: "Complete file contents" }),
    }),
    toArgs: toWriteArgs,
  });

  registerBuiltinAlias(runtime, pi, {
    ...descriptions.Bash,
    builtinName: "bash",
    parameters: Type.Object({
      command: Type.String({ description: "Command to execute" }),
      description: Type.Optional(Type.String({ description: "Short command description" })),
      timeout: Type.Optional(Type.Number({ description: "Timeout in seconds" })),
      run_in_background: Type.Optional(Type.Boolean({ description: RUN_IN_BACKGROUND_DESCRIPTION })),
      max_runtime: Type.Optional(Type.Number({ description: MAX_RUNTIME_DESCRIPTION })),
    }),
    toArgs: toBashRenderArgs,
    background: (params: ShellAliasInput, ctx) => {
      if (!params.run_in_background) return undefined;
      requireBackgroundShell();
      return startBackgroundJob(ctx, { command: toShellCommand(params), description: params.description, maxRuntimeSeconds: params.max_runtime });
    },
    mapResult: (params: ShellAliasInput, result) => withShellReadHint(toShellCommand(params), result),
  });

  registerBuiltinAlias(runtime, pi, {
    ...descriptions.Grep,
    builtinName: "grep",
    parameters: Type.Object({
      pattern: Type.String({ description: "Search pattern" }),
      path: Type.Optional(Type.String({ description: "File or directory to search" })),
      glob: Type.Optional(Type.String({ description: "Glob filter" })),
      case_sensitive: Type.Optional(Type.Boolean({ description: "Case-sensitive search" })),
      regex: Type.Optional(Type.Boolean({ description: "Treat pattern as regex" })),
      before_context: Type.Optional(Type.Number({ description: "Lines before each match" })),
      after_context: Type.Optional(Type.Number({ description: "Lines after each match" })),
      context: Type.Optional(Type.Number({ description: "Lines around each match" })),
      max_count: Type.Optional(Type.Number({ description: "Maximum matches" })),
      limit: Type.Optional(Type.Number({ description: "Maximum matches" })),
    }),
    toArgs: toGrepArgs,
  });

  registerBuiltinAlias(runtime, pi, {
    ...descriptions.Glob,
    builtinName: "find",
    parameters: Type.Object({
      pattern: Type.String({ description: "Glob pattern" }),
      path: Type.Optional(Type.String({ description: "Directory to search" })),
    }),
    toArgs: (params) => params,
  });

}

async function runShellAlias(
  runtime: ModelToolsRuntime,
  resolveWorkdir: ReturnType<typeof registerShellWorkdir>,
  id: string,
  input: ShellAliasInput,
  signal: AbortSignal | undefined,
  onUpdate: Parameters<ReturnType<typeof createBashToolDefinition>["execute"]>[3],
  ctx: ExtensionToolContext,
) {
  const command = toShellCommand(input);
  if (!command) throw new Error("Missing shell command");
  if (input.run_in_background) requireBackgroundShell();
  const workdir = await resolveWorkdir(ctx, input.cwd ?? input.workdir);
  if (input.run_in_background) {
    return startBackgroundJob(ctx, { command, cwd: workdir, description: input.description, maxRuntimeSeconds: input.max_runtime });
  }
  const tool = runtime.dependencies.createBashToolDefinition(
    ctx.cwd,
    workdir ? { spawnHook: (spawnContext: BashSpawnContext) => ({ ...spawnContext, cwd: workdir }) } : undefined,
  );
  return withShellReadHint(command, await tool.execute(id, { command, timeout: timeoutSeconds(input) }, signal, onUpdate, ctx));
}

function registerCodexAliases(runtime: ModelToolsRuntime, pi: ExtensionAPI, repoDiscovery: boolean, resolveWorkdir: ReturnType<typeof registerShellWorkdir>): void {
	const descriptions = codexAliasToolDescriptions(repoDiscovery);
  const shellParameters = Type.Object({
    command: Type.String({ description: "The shell script to execute in the user's default shell" }),
    workdir: Type.Optional(Type.String({ description: "Working directory" })),
    cwd: Type.Optional(Type.String({ description: "Working directory" })),
    timeout_ms: Type.Optional(Type.Number({ description: "Timeout in milliseconds" })),
    timeout: Type.Optional(Type.Number({ description: "Timeout in seconds" })),
    run_in_background: Type.Optional(Type.Boolean({ description: RUN_IN_BACKGROUND_DESCRIPTION })),
    max_runtime: Type.Optional(Type.Number({ description: MAX_RUNTIME_DESCRIPTION })),
  });

  pi.registerTool(
    defineTool({
      ...descriptions.shellCommand,
      parameters: shellParameters,
      renderCall: (args, theme, context) => renderShellAliasCall(runtime, args, theme, context),
      renderResult: (result, options, theme, context) => renderShellAliasResult(runtime, result, options, theme, context),
      async execute(id, params, signal, onUpdate, ctx) {
        return runShellAlias(runtime, resolveWorkdir, id, params, signal, onUpdate, ctx) as any;
      },
    }),
  );

  pi.registerTool(
    defineTool({
      ...descriptions.applyPatch,
      parameters: Type.Object({
        input: Type.String({ description: "Complete patch text: either a unified diff or a Begin Patch block" }),
      }),
      prepareArguments: prepareApplyPatchArgs,
      executionMode: "sequential",
      async execute(_id, params, signal, _onUpdate, ctx) {
        const result = await applyPatch(ctx.cwd, params.input, signal);
        return { content: [{ type: "text", text: result.summary }], details: result };
      },
    }),
  );
}

function registerBackgroundAliases(runtime: ModelToolsRuntime, pi: ExtensionAPI): void {
  const tools = backgroundShellTools();
  if (!tools) return;
  // Builtin bash gains run_in_background; foreground calls keep the SDK implementation.
  const base = runtime.dependencies.createBashToolDefinition(process.cwd()) as AnyToolDefinition;
  const baseParameters = (base.parameters ?? Type.Object({ command: Type.String(), timeout: Type.Optional(Type.Number()) })) as any;
  pi.registerTool({
    ...base,
    name: "bash",
    label: base.label ?? "bash",
    description: `${base.description ?? "Execute a bash command."} Set run_in_background for dev servers, watchers and long runs.`,
    parameters: Type.Object({
      ...(baseParameters.properties ?? {}),
      run_in_background: Type.Optional(Type.Boolean({ description: RUN_IN_BACKGROUND_DESCRIPTION })),
      max_runtime: Type.Optional(Type.Number({ description: MAX_RUNTIME_DESCRIPTION })),
    }),
    async execute(id, params: any, signal, onUpdate, ctx) {
      if (params?.run_in_background) {
        requireBackgroundShell();
        return startBackgroundJob(ctx, { command: String(params.command ?? ""), maxRuntimeSeconds: params.max_runtime }) as any;
      }
      const { run_in_background: _bg, max_runtime: _max, ...rest } = params ?? {};
      return runtime.dependencies.createBashToolDefinition(ctx.cwd).execute(id, rest, signal, onUpdate, ctx);
    },
  } as AnyToolDefinition);
  pi.registerTool(defineTool({
    name: "BashOutput",
    label: "BashOutput",
    description: "Read new output from a background Bash job (run_in_background). Returns only output produced since the last read, plus status and log path. Omit bash_id to list this session's background jobs with id, status, pid, age and command.",
    parameters: Type.Object({
      bash_id: Type.Optional(Type.String({ description: "Background job id returned by Bash; omit to list this session's jobs" })),
      filter: Type.Optional(Type.String({ description: "Optional regular expression; only matching lines are returned" })),
    }),
    async execute(id, params, signal, onUpdate, ctx) {
      return tools.output.execute(id, { ...(params.bash_id ? { job_id: params.bash_id } : {}), ...(params.filter ? { filter: params.filter } : {}) }, signal, onUpdate, ctx);
    },
  }));
  pi.registerTool(defineTool({
    name: "KillShell",
    label: "KillShell",
    description: "Stop a background Bash job and its whole process group (SIGTERM, then SIGKILL).",
    parameters: Type.Object({ shell_id: Type.String({ description: "Background job id returned by Bash" }) }),
    async execute(id, params, signal, onUpdate, ctx) {
      return tools.kill.execute(id, { job_id: params.shell_id }, signal, onUpdate, ctx);
    },
  }));
}

function toolsForProfile(profile: ModelProfile): string[] | undefined {
  if (profile === "claude") return CLAUDE_ALIAS_TOOLS;
  if (profile === "codex") return CODEX_ALIAS_TOOLS;
  return undefined;
}

function backgroundToolsForProfile(profile: ModelProfile): string[] {
  if (!backgroundShellTools()) return [];
  return profile === "claude" ? CLAUDE_BACKGROUND_TOOLS : NATIVE_BACKGROUND_TOOLS;
}

function sameTools(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((tool, index) => tool === right[index]);
}

function applyToolProfile(pi: ExtensionAPI, model: unknown, baseTools: string[]): void {
	try {
		const targetTools = toolsForProfile(detectModelProfile(model));
		const preserveSelection = shouldPreserveSelection();
		const active = pi.getActiveTools();
		const preserved = active.filter((tool) => !MANAGED_TOOLS.has(tool));
		const selectedTargetTools = preserveSelection
			? selectSuitableToolsForModel(model, active.filter((tool) => MANAGED_TOOLS.has(tool)))
			: targetTools;
		const next = [...preserved, ...(selectedTargetTools ?? baseTools), ...backgroundToolsForProfile(detectModelProfile(model))];
		const nextTools = [...new Set(next)];
		if (!sameTools(active, nextTools)) pi.setActiveTools(nextTools);
	} catch (error) {
		ignoreStaleExtensionContextError(error);
	}
}

function shouldPreserveSelection(env: NodeJS.ProcessEnv = process.env): boolean {
	return [env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION, env.MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION]
		.some((value) => typeof value === "string" && /^(1|true|yes|on)$/i.test(value.trim()));
}

export default function modelTools(pi: ExtensionAPI, dependencies: Partial<ModelToolsDependencies> = {}): void {
  const runtime = createModelToolsRuntime(dependencies);
  const resolveWorkdir = registerShellWorkdir(pi);
  const repoDiscovery = true;
  registerClaudeAliases(runtime, pi, repoDiscovery);
  registerCodexAliases(runtime, pi, repoDiscovery, resolveWorkdir);
  registerBackgroundAliases(runtime, pi);
  registerAliasSkillsPrompt(pi);

  let baseTools: string[] = [];

  pi.on("session_start", (_event, ctx) => {
    try {
      baseTools = pi.getActiveTools().filter((tool) => !MANAGED_TOOLS.has(tool));
      applyToolProfile(pi, ctx.model, baseTools);
    } catch (error) {
      ignoreStaleExtensionContextError(error);
    }
  });

  pi.on("model_select", (event) => {
    try {
      applyToolProfile(pi, event.model, baseTools);
    } catch (error) {
      ignoreStaleExtensionContextError(error);
    }
  });
}

export { applyPatch, parseApplyPatch } from "./apply-patch";
export { detectModelProfile, prepareApplyPatchArgs, selectSuitableToolsForModel, toGrepArgs, toShellCommand } from "./tool-args";
