import { createPreviewEditorController } from "../components/preview-editor-controller.svelte";
import { isWorkspaceProjectFilePath } from "../lib/project-files";
import type { createPreviewStore } from "./preview.svelte";
import type { createProjectDocumentsStore } from "./project-documents.svelte";

type Preview = ReturnType<typeof createPreviewStore>;
type Documents = ReturnType<typeof createProjectDocumentsStore>;

export function previewEditActions(preview: Preview, documents: Documents) {
  const entry = preview.active;
  const file = entry?.kind === "file" ? entry.file : undefined;
  const config = entry?.kind === "file" ? entry.userConfigKind : undefined;
  const editable = !!file && !file.virtualWikiDirectory && (config !== undefined || isWorkspaceProjectFilePath(file.path));
  const projectFile = editable && !config;
  return {
    editable,
    onSaveProjectFile: !editable ? undefined : config
      ? (path: string, content: string) => preview.saveUserConfig(config, path, content)
      : documents.save,
    onCheckKnowledge: projectFile ? documents.checkKnowledge : undefined,
    knowledgeJobs: projectFile ? documents.knowledgeJobs : [],
    onEnqueueKnowledgeCheck: projectFile ? documents.enqueueKnowledgeCheck : undefined,
    onCancelKnowledgeCheck: projectFile ? documents.cancelKnowledgeCheck : undefined,
  };
}

/** Editing and pending saves outlive the pane. No callbacks here may capture its DOM. */
export function createProjectPreviewEditor(
  workspace: () => string, preview: Preview, documents: Documents, onKnowledgeCheckError: (error: unknown) => void,
) {
  const actions = () => previewEditActions(preview, documents);
  return createPreviewEditorController({
    workspace,
    previewId: () => preview.active?.id ?? 0,
    file: () => preview.active?.kind === "file" ? preview.active.file : undefined,
    editable: () => actions().editable,
    onSaveProjectFile: () => actions().onSaveProjectFile,
    onCheckKnowledge: () => actions().onCheckKnowledge,
    knowledgeJobs: () => actions().knowledgeJobs,
    onEnqueueKnowledgeCheck: () => actions().onEnqueueKnowledgeCheck,
    onCancelKnowledgeCheck: () => actions().onCancelKnowledgeCheck,
    onDirtyChange: () => preview.setDirty,
    onKnowledgeCheckError,
  });
}
