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

  // A page at rest: nothing in it moves, runs or sounds, so it costs no processor time and asks for nothing. It goes on
  // where it was. The page of a browser tab of its own has no one to tell it so.
  if (parent === window) return;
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
        if (typeof run === "function") run(...values);
        else later(run); // Text, which the browser runs itself.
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
  // What sounds without an element in the page.
  const loose = new Set();
  const start = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    loose.add(this);
    this.addEventListener("pause", () => loose.delete(this), { once: true });
    return start.call(this);
  };
  const sounds = new Set();
  if (window.AudioContext)
    window.AudioContext = class extends AudioContext {
      constructor(...options) {
        super(...options);
        sounds.add(this);
        this.addEventListener("statechange", () => this.state === "closed" && sounds.delete(this));
      }
    };
  const pause = document.createElement("style");
  pause.textContent = "*, *::before, *::after { animation-play-state: paused !important; transition: none !important }";
  let held = [];
  // The pages in the page rest with it.
  const pass = (rest) => {
    for (const frame of document.querySelectorAll("iframe"))
      frame.contentWindow?.postMessage({ type: "uam:page-rest", rest }, "*");
  };
  const stop = () => {
    if (still) return;
    still = true;
    for (const task of tasks.values()) task.end();
    const films = [...new Set([...document.querySelectorAll("video, audio"), ...loose])].filter((film) => !film.paused);
    held = [...document.getAnimations().filter((animation) => animation.playState === "running"), ...films];
    for (const moving of held) moving.pause();
    for (const sound of sounds) {
      if (sound.state !== "running") continue;
      sound.suspend();
      held.push({ play: () => sound.resume() });
    }
    if (window.speechSynthesis?.speaking) {
      speechSynthesis.pause();
      held.push({ play: () => speechSynthesis.resume() });
    }
    for (const drawing of document.querySelectorAll("svg")) drawing.pauseAnimations();
    document.documentElement.append(pause);
    pass(true);
  };
  const go = () => {
    if (!still) return;
    still = false;
    pause.remove();
    for (const drawing of document.querySelectorAll("svg")) drawing.unpauseAnimations();
    for (const moving of held) moving.play()?.catch(() => {});
    held = [];
    for (const task of [...tasks.values()]) task.start();
    pass(false);
  };
  const tell = (message) => parent.postMessage(message, "*");
  addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.type !== "uam:page-rest") return;
    if (event.data.rest) stop();
    else go();
    tell({ type: event.data.rest ? "uam:page-rests" : "uam:page-ready" });
  });

  // Only the app's own frames have these names. The sandbox keeps the app from looking into
  // the page, so the page tells it what it must know.
  const [kind, scheme, look] = window.name.split(" ");
  if (kind !== "uam-inline" && kind !== "uam-page") return;
  // The theme and the look on UAM's screen; the theme can be another one than the computer's (artifact_theme.css).
  const show = (scheme, look) => {
    document.documentElement.setAttribute("data-uam-scheme", scheme);
    document.documentElement.setAttribute("data-uam-look", look);
  };
  show(scheme, look);
  addEventListener("message", (event) => {
    if (event.source === parent && event.data?.type === "uam:scheme") show(event.data.scheme, event.data.look);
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
    // a chart draws first is there; then it rests. A page that gets another size plays again: a chart clears itself then.
    let timer = 0;
    const play = () => {
      forget(timer);
      timer = later(stop, 3000);
      go();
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
