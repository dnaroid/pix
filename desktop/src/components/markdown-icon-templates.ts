import { mount, type Component } from "svelte";
import type { LucideProps } from "@lucide/svelte";
import Copy from "@lucide/svelte/icons/copy";
import ExternalLink from "@lucide/svelte/icons/external-link";
import File from "@lucide/svelte/icons/file";
import FileArchive from "@lucide/svelte/icons/file-archive";
import FileAudio from "@lucide/svelte/icons/file-audio";
import FileCode from "@lucide/svelte/icons/file-code";
import FileImage from "@lucide/svelte/icons/file-image";
import FileText from "@lucide/svelte/icons/file-text";
import FileVideo from "@lucide/svelte/icons/file-video";
import Folder from "@lucide/svelte/icons/folder";
import Globe from "@lucide/svelte/icons/globe";
import type { FileLinkIconKind } from "../lib/file-link-kind";

type MarkdownIcon = FileLinkIconKind | "external-link" | "copy";

const icons: Record<MarkdownIcon, Component<LucideProps>> = {
  folder: Folder, file: File, text: FileText, code: FileCode, globe: Globe, image: FileImage,
  audio: FileAudio, video: FileVideo, archive: FileArchive, pdf: FileText,
  "external-link": ExternalLink, copy: Copy,
};
const templates = new Map<MarkdownIcon, HTMLSpanElement>();

/**
 * One detached template per icon for the whole window, mounted on first use.
 * Callers clone the SVG inside; the template itself never enters the document.
 */
export function markdownIconTemplate(name: MarkdownIcon): HTMLSpanElement {
  let template = templates.get(name);
  if (!template) {
    template = document.createElement("span");
    mount(icons[name], { target: template, props: { size: 14, strokeWidth: 2 } });
    templates.set(name, template);
  }
  return template;
}
