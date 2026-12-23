(() => {
  // Runs a script file that UAM wrote into the page as the browser runs the file: a classic
  // script with its attributes, its address and its load event.
  window.uamScript = (id, src, attributes, code) => {
    const script = document.createElement("script");
    for (const name in attributes) {
      try {
        script.setAttribute(name, attributes[name]);
      } catch {} // A name that only the HTML parser accepts.
    }
    Object.defineProperty(script, "src", { value: new URL(src, document.baseURI).href, writable: true });
    script.text = code;
    document.querySelector(`script[data-uam-script="${id}"]`).replaceWith(script);
    script.dispatchEvent(new Event("load"));
  };

  // Only the app's own frames have these names. The sandbox keeps the app from looking into
  // the page, so the page tells it what it must know.
  if (window.name !== "uam-inline" && window.name !== "uam-page") return;
  const tell = (message) => parent.postMessage(message, "*");
  tell({ type: "uam:page-ready" });

  // scrollHeight would include the empty viewport.
  if (window.name === "uam-inline")
    document.addEventListener("DOMContentLoaded", () => {
      const root = document.documentElement;
      if (document.compatMode === "BackCompat") root.setAttribute("data-uam-quirks", "");
      new ResizeObserver(() => {
        tell({ type: "uam:page-height", height: Math.ceil(root.getBoundingClientRect().height) });
      }).observe(root);
    });

  // The app opens a link to another page of the same folder: a request of the page itself
  // carries no sign-in cookie of a proxy.
  const folder = /^\/api\/sessions\/[^/]+\/(?:files\/key|artifact-files\/[^/]+\/\d+)\/[^/]+\//.exec(location.pathname);
  addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = event.composedPath().find((node) => node.localName === "a");
    const href = link?.href?.baseVal ?? link?.href;
    const target = link?.getAttribute("target") || document.querySelector("base[target]")?.target;
    if (!folder || !href || (target && target !== "_self")) return;
    let url;
    try {
      url = new URL(href, document.baseURI);
    } catch {
      return;
    }
    if (url.origin !== location.origin || !url.pathname.startsWith(folder[0])) return;
    if (url.hash && url.pathname === location.pathname && url.search === location.search) return;
    event.preventDefault();
    tell({ type: "uam:page-link", path: url.pathname.slice(folder[0].length), search: url.search, hash: url.hash });
  });
})();
