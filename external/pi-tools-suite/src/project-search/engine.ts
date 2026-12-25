import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { findProjectRoot } from "../lib/project.js";
import { diagnosticErrorType, suiteDiagnostics } from "../lib/suite-diagnostics.js";
import { withTaskDatabase } from "../project-tasks/storage.js";
import { validateTaskDocument, type ProjectTask } from "../project-tasks/schema.js";
import { cachedProjectSemantics, type SemanticSearchOptions } from "./semantic.js";
import { searchSessionChunks, listIndexedSessions } from "./session-chunks.mjs";
import { excludeSessionAttachments } from "./session-text.mjs";
import { searchSemanticCommits, type CommitSemanticServices } from "./semantic-commit-indexer.js";
import type { CachedSessionCandidate } from "./semantic-cache.js";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import { searchNativeProject } from "./native.js";
import type { NativeSearchRequest, NativeSearchResponse } from "./native-contract.js";
import type { FederatedRerankContext, NativeRerankContext } from "./native-contract.js";
import { prepareFederatedRerank, rerankFederated } from "./federation-reranker.mjs";
import { selectFederatedCandidates, applyFederatedOrder } from "./federation-ranking.mjs";
import { preferDistinctFiles, prioritizeIdentifiers } from "./native-ranking.mjs";
import { SessionReadCache } from "./session-read-cache.mjs";

const exec = promisify(execFile);
export const PROJECT_SEARCH_SOURCES = ["sessions", "tasks", "commits", "code", "knowledge"] as const;
export type ProjectSearchSource = typeof PROJECT_SEARCH_SOURCES[number];
export const INDEX_SEARCH_MODES = ["hybrid", "semantic", "lexical"] as const;
export type IndexSearchMode = typeof INDEX_SEARCH_MODES[number];

export interface ProjectSearchParams {
  query: string;
  sources?: ProjectSearchSource[];
  limit?: number;
  projectPath?: string;
  indexMode?: IndexSearchMode;
  /** Options apply to Code/Knowledge sources only. */
  pathPrefix?: string;
  maxFiles?: number;
  includeContent?: boolean;
  dedupeFile?: boolean;
  excludeTests?: boolean;
  includeTests?: boolean;
}

export interface ProjectSearchHit {
  kind: ProjectSearchSource;
  id: string;
  title: string;
  snippet: string;
  content?: string;
  score: number;
  /** Code/Knowledge: project-relative path and matching line range. */
  path?: string;
  startLine?: number;
  endLine?: number;
  /** Session: native Pi session ID; usable by session management tools. */
  sessionId?: string;
  /** Native Pi session file path, usable when opening a past session. */
  sessionPath?: string;
  /** Task: ID in .pi/tasks.sqlite. */
  taskId?: string;
  /** Commit: full HEAD-reachable Git hash. */
  hash?: string;
  /** Commit: project-relative changed paths. */
  changedPaths?: string[];
  /** Reused an up-to-date task or explicitly named session vector. */
  semantic?: boolean;
}

export interface ProjectSearchResponse {
  projectRoot: string;
  query: string;
  sources: ProjectSearchSource[];
  hits: ProjectSearchHit[];
  notices: string[];
}

export interface SessionRecord {
  id: string;
  path: string;
  cwd: string;
  name?: string;
  firstMessage: string;
  revision?: string;
  fileStamp?: string;
}

export interface SessionBoundary {
  firstText: string;
  finalText: string;
}

export interface ProjectSearchServices {
  listSessions?(cwd: string, signal: AbortSignal): Promise<SessionRecord[]>;
  readSession?(path: string, signal: AbortSignal): Promise<SessionBoundary | undefined>;
  git?(cwd: string, args: string[], signal: AbortSignal): Promise<string>;
  native?(cwd: string, request: NativeSearchRequest, signal: AbortSignal): Promise<NativeSearchResponse>;
  /** Optional test-only overrides; production uses shared read-only cache,
   * explicit global semantic provider configuration and shared credentials. */
  semantic?: SemanticSearchOptions;
  commitSemantic?: CommitSemanticServices;
  reranker?: { rerankerKey?: () => Promise<string | undefined>; rerank?: (query: string, documents: string[], model: string, key: string, signal: AbortSignal) => Promise<unknown> };
}

const MAX_OUTPUT = 12_000;
const MAX_SESSIONS = 1000;
const MAX_COMMITS = 5000;
const MAX_SESSION_FILE = 4 * 1024 * 1024;
const STOP_WORDS = new Set(["как", "почему", "когда", "где", "зачем", "что", "какие", "какой", "какая", "кто",
  "мы", "наш", "наша", "наши", "для", "это", "и", "или", "по", "в", "на", "из", "the", "why", "how", "when",
  "where", "what", "which", "who", "for", "with", "and", "from", "about", "did", "does", "our", "was"]);

function tokens(text: string): string[] {
  return text.normalize("NFKC").replace(/([a-z])([A-Z])/gu, "$1 $2").toLowerCase()
    .replace(/ё/gu, "е").match(/[\p{L}\p{N}]+/gu) ?? [];
}
function terms(query: string): string[] {
  const words = [...new Set(tokens(query))].slice(0, 16);
  return words.filter(term => term.length > 1 && !STOP_WORDS.has(term)).slice(0, 8).length
    ? words.filter(term => term.length > 1 && !STOP_WORDS.has(term)).slice(0, 8)
    : words.slice(0, 8);
}
function scoreMatch(queryTerms: readonly string[], title: string, text: string): number {
  const label = tokens(title).join(" ");
  const body = tokens(text).join(" ");
  if (!queryTerms.length) return 0;
  let matched = 0, points = 0;
  for (const term of queryTerms) {
    if (label.includes(term)) { points += 3; matched++; }
    else if (body.includes(term)) { points += 1.2; matched++; }
  }
  if (!matched || (queryTerms.length >= 4 && matched < 2)) return 0;
  return points / (3 * queryTerms.length);
}
function preview(value: string, length = 380): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  return normalized.length > length ? `${normalized.slice(0, length - 1)}…` : normalized;
}
function boundedLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 20;
}
function boundedFiles(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 50;
}
export type ParsedProjectSearchParams = Required<Pick<ProjectSearchParams, "query" | "sources" | "limit" | "indexMode">> & Omit<ProjectSearchParams, "query" | "sources" | "limit" | "indexMode">;
export function parseProjectSearchParams(value: unknown): { params?: ParsedProjectSearchParams; error?: string } {
  const invalid = (message: string) => ({ error: `Invalid project_search request: ${message}` });
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("expected an object");
  const p = value as Record<string, unknown>;
  const flags = ["includeContent", "dedupeFile", "excludeTests", "includeTests"] as const;
  if (Object.keys(p).some(key => !["query", "sources", "limit", "projectPath", "indexMode",
    "pathPrefix", "maxFiles", ...flags].includes(key))) return invalid("unknown argument");
  if (typeof p.query !== "string" || !p.query.trim() || p.query.length > 2048 || p.query.includes("\0")) return invalid("query must be 1–2048 characters");
  if (p.query.trim().startsWith("-")) return invalid("query must not start with an option prefix");
  if (p.limit !== undefined && !boundedLimit(p.limit)) return invalid("limit must be an integer from 1 to 20");
  if (p.projectPath !== undefined && (typeof p.projectPath !== "string" || !p.projectPath.trim()
    || p.projectPath.includes("\0") || p.projectPath.length > 4096)) return invalid("invalid projectPath");
  if (p.indexMode !== undefined && !INDEX_SEARCH_MODES.includes(p.indexMode as IndexSearchMode)) return invalid("indexMode must be hybrid, semantic or lexical");
  if (p.pathPrefix !== undefined && (typeof p.pathPrefix !== "string" || !p.pathPrefix.trim()
    || p.pathPrefix.length > 1024 || p.pathPrefix.includes("\0")
    || p.pathPrefix.startsWith("/") || p.pathPrefix.startsWith("~") || p.pathPrefix.includes("\\")
    || p.pathPrefix.split("/").some(segment => !segment || segment === "." || segment === ".." || segment.startsWith("-")))) {
    return invalid("pathPrefix must be a safe project-relative path");
  }
  if (p.maxFiles !== undefined && !boundedFiles(p.maxFiles)) return invalid("maxFiles must be an integer from 1 to 50");
  if (flags.some(flag => p[flag] !== undefined && typeof p[flag] !== "boolean")) return invalid("search flags must be booleans");
  if (p.includeTests === true && p.excludeTests === true) return invalid("includeTests and excludeTests are mutually exclusive");
  const sources = p.sources === undefined ? [...PROJECT_SEARCH_SOURCES] : p.sources;
  if (!Array.isArray(sources) || !sources.length || sources.length > PROJECT_SEARCH_SOURCES.length
    || !sources.every(source => typeof source === "string" && PROJECT_SEARCH_SOURCES.includes(source as ProjectSearchSource))
    || new Set(sources).size !== sources.length) return invalid("sources must be unique search categories");
  const selected = sources as ProjectSearchSource[];
  return { params: { query: p.query.trim(), sources: selected, limit: p.limit as number | undefined ?? 10,
    indexMode: p.indexMode as IndexSearchMode | undefined ?? "hybrid",
    ...(typeof p.projectPath === "string" ? { projectPath: p.projectPath } : {}),
    ...(typeof p.pathPrefix === "string" ? { pathPrefix: p.pathPrefix } : {}),
    ...(p.maxFiles !== undefined ? { maxFiles: p.maxFiles as number } : {}),
    ...Object.fromEntries(flags.filter(flag => p[flag] !== undefined).map(flag => [flag, p[flag]])),
  } };
}

export async function resolveSearchRoot(cwd: string, projectPath?: string): Promise<string> {
  const selected = projectPath === "~" ? homedir()
    : projectPath?.startsWith("~/") ? path.join(homedir(), projectPath.slice(2))
    : projectPath ? path.resolve(cwd, projectPath) : findProjectRoot(cwd);
  const canonical = await realpath(selected);
  const stat = await lstat(canonical);
  if (!stat.isDirectory()) throw new Error("Selected project is not a directory");
  return canonical;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return excludeSessionAttachments(content).slice(0, 4096);
  if (!Array.isArray(content)) return "";
  return excludeSessionAttachments(content.flatMap(block => block && typeof block === "object" && block.type === "text"
    && typeof block.text === "string" ? [block.text] : []).join("\n")).slice(0, 4096);
}
/** Same first/last completed assistant boundaries as the Desktop search index. */
// Two 4096-character boundaries can exceed 8 KiB after UTF-8/JSON encoding.
const boundaryCache = new SessionReadCache<SessionBoundary>({ maxBytes: 32768 });
const boundaryRevision = (info: import("node:fs").Stats) =>
  `${info.dev}:${info.ino}:${info.nlink}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
export async function readSessionBoundary(pathname: string, signal: AbortSignal): Promise<SessionBoundary | undefined> {
  signal.throwIfAborted();
  const info = await lstat(pathname).catch(() => undefined);
  if (!info?.isFile() || info.isSymbolicLink() || info.size > MAX_SESSION_FILE || !pathname.endsWith(".jsonl")) return undefined;
  signal.throwIfAborted();
  const revision = boundaryRevision(info);
  const cached = boundaryCache.get(pathname, revision);
  if (cached) return cached;
  const entries = SessionManager.open(pathname).getBranch();
  signal.throwIfAborted();
  let firstText = "", finalText = "";
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user" && !firstText) firstText = messageText(message.content);
    if (message.role === "assistant" && message.stopReason === "stop") finalText = messageText(message.content);
  }
  const after = await lstat(pathname).catch(() => undefined);
  signal.throwIfAborted();
  if (!after?.isFile() || after.isSymbolicLink() || boundaryRevision(after) !== revision) return undefined;
  const snapshot = { firstText, finalText };
  boundaryCache.set(pathname, revision, snapshot);
  return snapshot;
}

async function searchSessions(root: string, queryTerms: readonly string[], signal: AbortSignal, deps: ProjectSearchServices): Promise<{ hits: ProjectSearchHit[]; notices: string[]; records: CachedSessionCandidate[] }> {
  const discovered = await (deps.listSessions ?? listIndexedSessions)(root, signal);
  signal.throwIfAborted();
  const relevant: SessionRecord[] = [];
  for (const session of discovered) {
    signal.throwIfAborted();
    if (!session.cwd || path.resolve(session.cwd) === root
      || await realpath(session.cwd).catch(() => undefined) === root) relevant.push(session);
  }
  const items = relevant.slice(0, MAX_SESSIONS);
  const hits: ProjectSearchHit[] = [];
  const records: CachedSessionCandidate[] = [];
  let unreadable = 0;
  for (const [index, session] of items.entries()) {
    signal.throwIfAborted();
    const firstMessage = excludeSessionAttachments(session.firstMessage);
    const title = (session.name?.trim() || firstMessage.trim().slice(0, 140) || session.id).slice(0, 240);
    let content: SessionBoundary | undefined;
    try {
      // Injected legacy adapters are test seams; production queries use only
      // indexed snippets/chunks, including the first query in a new process.
      if (deps.readSession) content = await deps.readSession(session.path, signal);
    } catch {
      signal.throwIfAborted();
      unreadable++;
    }
    const first = content?.firstText ?? firstMessage.slice(0, 4096);
    const last = content?.finalText ?? "";
    records.push({ ...session, snippet: preview(`First: ${first.slice(0, 180)}\nFinal: ${last.slice(0, 180)}`) });
    if (index % 32 === 31) await yieldToLoop();
    const score = scoreMatch(queryTerms, title, `${session.id} ${first} ${last}`);
    if (!score) continue;
    hits.push({
      kind: "sessions", id: `sessions:${session.id}`, sessionId: session.id,
      sessionPath: session.path, title, score,
      snippet: records[records.length - 1]!.snippet!,
    });
  }
  const notices: string[] = [];
  if (!deps.listSessions && !relevant.length) notices.push("Sessions: no current indexed sessions; background indexing may be pending. Queries do not scan session files.");
  if (relevant.length > MAX_SESSIONS) notices.push(`Sessions: inspected the ${MAX_SESSIONS.toLocaleString("en-US")} most recent sessions; narrow the query if older history is needed.`);
  for(const chunk of await searchSessionChunks(root,records,queryTerms.join(" "),signal)) {
    const session = records.find(record=>record.id===chunk.id)!;
    const position = hits.findIndex(hit=>hit.id===`sessions:${chunk.id}`);
    const hit: ProjectSearchHit = {kind:"sessions",id:`sessions:${chunk.id}`,sessionId:chunk.id,sessionPath:session.path,
      title:session.name?.trim() || excludeSessionAttachments(session.firstMessage).slice(0,140) || session.id,
      snippet:chunk.snippet,score:chunk.score};
    if(position<0) hits.push(hit);else hits[position]=hit;
  }
  if (unreadable) notices.push(`Sessions: ${unreadable} session files could not be read.`);
  return { hits, notices, records };
}

async function searchTasks(root: string, queryTerms: readonly string[], signal: AbortSignal): Promise<{ hits: ProjectSearchHit[]; notices: string[]; records: ProjectTask[]; safe: boolean }> {
  const folder = await lstat(path.join(root, ".pi")).catch(() => undefined);
  if (!folder?.isDirectory() || folder.isSymbolicLink()) return { hits: [], notices: [], records: [], safe: !folder };
  signal.throwIfAborted();
  let tasks: ProjectTask[];
  let attachmentNames = new Map<string, string[]>();
  try {
    ({ tasks, attachmentNames } = await withTaskDatabase(path.join(root, ".pi"), "read", db => {
      if (!db) return { tasks: [], attachmentNames: new Map<string, string[]>() };
      // One SQLite read snapshot owns both task payloads and the association
      // metadata. Never open blobs or read unrelated files for search.
      db.exec("BEGIN");
      try {
      const rows = db.prepare("SELECT id,payload FROM tasks ORDER BY position ASC,id ASC LIMIT 10001")
        .all() as Array<{id: string; payload: string}>;
      const tasks = rows.map(row => {
        // Cross-task references must be checked against the FULL document.
        const task = validateTaskDocument({ version: 1, tasks: [JSON.parse(row.payload)] }, false).tasks[0]!;
        if (task.id !== row.id) throw new Error("Task payload id does not match database row");
        return task;
      });
      validateTaskDocument({ version: 1, tasks });
      const names = new Map<string, string[]>();
      for (const row of db.prepare("SELECT t.task_id AS id,a.name AS name FROM task_attachments t JOIN attachments a ON a.hash=t.hash ORDER BY t.task_id,t.ordinal,t.hash").all() as Array<{id: string; name: string}>) {
        if (typeof row.name !== "string") throw new Error("Invalid attachment name");
        const values = names.get(row.id) ?? [];
        values.push(row.name.slice(0, 256));
        names.set(row.id, values);
      }
      db.exec("COMMIT");
      return { tasks, attachmentNames: names };
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    }));
  } catch (error) {
    return { hits: [], notices: [`Tasks: invalid or unsafe SQLite project task database (${error instanceof Error ? error.message : String(error)}).`], records: [], safe: false };
  }
  const hits: ProjectSearchHit[] = [];
  const byId = new Map(tasks.map(task => [task.id, task]));
  const backlinks = new Map<string, ProjectTask[]>();
  for (const task of tasks) for (const id of task.relatedTaskIds ?? []) {
    const related = backlinks.get(id) ?? [];
    related.push(task);
    backlinks.set(id, related);
  }
  for (const task of tasks.slice(0, 10_000)) {
    signal.throwIfAborted();
    const description = task.description ?? "";
    const title = (task.title.trim()
      ? task.title : description.split("\n").find(s => s.trim()) ?? "Untitled task").trim().slice(0, 200);
    const references = [
      ...(task.links ?? []),
      ...(task.parentId ? [task.parentId, byId.get(task.parentId)?.title ?? ""] : []),
      ...(task.relatedTaskIds ?? []).flatMap(id => [id, byId.get(id)?.title ?? ""]),
      ...(backlinks.get(task.id) ?? []).flatMap(other => [other.id, other.title]),
      ...(attachmentNames.get(task.id) ?? []),
      task.sessionId ?? "", task.modelRef ?? "", task.epic ? "epic эпик" : "",
    ].join(" ");
    const metadata = `${task.id} ${task.type} ${task.status} ${task.priority} ${description} ${references}`;
    const score = scoreMatch(queryTerms, title, metadata);
    if (!score) continue;
    hits.push({ kind: "tasks", id: `tasks:${task.id}`, taskId: task.id, title,
      snippet: preview(`${task.status ?? ""} · ${task.type ?? ""} · ${task.priority ?? ""} · ${description}`), score });
  }
  return { hits, notices: tasks.length > 10_000 ? ["Tasks: truncated to 10,000 saved tasks."] : [], records: tasks, safe: true };
}

/** Git-owned, HEAD-only history; never reads or retains patches except on explicit patch:<literal>. */
export async function safeGit(root: string, args: string[], signal: AbortSignal): Promise<string> {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  const { stdout } = await exec("git", ["--no-pager", "--no-replace-objects", ...args], {
    cwd: root,
    env: { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 12 * 1024 * 1024,
    signal,
  });
  return stdout;
}

export interface CommitRecord {
  hash: string;
  shortHash: string;
  title: string;
  author: string;
  date: string;
  message: string;
  paths: string[];
}

export function parseGitHistory(output: string): CommitRecord[] {
  const commits: CommitRecord[] = [];
  let fields: string[] = [];
  let paths: string[] = [];
  for (const piece of output.split("\0")) {
    if (/^PIX-PROJECT-COMMIT:[a-f0-9]{40,64}$/u.test(piece)) {
      fields = [piece.slice("PIX-PROJECT-COMMIT:".length)];
      paths = [];
      continue;
    }
    if (!fields.length) continue;
    if (fields.length < 6) {
      fields.push(piece);
      if (fields.length === 6) {
        const [hash, shortHash, title, author, date, message] = fields;
        commits.push({ hash: hash!, shortHash: shortHash!, title: title!, author: author!, date: date!, message: message!, paths });
      }
      continue;
    }
    const filename = piece.replace(/^\n/u, "");
    if (filename && paths.length < 256 && filename.length <= 1024) paths.push(filename);
  }
  return commits;
}

async function searchCommits(root: string, query: string, queryTerms: readonly string[], signal: AbortSignal, deps: ProjectSearchServices): Promise<{ hits: ProjectSearchHit[]; notices: string[]; records: CommitRecord[] }> {
  const pickaxe = /^patch:\s*(.{1,256})$/iu.exec(query)?.[1]?.trim();
  const args = [
    "log", "HEAD", "--no-decorate", "--no-show-signature", "--no-renames",
    "--no-ext-diff", "--no-textconv", "-z",
    `--max-count=${pickaxe ? 50 : MAX_COMMITS}`,
    "--format=PIX-PROJECT-COMMIT:%H%x00%h%x00%s%x00%an%x00%aI%x00%B%x00",
    "--name-only",
    ...(pickaxe ? ["-G", pickaxe.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")] : []),
  ];
  const output = await (deps.git ?? safeGit)(root, args, signal);
  signal.throwIfAborted();
  const commits = parseGitHistory(output);
  const hits: ProjectSearchHit[] = [];
  for (const commit of commits) {
    const score = pickaxe ? 1 : scoreMatch(queryTerms, commit.title,
      `${commit.hash} ${commit.shortHash} ${commit.author} ${commit.message} ${commit.paths.join(" ")}`);
    if (!score) continue;
    hits.push({
      kind: "commits", id: `commits:${commit.hash}`, hash: commit.hash,
      title: commit.title.slice(0, 240), score, changedPaths: commit.paths.slice(0, 64),
      snippet: preview(`${commit.shortHash} · ${commit.author} · ${commit.date} · ${commit.message.slice(0, 240)}\nChanged: ${commit.paths.slice(0, 5).join(", ")}`),
    });
  }
  const notices = commits.length >= (pickaxe ? 50 : MAX_COMMITS)
    ? [`Commits: scanned at most ${pickaxe ? 50 : MAX_COMMITS} HEAD ancestors/matches; older history may need a narrower query.`] : [];
  return { hits, notices, records: commits };
}

const NATIVE_UNAVAILABLE = "Native Code/Knowledge unavailable; other local sources remain available.";

async function searchRepository(root: string, query: string, kinds: ("code" | "knowledge")[], params: ProjectSearchParams,
  signal: AbortSignal, deps: ProjectSearchServices, federating: boolean,
  nativeContext: NativeRerankContext): Promise<{ hits: ProjectSearchHit[]; notices: string[] }> {
  try {
    const response = await (deps.native ?? searchNativeProject)(root, {
      query, sources: kinds, mode: params.indexMode, limit: 100, pathPrefix: params.pathPrefix,
      includeContent: federating || params.includeContent, dedupeFile: federating ? false : params.dedupeFile, skipRerank: true,
      excludeTests: params.excludeTests, includeTests: params.includeTests,
    }, signal);
    signal.throwIfAborted();
    const cap = params.maxFiles ?? (params.includeContent ? 1 : 3);
    for (const { source, code } of response.failures ?? []) {
      suiteDiagnostics.report("warn", "search", "native-source-failed", root, { source, ...(code ? { code } : {}) });
    }
    if (!response.status.generation && !response.status.complete) {
      return { hits: [], notices: [NATIVE_UNAVAILABLE, ...response.notices] };
    }
    Object.assign(nativeContext, response.rerankContext);
    const hits = federating ? response.hits : kinds.flatMap(kind => response.hits.filter(hit => hit.kind === kind).slice(0, cap));
    return { hits, notices: response.notices };
  } catch (error) {
    signal.throwIfAborted();
    suiteDiagnostics.report("warn", "search", "native-search-failed", root, { errorType: diagnosticErrorType(error) });
    return { hits: [], notices: [NATIVE_UNAVAILABLE] };
  }
}

/** Federated retrieval with the same native repository backend as Desktop. */
export async function searchProject(
  cwd: string, params: ProjectSearchParams, deps: ProjectSearchServices,
  signal: AbortSignal = new AbortController().signal,
): Promise<ProjectSearchResponse> {
  const parsed = parseProjectSearchParams(params);
  if (!parsed.params) throw new Error(parsed.error ?? "Invalid project_search request");
  const { projectPath } = parsed.params;
  signal.throwIfAborted();
  const root = await resolveSearchRoot(cwd, projectPath);
  return withSourcePolicy(root, signal, owned => searchEnabledProject(root, parsed.params!, deps, owned));
}
async function searchEnabledProject(root: string, params: NonNullable<ReturnType<typeof parseProjectSearchParams>["params"]>,
  deps: ProjectSearchServices, signal: AbortSignal): Promise<ProjectSearchResponse> {
  const parsed = { params };
  const { query, sources, limit } = params;
  const policy = await readSourcePolicy(root);
  signal.throwIfAborted();
  const all: ProjectSearchHit[] = [], notices: string[] = [];
  const allowed = sources.filter(source => policy.enabled[source]);
  const wanted = /^patch:/iu.test(query) ? allowed.filter(source => source === "commits") : allowed;
  if (policy.error) notices.push(policy.error);
  if (allowed.length !== sources.length) notices.push("Disabled project search sources were skipped.");
  let rerankContext: FederatedRerankContext | undefined;
  const nativeContext: NativeRerankContext = {};
  if (params.indexMode !== "lexical") {
    try {
      const prepared = await prepareFederatedRerank(root, wanted, AbortSignal.any([signal, AbortSignal.timeout(4000)]));
      rerankContext = prepared.context;
    } catch { signal.throwIfAborted(); notices.push("Search reranking context unavailable; original ranking retained."); }
  }
  const queryTerms = terms(query);
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 60_000);
  const deadline = AbortSignal.any([signal, timeout.signal]);
  let wake!: () => void;
  const deadlineReached = new Promise<void>(resolve => { wake = resolve; });
  const onAbort = () => wake();
  deadline.addEventListener("abort", onAbort, { once: true });
  const jobs: Array<Promise<void>> = [];
  const collect = (label: string, run: () => Promise<{ hits: ProjectSearchHit[]; notices: string[] }>): void => {
    jobs.push((async () => {
      try {
        const response = await run();
        if (!deadline.aborted) {
          all.push(...response.hits);
          notices.push(...response.notices);
        }
      } catch {
        if (signal.aborted) return;
        notices.push(`${label}: source unavailable or timed out; other results remain available.`);
      }
    })());
  };
  const taskSource = wanted.includes("tasks") ? searchTasks(root, queryTerms, deadline) : undefined;
  const capturedSessions = new Map<string, CachedSessionCandidate>();
  const sessionSource = wanted.includes("sessions") ? searchSessions(root, queryTerms, deadline, deps).then(result => {
    for (const record of result.records) capturedSessions.set(record.id, record);
    return result;
  }) : undefined;
  if (taskSource) collect("Tasks", () => taskSource);
  if (sessionSource) collect("Sessions", () => sessionSource);
  if ((taskSource || sessionSource) && ["hybrid", "semantic"].includes(parsed.params.indexMode)) {
    collect("Cached semantics", async () => {
      // Wait for authoritative local snapshots, not for unrelated repository/Git work.
      // Run only once, so Tasks and Sessions share the same query embedding.
      const [taskResult, sessionResult] = await Promise.allSettled([
        taskSource ?? Promise.resolve({ records: [] as ProjectTask[], safe: true }),
        sessionSource ?? Promise.resolve({ records: [] as CachedSessionCandidate[] }),
      ]);
      deadline.throwIfAborted();
      const tasks = taskResult.status === "fulfilled" ? taskResult.value.records : [];
      const sessions = sessionResult.status === "fulfilled" ? sessionResult.value.records : [];
      if (!tasks.length && !sessions.length && !(taskSource && taskResult.status === "fulfilled" && taskResult.value.safe)) {
        return { hits: [], notices: [] };
      }
      const semantic = await cachedProjectSemantics(root, query, {
        tasks, sessions, tasksSelected: Boolean(taskSource),
        tasksSafe: !taskSource || (taskResult.status === "fulfilled" && taskResult.value.safe === true),
      }, deadline, deps.semantic);
      deadline.throwIfAborted();
      const hits: ProjectSearchHit[] = [];
      for (const task of tasks) {
        const similarity = semantic.tasks.get(task.id);
        if (similarity === undefined) continue;
        const description = task.description ?? "";
        const title = (task.title.trim() || description.split("\n").find(s => s.trim()) || "Untitled task").trim().slice(0, 200);
        hits.push({ kind: "tasks", id: `tasks:${task.id}`, taskId: task.id, title,
          snippet: preview(`${task.status} · ${task.type} · ${task.priority} · ${description}`),
          score: 0.2 + similarity * 0.8, semantic: true });
      }
      for (const session of sessions) {
        const similarity = semantic.sessions.get(session.id);
        if (similarity === undefined) continue;
        const title = (session.name?.trim() || excludeSessionAttachments(session.firstMessage).trim().slice(0, 140) || session.id).slice(0, 240);
        hits.push({ kind: "sessions", id: `sessions:${session.id}`, sessionId: session.id,
          sessionPath: session.path, title, snippet: semantic.chunks.get(session.id)?.snippet ?? session.snippet ?? "Saved session name",
          score: 0.2 + similarity * 0.8, semantic: true });
      }
      return { hits, notices: semantic.notices };
    });
  }
  const commitsSource = wanted.includes("commits") ? searchCommits(root, query, queryTerms, deadline, deps) : undefined;
  if (commitsSource) collect("Commits", () => commitsSource);
  if (commitsSource && ["hybrid", "semantic"].includes(parsed.params.indexMode) && !/^patch:/iu.test(query)) {
    collect("Semantic Commits", async () => {
      const result = await commitsSource;
      deadline.throwIfAborted();
      if (!result.records.length) return { hits: [], notices: [] };
      const readHead = async (owned: AbortSignal) => {
        const output = deps.git ? await deps.git(root, ["rev-parse", "HEAD"], owned)
          : await safeGit(root, ["rev-parse", "HEAD"], owned);
        return output.trim();
      };
      return searchSemanticCommits(root, result.records, query, readHead, deadline, deps.commitSemantic);
    });
  }
  const repositoryKinds = wanted.filter((source): source is "code" | "knowledge" => source === "code" || source === "knowledge");
  if (repositoryKinds.length) collect("Code/Knowledge", () => searchRepository(root, query, repositoryKinds, parsed.params!, deadline, deps, !!rerankContext, nativeContext));
  try {
    await Promise.race([
      Promise.allSettled(jobs),
      deadlineReached,
    ]);
    signal.throwIfAborted();
    if (timeout.signal.aborted) notices.push("Some sources exceeded the 60-second search deadline.");
  } finally {
    deadline.removeEventListener("abort", onAbort);
    clearTimeout(timer);
  }
  if (/^patch:/iu.test(query) && wanted.length !== allowed.length) notices.push("patch: only searches changed Git lines; other sources were skipped.");
  const sorted = all.sort((a, b) => b.score - a.score || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  const unique = new Map<string, ProjectSearchHit>();
  for (const hit of sorted) {
    const previous = unique.get(hit.id);
    if (!previous) { unique.set(hit.id, hit); continue; }
    if (previous.semantic || hit.semantic) {
      // Preserve current lexical metadata/snippets; semantic evidence can
      // rank an item even with zero literal query-term matches.
      const lexical = previous.semantic ? hit : previous;
      unique.set(hit.id, { ...lexical, score: Math.max(previous.score, hit.score), semantic: true });
    }
  }
  let ranked: ProjectSearchHit[] = prioritizeIdentifiers(preferDistinctFiles([...unique.values()]), query);
  if (rerankContext && !deadline.aborted && ranked.length) {
    const candidates: ProjectSearchHit[] = selectFederatedCandidates(ranked);
    const response = await rerankFederated(root, { query, context: rerankContext, candidates, nativeContext }, { ...deps.reranker, signal: deadline });
    notices.push(...response.notices);
    const reordered: ProjectSearchHit[] | undefined = applyFederatedOrder(candidates, response.order);
    if (reordered) {
      ranked = reordered;
      if (unique.size > candidates.length) notices.push("Search reranking candidate limit reached; results are partial.");
    }
  }
  const counts = new Map<string, number>(), files = new Set<string>();
  ranked = preferDistinctFiles(ranked).filter(hit => {
    if (hit.kind !== "code" && hit.kind !== "knowledge") return true;
    const key = `${hit.kind}:${hit.path}`;
    if (files.has(key)) return !params.dedupeFile;
    const count = (counts.get(hit.kind) ?? 0) + 1;
    if (count > (params.maxFiles ?? (params.includeContent ? 1 : 3))) return false;
    files.add(key);
    counts.set(hit.kind, count);
    return true;
  }).map(hit => {
    if (params.includeContent) return hit;
    const { content, ...compact } = hit; return compact;
  });
  signal.throwIfAborted();
  if (!deps.listSessions && ranked.some(hit => hit.kind === "sessions")) {
    const current = new Map((await listIndexedSessions(root, signal)).map(session => [session.id, session]));
    ranked = ranked.filter(hit => {
      if (hit.kind !== "sessions") return true;
      const fresh = current.get(hit.sessionId ?? ""), captured = capturedSessions.get(hit.sessionId ?? "");
      return fresh?.path === hit.sessionPath && fresh?.revision === captured?.revision && fresh?.fileStamp === captured?.fileStamp;
    });
  }
  return { projectRoot: root, query, sources: wanted, hits: ranked.slice(0, limit),
    notices: [...new Set(notices)] };
}

/** Short human-readable result and machine-readable structured details. */
export function formatProjectSearch(response: ProjectSearchResponse): string {
  const lines = [`Project search: ${response.query}`, `Project: ${response.projectRoot}`,
    `Sources: ${response.sources.join(", ")}`];
  if (!response.hits.length) lines.push("No matching results found in the searched sources.");
  response.hits.forEach((hit, index) => {
    const target = hit.path ? `${hit.path}:${hit.startLine}-${hit.endLine}`
      : hit.hash ? `commit ${hit.hash}`
      : hit.taskId ? `task ${hit.taskId}`
      : hit.sessionId ? `session ${hit.sessionId}` : hit.id;
    lines.push(`\n${index + 1}. [${hit.kind}] ${hit.title} (${target})`,
      `   Source ID: ${hit.id}`,
      `   ${hit.content ?? hit.snippet}`);
  });
  if (response.notices.length) lines.push("\nNotices:", ...response.notices.map(n => `- ${n}`));
  let result = lines.join("\n");
  if (result.length > MAX_OUTPUT) result = result.slice(0, MAX_OUTPUT - 80) + "\n[Output truncated; narrow sources/query.]";
  return result;
}
import { readSourcePolicy, withSourcePolicy } from "./source-policy.mjs";
