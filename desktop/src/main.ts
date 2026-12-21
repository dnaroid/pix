import { mount } from "svelte";
import { RECENT_PROJECTS_STORAGE_KEY } from "./lib/recent-projects";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
import "./styles.css";

const target = document.getElementById("app");
if (!target) throw new Error("missing #app mount target");

if (new URLSearchParams(window.location.search).get("imageViewer") === "1") {
  const { default: ImageViewerWindow } = await import("./components/ImageViewerWindow.svelte");
  mount(ImageViewerWindow, { target });
} else {
  const { default: App } = await import("./App.svelte");
  // Isolated QA can seed initial Recent projects for the project rail.
  const qaProjects = Reflect.get(window, "__PIX_QA_MULTI_PROJECT__");
  if (Array.isArray(qaProjects) && qaProjects.length) {
    if (localStorage.getItem(RECENT_PROJECTS_STORAGE_KEY) === null) {
      localStorage.setItem(RECENT_PROJECTS_STORAGE_KEY, JSON.stringify(qaProjects));
    }
  }
  mount(App, { target });
}
