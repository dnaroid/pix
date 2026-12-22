import type { FileLinkValidation } from "../lib/file-link-kind";

export type FileLinkScope = "project" | "local";
export type FileLinkValidator = (path: string) => Promise<FileLinkValidation>;

type CachedValidation = FileLinkValidation | Promise<FileLinkValidation>;
type FoundFiles = Map<string, { validation: true | "directory"; expiresAt: number }>;

const REMEMBERED_MS = 2 * 60_000;
const REMEMBERED_LIMIT = 2_000;

interface FileLinkMemory {
  readonly owner: () => string;
  ownerValue?: string;
  /** Replaced, never cleared, so a check started before a reset cannot refill it. */
  found: FoundFiles;
}

const memories = new WeakMap<FileLinkValidator, FileLinkMemory>();

/**
 * Let found files outlive one rendered view, so returning to a project shows its
 * links at once. Missing files are never remembered: the agent may create them.
 * A changed `owner` (workspace) drops everything remembered for the old one.
 */
export function rememberFileLinks(validator: FileLinkValidator, owner: () => string): void {
  memories.set(validator, { owner, found: new Map() });
}

export function forgetFileLinks(validator: FileLinkValidator): void {
  const memory = memories.get(validator);
  if (memory) memory.found = new Map();
}

function foundFiles(validator: FileLinkValidator): FoundFiles | undefined {
  const memory = memories.get(validator);
  if (!memory) return undefined;
  const owner = memory.owner();
  if (owner !== memory.ownerValue) {
    memory.ownerValue = owner;
    memory.found = new Map();
  }
  return memory.found;
}

/**
 * Keeps lazy file-link checks stable while Markdown replaces its rendered DOM.
 * Entries are deliberately scoped to the validator identity: a project or local
 * root change supplies a new validator and therefore cannot reuse old results.
 */
export class FileLinkValidationCache {
  private readonly validators = new WeakMap<FileLinkValidator, Map<string, CachedValidation>>();

  peek(scope: FileLinkScope, path: string, validator: FileLinkValidator): CachedValidation | undefined {
    const key = this.key(scope, path);
    const cached = this.validators.get(validator)?.get(key);
    if (cached !== undefined) return cached;
    const files = foundFiles(validator);
    const file = files?.get(key);
    if (!file) return undefined;
    if (file.expiresAt <= Date.now()) {
      files?.delete(key);
      return undefined;
    }
    // Own the result from here: expiry must not unlink an already shown file.
    this.entriesFor(validator).set(key, file.validation);
    return file.validation;
  }

  validate(scope: FileLinkScope, path: string, validator: FileLinkValidator): CachedValidation {
    const cached = this.peek(scope, path, validator);
    if (cached !== undefined) return cached;

    const key = this.key(scope, path);
    const entries = this.entriesFor(validator);
    const files = foundFiles(validator);
    const pending = Promise.resolve().then(() => validator(path));
    entries.set(key, pending);
    void pending.then(
      (validation) => {
        if (entries.get(key) === pending) entries.set(key, validation);
        if (!files || !validation) return;
        files.delete(key);
        files.set(key, { validation, expiresAt: Date.now() + REMEMBERED_MS });
        if (files.size > REMEMBERED_LIMIT) files.delete(files.keys().next().value!);
      },
      () => {
        // A transient filesystem failure must be retried on a later render.
        if (entries.get(key) === pending) entries.delete(key);
      },
    );
    return pending;
  }

  private entriesFor(validator: FileLinkValidator): Map<string, CachedValidation> {
    let entries = this.validators.get(validator);
    if (!entries) {
      entries = new Map();
      this.validators.set(validator, entries);
    }
    return entries;
  }

  private key(scope: FileLinkScope, path: string): string {
    return `${scope}:${path}`;
  }
}
