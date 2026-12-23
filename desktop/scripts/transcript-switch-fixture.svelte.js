import { flushSync, mount, unmount } from "svelte";
import { createTranscriptScrollController } from "/src/app/transcript-scroll.svelte.ts";
import TranscriptPane from "/src/components/TranscriptPane.svelte";
import "/src/styles.css";

// Browser side of transcript-switch-bench.mjs. Two projects own a real scroll
// controller each, as in the app; only the pane is destroyed and remounted.
const turns = Number(new URLSearchParams(location.search).get("turns"));
const target = document.querySelector("#app");
const validations = { count: 0 };

function chat(name) {
  return Array.from({ length: turns }, (_, i) => {
    const id = name + i;
    const message = (role, text) => ({ type: "message", id: id + role, role, text, attachments: [] });
    return [
      message("user", `Question ${id} about \`src/${id}.ts\``),
      message("thought", `Thinking about **${id}**.\n\n- one\n- two`),
      { type: "tool", id: id + "tool", toolCallId: id, name: "read", title: "Read", kind: "read",
        status: "completed", content: "", attachments: [], diffs: [] },
      message("assistant", `## Answer ${id}\n\nSee \`src/${id}.ts\` and [docs](https://example.com).\n\n`
        + "| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\n" + `const value = compute('${id}', 42);\n`.repeat(12)
        + "```\n\n" + "Some **bold** and *plain* explanation text. ".repeat(8)),
    ];
  }).flat();
}

function createProject(name) {
  const panes = $state({ pane: null, content: null });
  const transcript = $state.raw({ items: chat(name) });
  let scroll;
  $effect.root(() => {
    scroll = createTranscriptScrollController({
      activeSessionId: () => name, pane: () => panes.pane, content: () => panes.content,
    });
  });
  const validate = async () => { validations.count += 1; return true; };
  const props = {
    transcript, activeSessionId: name, workspace: "/" + name, promptRunning: false,
    operationRunning: false, historyLoading: false,
    get pane() { return panes.pane; }, set pane(value) { panes.pane = value; },
    get content() { return panes.content; }, set content(value) { panes.content = value; },
    get showScrollToBottom() { return !scroll.followsLatest; },
    get scrollRestoring() { return scroll.restoring; },
    mountWindow: scroll.mountWindow, onMountMissing: scroll.mountMissing,
    onScroll: scroll.handleScroll, onScrollToBottom: scroll.jumpToLatest, onLoadOlderHistory: async () => false,
    onChooseWorkspace: () => {}, onOpenAttachment: () => {}, onPrepareAttachment: async () => {},
    onValidateProjectFile: validate, onValidateLocalFile: validate, onOpenProjectFile: () => {},
    onResolveProjectMedia: async () => undefined, onOpenLocalFile: () => {},
    onResolveLocalMedia: async () => undefined, onLoadToolResult: () => {}, onUserMessageAction: () => {},
  };
  return { name, panes, scroll, props };
}

const projects = [createProject("a"), createProject("b")];
const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
const entryNodes = () => [...target.querySelectorAll("[data-transcript-entry-id]")];
let view;
let current;

function show(project) {
  current?.scroll.setVisible(false);
  if (view) void unmount(view);
  current = project;
  project.scroll.setVisible(true);
  project.scroll.activateSession(project.name);
  view = mount(TranscriptPane, { target, props: project.props });
  flushSync();
}

function firstVisible() {
  const paneTop = current.panes.pane.getBoundingClientRect().top;
  const entry = entryNodes().find((node) => node.getBoundingClientRect().bottom >= paneTop);
  return { id: entry.dataset.transcriptEntryId, top: entry.getBoundingClientRect().top - paneTop };
}

async function settle(ms) {
  const start = performance.now();
  while (performance.now() - start < ms) await frame();
}

window.switchBench = async () => {
  const checksBefore = validations.count;
  const start = performance.now();
  show(projects.find((project) => project !== current));
  const syncMs = performance.now() - start;
  await frame();
  const paintedMs = performance.now() - start;
  const elementsAtPaint = target.querySelectorAll("*").length;
  const { pane } = current.panes;
  const fromBottom = () => pane.scrollHeight - pane.clientHeight - pane.scrollTop;
  let maxFromBottom = fromBottom();
  let longestFrameMs = 0;
  let completeMs = paintedMs;
  let count = entryNodes().length;
  let last = performance.now();
  while (performance.now() - start < 1500) {
    await frame();
    const now = performance.now();
    longestFrameMs = Math.max(longestFrameMs, now - last);
    maxFromBottom = Math.max(maxFromBottom, fromBottom());
    const nextCount = entryNodes().length;
    if (nextCount !== count) completeMs = now - start;
    count = nextCount;
    last = performance.now();
  }
  return { syncMs, paintedMs, completeMs, longestFrameMs, maxFromBottom, elementsAtPaint,
    elements: target.querySelectorAll("*").length, svgs: target.querySelectorAll("svg").length,
    validations: validations.count - checksBefore, entries: count, scrolls: Number(pane.scrollHeight > pane.clientHeight) };
};

/** Scroll up to a share of the chat, leave, return: how far did the text move? */
window.readerBench = async (share) => {
  const { pane } = current.panes;
  pane.scrollTop = pane.scrollHeight * share;
  await settle(400);
  const reader = current;
  const before = firstVisible();
  show(projects.find((project) => project !== current));
  await settle(600);
  const start = performance.now();
  show(reader);
  await frame();
  const paintedMs = performance.now() - start;
  const offset = () => {
    const node = target.querySelector(`[data-transcript-entry-id="${before.id}"]`);
    return node ? node.getBoundingClientRect().top - reader.panes.pane.getBoundingClientRect().top - before.top : null;
  };
  const driftAtPaintPx = offset();
  await settle(1200);
  return { share, paintedMs: Math.round(paintedMs), driftAtPaintPx, driftSettledPx: offset(),
    following: reader.scroll.followsLatest, entries: entryNodes().length };
};
