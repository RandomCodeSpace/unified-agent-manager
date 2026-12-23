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
  const [kind, scheme] = window.name.split(" ");
  if (kind !== "uam-inline" && kind !== "uam-page") return;
  const tell = (message) => parent.postMessage(message, "*");
  // The theme on UAM's screen, which can be another one than the computer's (artifact_theme.css).
  const show = (scheme) => document.documentElement.setAttribute("data-uam-scheme", scheme);
  show(scheme);
  addEventListener("message", (event) => {
    if (event.source === parent && event.data?.type === "uam:scheme") show(event.data.scheme);
  });
  tell({ type: "uam:page-ready" });

  if (kind === "uam-inline") {
    // scrollHeight would include the empty viewport.
    document.addEventListener("DOMContentLoaded", () => {
      const root = document.documentElement;
      if (document.compatMode === "BackCompat") root.setAttribute("data-uam-quirks", "");
      new ResizeObserver(() => {
        tell({ type: "uam:page-height", height: Math.ceil(root.getBoundingClientRect().height) });
      }).observe(root);
    });
    // The card shows the page as a picture. It plays for 3 s after its load and again when the reader sees it, so what
    // a chart draws first is there; then nothing in it moves or runs, so an endless animation costs no processor time.
    // A page that gets another size plays again: a chart clears itself then.
    const later = setTimeout.bind(window);
    const forget = clearTimeout.bind(window);
    // What the page has asked for, by the number it got. It stops at rest, and starts again when the page plays.
    const tasks = new Map();
    let still = false;
    let last = 0;
    for (const [name, cancel] of [
      ["requestAnimationFrame", "cancelAnimationFrame"],
      ["setTimeout", "clearTimeout"],
      ["setInterval", "clearInterval"],
    ]) {
      const start = window[name].bind(window);
      const end = window[cancel].bind(window);
      window[name] = (run, ...rest) => {
        const id = ++last;
        let now;
        const call = (...values) => {
          if (name !== "setInterval") tasks.delete(id);
          run(...values);
        };
        const task = { start: () => (now = start(call, ...rest)), end: () => end(now) };
        tasks.set(id, task);
        if (!still) task.start();
        return id;
      };
      window[cancel] = (id) => {
        tasks.get(id)?.end();
        tasks.delete(id);
      };
    }
    const pause = document.createElement("style");
    pause.textContent = "*, *::before, *::after { animation-play-state: paused !important; transition: none !important }";
    let held = [];
    let timer = 0;
    const stop = () => {
      still = true;
      for (const task of tasks.values()) task.end();
      const films = [...document.querySelectorAll("video, audio")].filter((film) => !film.paused);
      held = [...document.getAnimations().filter((animation) => animation.playState === "running"), ...films];
      for (const moving of held) moving.pause();
      for (const drawing of document.querySelectorAll("svg")) drawing.pauseAnimations();
      document.documentElement.append(pause);
    };
    const play = () => {
      forget(timer);
      timer = later(stop, 3000);
      if (!still) return;
      still = false;
      pause.remove();
      for (const drawing of document.querySelectorAll("svg")) drawing.unpauseAnimations();
      for (const moving of held) moving.play()?.catch(() => {});
      for (const task of [...tasks.values()]) task.start();
    };
    // A file that never comes keeps the load event back.
    const loaded = new Promise((done) => {
      addEventListener("load", done);
      later(done, 10000);
    });
    const seen = new Promise((done) => {
      new IntersectionObserver((entries, observer) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        done();
      }).observe(document.documentElement);
    });
    loaded.then(play);
    Promise.all([seen, loaded]).then(play);
    addEventListener("resize", () => still && play());
  }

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
