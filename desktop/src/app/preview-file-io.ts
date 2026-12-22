import { invoke } from "@tauri-apps/api/core";
import type { KnowledgeCitation, KnowledgeReportLanguage } from "../../../acp/src/knowledge/contract";
import { isNavigableKnowledgeCitation, knowledgeEvidenceText } from "../lib/knowledge-citation";
import { frontierBadges } from "../lib/frontier-model-badges";
import {
  attachmentFromFile,
  type Attachment,
  type AttachmentFile,
} from "../lib/attachments";
import type { ProjectFileLineRange, ProjectFilePreview } from "../lib/project-files";
import type { SettingsConfigDocument, SettingsConfigKind } from "../lib/settings";
import type { PreviewStoreOptions } from "./preview-options";
import type { PreviewNavigation, PreviewState } from "./preview-state.svelte";
import { previewMediaKindForPath } from "../lib/media";
import type { FileLinkValidation } from "../lib/file-link-kind";
import { forgetFileLinks, rememberFileLinks } from "../components/file-link-validation-cache";
import { resolvePreviewWikiDirectory } from "./preview-wiki-directory";

type PreviewRead = { kind: "text"; file: ProjectFilePreview } | { kind: "external" };

export function createPreviewFileIo(options: PreviewStoreOptions, state: PreviewState) {
  const fileValidationRequests = new Map<string, Promise<FileLinkValidation>>();

  async function openLargeFile(path: string, workspace: string | null, isCurrent: () => boolean): Promise<void> {
    const editor = await options.loadExternalEditor();
    if (!isCurrent()) return;
    if (!editor) {
      options.setErrorMessage("This file is too large for Preview. Choose an external file editor in Settings → Desktop → Editor.");
      return;
    }
    await invoke("open_preview_file_in_editor", { workspace, path, editor });
  }

  async function activateAttachment(attachment: Attachment): Promise<void> {
    const generation = state.beginFileLoad();
    const workspace = options.workspace();
    const isCurrent = () => state.fileLoadIsCurrent(generation) && options.workspace() === workspace;
    if ((attachment.deferredImageId && !attachment.dataUrl) || attachment.path) {
      try {
        await options.prepareAttachment(attachment);
      } catch (error) {
        if (isCurrent()) options.reportError(error);
        return;
      }
    }
    if (!isCurrent()) return;
    const preparedAttachment = options.preparedAttachment(attachment);
    if (preparedAttachment.kind === "image" || preparedAttachment.kind === "video"
      || previewMediaKindForPath(preparedAttachment.path ?? preparedAttachment.name)) {
      state.show({ kind: "attachment", attachment: preparedAttachment }, "replace");
      return;
    }
    if (!preparedAttachment.path) {
      options.setErrorMessage(`Cannot open ${preparedAttachment.name}: no local path is available.`);
      return;
    }
    try {
      await invoke("open_attachment", { path: preparedAttachment.path });
    } catch (error) {
      if (isCurrent()) options.reportError(error);
    }
  }

  function sharedFileValidation(key: string, request: () => Promise<FileLinkValidation>): Promise<FileLinkValidation> {
    const existing = fileValidationRequests.get(key);
    if (existing) return existing;
    const promise = request()
      .catch(() => false)
      .finally(() => {
        if (fileValidationRequests.get(key) === promise) fileValidationRequests.delete(key);
      });
    fileValidationRequests.set(key, promise);
    return promise;
  }

  async function validateProjectFile(path: string): Promise<FileLinkValidation> {
    const workspace = options.workspace();
    if (!workspace) return false;
    const exists = await sharedFileValidation(
      `project\0${workspace}\0${path}`,
      async () => await invoke<boolean>("project_file_exists", { workspace, path })
        || (await invoke<boolean>("project_directory_exists", { workspace, path }) ? "directory" : false),
    );
    return options.workspace() === workspace && exists;
  }

  async function validateLocalFile(path: string): Promise<FileLinkValidation> {
    const command = path.startsWith("~/") ? "home_file_exists" : "local_path_kind";
    return sharedFileValidation(`${command}\0${path}`, async () => {
      if (command === "home_file_exists") return invoke<boolean>(command, { path });
      const kind = await invoke<"file" | "directory" | null>(command, { path });
      return kind === "directory" ? "directory" : kind === "file";
    });
  }

  rememberFileLinks(validateProjectFile, () => options.workspace() ?? "");
  rememberFileLinks(validateLocalFile, () => "");

  /** Call after files were moved or removed, so remounted links are checked again. */
  function forgetValidatedFiles(): void {
    forgetFileLinks(validateProjectFile);
    forgetFileLinks(validateLocalFile);
  }

  async function openProjectFile(
    path: string,
    navigation: PreviewNavigation = "replace",
    lineRange?: ProjectFileLineRange,
    autoplay = false,
    markdownLinkBase?: "document",
    searchRange?: ProjectFileLineRange,
    evidence?: { readonly citation: KnowledgeCitation; readonly language?: KnowledgeReportLanguage },
  ): Promise<void> {
    const workspace = options.workspace();
    if (!workspace) {
      options.setErrorMessage("Open a workspace before previewing project files.");
      return;
    }

    const generation = state.beginFileLoad();
    const isCurrent = () => state.fileLoadIsCurrent(generation) && options.workspace() === workspace;
    try {
      if (!evidence && (options.revealProjectEntry || markdownLinkBase === "document")) {
        const directory = await invoke<boolean>("project_directory_exists", { workspace, path });
        if (!isCurrent()) return;
        if (directory) {
          const wiki = markdownLinkBase === "document"
            ? await resolvePreviewWikiDirectory(workspace, path, isCurrent) : undefined;
          if (!isCurrent()) return;
          if (wiki?.kind === "contents") {
            state.show({ kind: "file", file: wiki.file, markdownLinkBase: "document" }, navigation);
            return;
          }
          if (wiki?.kind === "index") path = wiki.path;
          else {
            await options.revealProjectEntry?.(path);
            return;
          }
        }
      }
      const mediaKind = previewMediaKindForPath(path);
      if (mediaKind) {
        const attachment = await resolveProjectMedia(path);
        if (!attachment || !isCurrent()) return;
        state.show({ kind: "attachment", attachment, autoplay: autoplay && (mediaKind === "audio" || mediaKind === "video") }, navigation);
        return;
      }
      const result = await invoke<PreviewRead>("read_preview_file", { workspace, path });
      if (!isCurrent()) return;
      if (result.kind === "external") {
        if (evidence) {
          options.setErrorMessage(evidence.language === "ru"
            ? "Файл слишком большой для предпросмотра доказательства. Откройте его во внешнем редакторе."
            : "This file is too large for evidence Preview. Open it in an external editor.");
          return;
        }
        await openLargeFile(path, workspace, isCurrent);
        return;
      }
      state.show({
        kind: "file", file: result.file,
        ...(lineRange ? { lineRange } : {}),
        ...(markdownLinkBase ? { markdownLinkBase } : {}),
        ...(searchRange ? { searchRange } : {}),
        ...(evidence ? { evidenceCitation: evidence.citation, evidenceLanguage: evidence.language } : {}),
      }, navigation);
    } catch (error) {
      if (isCurrent()) options.reportError(error);
    }
  }

  async function openKnowledgeCitation(
    citation: KnowledgeCitation,
    navigation: PreviewNavigation = "push",
    language?: KnowledgeReportLanguage,
  ): Promise<void> {
    if (!isNavigableKnowledgeCitation(citation)) {
      options.setErrorMessage(knowledgeEvidenceText("invalid", language));
      return;
    }
    // Snapshot report-owned data before any asynchronous read; normal Preview
    // ownership fences still protect navigation, workspace switches and drafts.
    await openProjectFile(citation.path, navigation, undefined, false, "document", undefined, {
      citation: { ...citation }, language,
    });
  }

  async function resolveProjectMedia(path: string): Promise<Attachment | undefined> {
    const workspace = options.workspace();
    if (!workspace || !previewMediaKindForPath(path)) return undefined;
    const file = await invoke<AttachmentFile>("resolve_project_media", { workspace, path });
    if (options.workspace() !== workspace) return undefined;
    return attachmentFromFile(file, `project-media:${workspace}:${path}`);
  }

  async function openLocalFile(path: string, navigation: PreviewNavigation = "replace"): Promise<void> {
    const generation = state.beginFileLoad();
    const workspace = options.workspace();
    const isCurrent = () => state.fileLoadIsCurrent(generation) && options.workspace() === workspace;
    const isHomePath = path.startsWith("~/");
    if (previewMediaKindForPath(path)) {
      try {
        const attachment = isHomePath ? await resolveHomeMedia(path) : await resolveLocalMedia(path);
        if (!attachment || !isCurrent()) return;
        state.show({ kind: "attachment", attachment }, navigation);
      } catch (error) {
        if (isCurrent()) options.reportError(error);
      }
      return;
    }

    let result: PreviewRead;
    try {
      result = await invoke<PreviewRead>("read_preview_file", { workspace: null, path });
    } catch (error) {
      if (!isCurrent()) return;
      if (isHomePath) {
        options.reportError(error);
        return;
      }
      // Absolute directories and binary/non-UTF-8 files retain the OS fallback.
      try {
        await invoke("open_local_file", { path });
      } catch (openError) {
        if (isCurrent()) options.reportError(openError);
      }
      return;
    }
    if (!isCurrent()) return;
    try {
      if (result.kind === "external") {
        await openLargeFile(path, null, isCurrent);
      } else {
        state.show({ kind: "file", file: result.file }, navigation);
      }
    } catch (error) {
      // Editor launch failures must not retry with the OS opener.
      if (isCurrent()) options.reportError(error);
    }
  }

  async function openUserConfig(
    kind: SettingsConfigKind,
    navigation: PreviewNavigation = "replace",
  ): Promise<void> {
    const generation = state.beginFileLoad();
    try {
      const document = await invoke<SettingsConfigDocument>("read_user_config", { kind });
      if (!state.fileLoadIsCurrent(generation)) return;
      state.show({
        kind: "file",
        file: { path: document.path, content: document.content },
        userConfigKind: kind,
      }, navigation);
    } catch (error) {
      if (state.fileLoadIsCurrent(generation)) options.reportError(error);
    }
  }

  async function saveUserConfig(kind: SettingsConfigKind, path: string, content: string): Promise<boolean> {
    const active = state.active;
    if (active?.kind !== "file" || active.userConfigKind !== kind || active.file.path !== path) return false;
    try {
      const result = await invoke<{ written: boolean; document: SettingsConfigDocument }>(
        "write_user_config_if_unchanged",
        { kind, expectedContent: active.file.content, content },
      );
      if (!result.written) {
        options.setErrorMessage("This config changed on disk. Reopen it before saving to avoid overwriting newer changes.");
        return false;
      }
      const current = state.active;
      if (kind === "pi-tools-suite") frontierBadges.publish(result.document.content);
      if (current?.kind !== "file" || current.userConfigKind !== kind || current.file.path !== path) return false;
      state.replaceCurrentFile({ path: result.document.path, content: result.document.content });
      return true;
    } catch (error) {
      options.reportError(error);
      return false;
    }
  }

  async function resolveHomeMedia(path: string): Promise<Attachment | undefined> {
    if (!previewMediaKindForPath(path)) return undefined;
    const file = await invoke<AttachmentFile>("resolve_home_media", { path });
    return attachmentFromFile(file, `home-media:${path}`);
  }

  async function resolveLocalMedia(path: string): Promise<Attachment | undefined> {
    if (!previewMediaKindForPath(path)) return undefined;
    const file = await invoke<AttachmentFile>("resolve_local_media", { path });
    return attachmentFromFile(file, `local-media:${path}`);
  }

  return {
    activateAttachment,
    validateProjectFile,
    validateLocalFile,
    forgetValidatedFiles,
    openProjectFile,
    openKnowledgeCitation,
    resolveProjectMedia,
    openLocalFile,
    openUserConfig,
    saveUserConfig,
    resolveHomeMedia,
    resolveLocalMedia,
  };
}
