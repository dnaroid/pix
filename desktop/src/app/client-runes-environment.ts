// Use Vite's real client transform for the entire graph, without mounting a DOM.
export default {
  name: "client-runes",
  viteEnvironment: "client",
  setup: () => ({ teardown() {} }),
};
