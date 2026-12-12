/* UAM Developer Documentation Portal — Client Runtime
 * Handles Paper/Dark theme switching, Mind Map, Force Graph, per-page Local Graph,
 * command-palette search, rail filtering, TOC scroll-spy, and code copy buttons.
 */
(function () {
  'use strict';

  interface DocEntry {
    id: string;
    title: string;
    kind: string;
    topics?: string[];
  }

  interface SearchEntry extends DocEntry {
    section?: string;
    anchor?: string;
    summary?: string;
    snippet?: string;
    text?: string;
  }

  interface GraphSection {
    level: number;
    heading: string;
    anchor: string;
  }

  interface GraphNode extends DocEntry {
    path: string;
    summary: string;
    lines: number;
    covers?: string[];
    sections?: GraphSection[];
  }

  type GraphEdge = { source: string; target: string };
  type GraphPayload = { nodes: GraphNode[]; edges: GraphEdge[] };
  type Point = { x: number; y: number };

  const site = window as Window & {
    __UAM_SEARCH__?: SearchEntry[];
    __UAM_GRAPH__?: GraphPayload;
  };

  const BASE = document.documentElement.dataset.base || '/';
  const PAGE = document.documentElement.dataset.page || 'doc';
  const CURRENT_DOC_ID = document.documentElement.dataset.docId || '';
  const THEME_KEY = 'uam.docs.theme';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const KIND_LABELS: Record<string, string> = {
    design: 'Design',
    architecture: 'Architecture',
    guide: 'Guides',
    reference: 'Reference',
    adr: 'ADRs',
    testing: 'Testing',
    contributing: 'Contributing',
    research: 'Research',
  };

  function kindColor(kind: string) {
    const val = getComputedStyle(document.documentElement)
      .getPropertyValue('--kind-' + kind)
      .trim();
    return val || '#3a4fd1';
  }

  function cssVar(name: string) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function docHref(id: string, anchor?: string) {
    let url = BASE + 'docs/' + id + '/';
    if (anchor) url += '#' + encodeURIComponent(anchor);
    return url;
  }

  function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: Record<string, string | number>, text?: string) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) el.setAttribute(k, String(v));
      }
    }
    if (text !== undefined) el.textContent = text;
    return el;
  }

  // ---------- 1. Theme manager (Light | Dark | System) ----------
  const mql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const themeListeners: (() => void)[] = [];

  function getStoredTheme() {
    try {
      const v = localStorage.getItem(THEME_KEY);
      if (v === 'light' || v === 'dark' || v === 'system') return v;
    } catch (_) {}
    return 'system';
  }

  function applyTheme(mode: string) {
    const isDark = mode === 'dark' || (mode === 'system' && mql && mql.matches);
    if (isDark) {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    document.querySelectorAll<HTMLElement>('[data-theme-set]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.themeSet === mode);
      btn.setAttribute('aria-pressed', btn.dataset.themeSet === mode ? 'true' : 'false');
    });
    themeListeners.forEach((fn) => fn());
  }

  function initTheme() {
    const mode = getStoredTheme();
    applyTheme(mode);
    document.querySelectorAll<HTMLElement>('[data-theme-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.themeSet || 'system';
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch (_) {}
        applyTheme(next);
      });
    });
    if (mql && mql.addEventListener) {
      mql.addEventListener('change', () => {
        if (getStoredTheme() === 'system') applyTheme('system');
      });
    }
  }

  // ---------- 2. Left rail filter & mobile drawer ----------
  function initRail() {
    const filter = document.querySelector<HTMLInputElement>('#rail-filter');
    const rail = document.getElementById('nav-rail');
    const toggle = document.getElementById('menu-toggle');

    if (toggle && rail) {
      toggle.addEventListener('click', () => {
        rail.classList.toggle('is-open');
      });
      document.addEventListener('click', (e) => {
        if (
          rail.classList.contains('is-open') &&
          e.target instanceof Node &&
          !rail.contains(e.target) &&
          !toggle.contains(e.target)
        ) {
          rail.classList.remove('is-open');
        }
      });
    }

    if (filter && rail) {
      filter.addEventListener('input', () => {
        const q = filter.value.trim().toLowerCase();
        rail.querySelectorAll<HTMLElement>('.rail-group').forEach((group) => {
          let visible = 0;
          group.querySelectorAll<HTMLElement>('.rail-item').forEach((item) => {
            const hay = (item.dataset.search || item.textContent || '').toLowerCase();
            const show = !q || hay.includes(q);
            item.style.display = show ? '' : 'none';
            if (show) visible++;
          });
          group.style.display = visible > 0 ? '' : 'none';
        });
      });
    }

    const active = rail && rail.querySelector('.rail-item.is-active');
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest' });
    }
  }

  // ---------- 3. Command-palette Search (Cmd/Ctrl+K or /) ----------
  let searchCache: SearchEntry[] | null = null;

  async function loadSearchData() {
    if (searchCache) return searchCache;
    if (site.__UAM_SEARCH__) {
      searchCache = site.__UAM_SEARCH__;
      return searchCache;
    }
    const res = await fetch(BASE + 'data/search.json');
    searchCache = (await res.json()) as SearchEntry[];
    return searchCache;
  }

  function initSearch() {
    const modal = document.getElementById('search-modal');
    const input = document.querySelector<HTMLInputElement>('#search-input');
    const results = document.getElementById('search-results');
    const trigger = document.getElementById('search-trigger');
    if (!modal || !input || !results) return;

    let activeIdx = 0;
    let currentHits: SearchEntry[] = [];

    const close = () => {
      modal.classList.add('is-hidden');
    };

    const open = async () => {
      modal.classList.remove('is-hidden');
      input.value = '';
      input.focus();
      try {
        await loadSearchData();
      } catch (_) {}
      renderHits('');
    };

    function scoreItem(item: SearchEntry, tokens: string[]) {
      const title = (item.title || '').toLowerCase();
      const id = (item.id || '').toLowerCase();
      const sec = (item.section || '').toLowerCase();
      const topics = (item.topics || []).join(' ').toLowerCase();
      const text = (item.text || '').toLowerCase();
      let score = 0;
      for (const t of tokens) {
        let hit = false;
        if (title.includes(t)) {
          score += 12;
          hit = true;
        }
        if (id.includes(t)) {
          score += 10;
          hit = true;
        }
        if (sec.includes(t)) {
          score += 8;
          hit = true;
        }
        if (topics.includes(t)) {
          score += 7;
          hit = true;
        }
        if (text.includes(t)) {
          score += 3;
          hit = true;
        }
        if (!hit) return 0;
      }
      return score;
    }

    const renderHits = (query: string) => {
      results.innerHTML = '';
      const data = searchCache || [];
      const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let hits: SearchEntry[];
      if (tokens.length === 0) {
        hits = data.filter((d) => !d.section).slice(0, 14);
      } else {
        const scored = [];
        for (const item of data) {
          const s = scoreItem(item, tokens);
          if (s > 0) scored.push({ item, s });
        }
        scored.sort((a, b) => b.s - a.s);
        hits = scored.slice(0, 20).map((h) => h.item);
      }
      currentHits = hits;
      activeIdx = 0;

      if (hits.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'search-empty';
        empty.textContent = 'No matching docs or sections.';
        results.appendChild(empty);
        return;
      }

      hits.forEach((h, i) => {
        const a = document.createElement('a');
        a.className = 'search-hit' + (i === 0 ? ' is-selected' : '');
        a.href = docHref(h.id, h.anchor || '');
        const top = document.createElement('div');
        top.className = 'search-hit-top';
        const dot = document.createElement('span');
        dot.className = 'kind-dot';
        dot.dataset.kind = h.kind;
        const title = document.createElement('span');
        title.className = 'search-hit-title';
        title.textContent = h.title;
        top.appendChild(dot);
        top.appendChild(title);
        if (h.section) {
          const sec = document.createElement('span');
          sec.className = 'search-hit-sec';
          sec.textContent = '§ ' + h.section;
          top.appendChild(sec);
        }
        const snip = document.createElement('div');
        snip.className = 'search-hit-snippet';
        snip.textContent = h.snippet || h.summary || h.id;
        a.appendChild(top);
        a.appendChild(snip);
        a.addEventListener('mouseenter', () => {
          activeIdx = i;
          updateSelection();
        });
        results.appendChild(a);
      });
    };

    const updateSelection = () => {
      results.querySelectorAll('.search-hit').forEach((el, i) => {
        el.classList.toggle('is-selected', i === activeIdx);
        if (i === activeIdx) el.scrollIntoView({ block: 'nearest' });
      });
    };

    if (trigger) trigger.addEventListener('click', open);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) close();
    });
    input.addEventListener('input', () => renderHits(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        close();
      } else if (e.key === 'ArrowDown' && currentHits.length) {
        e.preventDefault();
        activeIdx = (activeIdx + 1) % currentHits.length;
        updateSelection();
      } else if (e.key === 'ArrowUp' && currentHits.length) {
        e.preventDefault();
        activeIdx = (activeIdx - 1 + currentHits.length) % currentHits.length;
        updateSelection();
      } else if (e.key === 'Enter' && currentHits[activeIdx]) {
        e.preventDefault();
        const hit = currentHits[activeIdx];
        window.location.href = docHref(hit.id, hit.anchor || '');
      }
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target instanceof Element && e.target.tagName) || '';
      const inInput =
        tag === 'INPUT' || tag === 'TEXTAREA' || (e.target instanceof HTMLElement && e.target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (modal.classList.contains('is-hidden')) open();
        else close();
      } else if (!inInput && e.key === '/') {
        e.preventDefault();
        open();
      } else if (e.key === 'Escape' && !modal.classList.contains('is-hidden')) {
        close();
      }
    });
  }

  // ---------- 4. Graph data loader ----------
  let graphCache: GraphPayload | null = null;

  async function loadGraphData() {
    if (graphCache) return graphCache;
    if (site.__UAM_GRAPH__) {
      graphCache = site.__UAM_GRAPH__;
      return graphCache;
    }
    const res = await fetch(BASE + 'data/graph.json');
    graphCache = (await res.json()) as GraphPayload;
    return graphCache;
  }

  // ---------- 5. Portal: Mind Map & Force Graph ----------
  async function initPortal() {
    const svg = document.querySelector<SVGSVGElement>('#stage-svg');
    if (!svg) return;

    let data: GraphPayload;
    try {
      data = await loadGraphData();
    } catch (err) {
      console.error('Failed to load docs graph:', err);
      return;
    }

    const byId = new Map<string, GraphNode>();
    data.nodes.forEach((n) => byId.set(n.id, n));

    const outMap = new Map<string, Set<string>>();
    const inMap = new Map<string, Set<string>>();
    data.nodes.forEach((n) => {
      outMap.set(n.id, new Set());
      inMap.set(n.id, new Set());
    });
    data.edges.forEach((e) => {
      if (outMap.has(e.source) && inMap.has(e.target) && e.source !== e.target) {
        outMap.get(e.source)!.add(e.target);
        inMap.get(e.target)!.add(e.source);
      }
    });

    let mode = window.location.hash === '#graph' ? 'graph' : 'mindmap';
    let activeKind = 'all';
    let selectedId = byId.has('design/tokens') ? 'design/tokens' : (data.nodes[0] && data.nodes[0].id) || '';

    const expandedKinds = new Set(['design']);
    const expandedDocs = new Set(selectedId ? [selectedId] : []);

    // Viewport pan & zoom state
    let tx = 0;
    let ty = 0;
    let scale = 1;
    let forcePositions: Map<string, Point> | null = null;

    const inspector = document.getElementById('inspector');
    const stageHint = document.getElementById('stage-hint');

    function setMode(next: string) {
      mode = next;
      document.querySelectorAll<HTMLElement>('[data-view-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.viewMode === mode);
      });
      document.querySelectorAll<HTMLElement>('[data-mindmap-only]').forEach((el) => {
        el.style.display = mode === 'mindmap' ? '' : 'none';
      });
      if (stageHint) {
        stageHint.textContent =
          mode === 'mindmap'
            ? 'Click a category or doc to expand · Double-click to open · Scroll to zoom · Drag to pan'
            : 'Hover to isolate 1-hop links · Drag nodes · Double-click to open · Scroll to zoom';
      }
      if (history.replaceState) {
        history.replaceState(null, '', '#' + mode);
      }
      render(true);
    }

    function updateInspector(docId: string) {
      if (!inspector) return;
      const node = byId.get(docId);
      if (!node) {
        inspector.classList.add('is-hidden');
        return;
      }
      inspector.classList.remove('is-hidden');
      const badge = inspector.querySelector('#insp-kind');
      const title = inspector.querySelector('#insp-title');
      const pathEl = inspector.querySelector('#insp-path');
      const summary = inspector.querySelector('#insp-summary');
      const stats = inspector.querySelector('#insp-stats');
      const chips = inspector.querySelector('#insp-chips');
      const openBtn = inspector.querySelector<HTMLAnchorElement>('#insp-open');

      if (badge) {
        badge.innerHTML =
          '<span class="kind-dot" data-kind="' + node.kind + '"></span> ' + (KIND_LABELS[node.kind] || node.kind);
      }
      if (title) title.textContent = node.title;
      if (pathEl) pathEl.textContent = node.path;
      if (summary) summary.textContent = node.summary || '';
      if (stats) {
        const outC = (outMap.get(node.id) || new Set()).size;
        const inC = (inMap.get(node.id) || new Set()).size;
        const secC = (node.sections || []).length;
        stats.textContent = node.lines + ' lines · ' + secC + ' sections · ' + outC + ' links · ' + inC + ' backlinks';
      }
      if (chips) {
        chips.innerHTML = '';
        (node.covers || []).slice(0, 4).forEach((c) => {
          const sp = document.createElement('span');
          sp.className = 'chip chip-code';
          sp.textContent = c;
          chips.appendChild(sp);
        });
        (node.topics || []).slice(0, 4).forEach((t) => {
          const sp = document.createElement('span');
          sp.className = 'chip';
          sp.textContent = '#' + t;
          chips.appendChild(sp);
        });
      }
      if (openBtn) {
        openBtn.href = docHref(node.id);
      }
    }

    function getVisibleNodes() {
      return activeKind === 'all' ? data.nodes : data.nodes.filter((n) => n.kind === activeKind);
    }

    function applyTransform(rootGroup: Element) {
      rootGroup.setAttribute('transform', 'translate(' + tx + ',' + ty + ') scale(' + scale + ')');
    }

    const fitBounds = (bbox: { minX: number; maxX: number; minY: number; maxY: number }, pad: number) => {
      const rect = svg.getBoundingClientRect();
      const vw = Math.max(rect.width, 400);
      const vh = Math.max(rect.height, 320);
      const p = pad || 48;
      const bw = Math.max(bbox.maxX - bbox.minX, 1);
      const bh = Math.max(bbox.maxY - bbox.minY, 1);
      const fit = Math.min((vw - p * 2) / bw, (vh - p * 2) / bh, 1.15);
      scale = Math.max(0.45, Math.min(1.15, fit));
      const cx = (bbox.minX + bbox.maxX) / 2;
      const cy = (bbox.minY + bbox.maxY) / 2;
      tx = vw / 2 - cx * scale;
      ty = vh / 2 - cy * scale;
    };

    const renderMindMap = (autoFit: boolean) => {
      svg.innerHTML = '';
      const g = svgEl('g', { id: 'viewport-g' });
      svg.appendChild(g);

      const visible = getVisibleNodes();
      const byKind = new Map<string, GraphNode[]>();
      visible.forEach((n) => {
        if (!byKind.has(n.kind)) byKind.set(n.kind, []);
        byKind.get(n.kind)!.push(n);
      });

      const kinds = Array.from(byKind.keys());
      const xRoot = 0;
      const xKind = 235;
      const xDoc = 465;
      const xSec = 770;
      const secGap = 28;
      const docGap = 38;
      const kindGap = 48;

      type DocLayout = {
        doc: GraphNode;
        y: number;
        sections: { sec: GraphSection; y: number }[];
        open: boolean;
      };
      const kindLayouts: { kind: string; y: number; docs: DocLayout[]; count: number; expanded: boolean }[] = [];
      let cursorY = 0;

      kinds.forEach((k) => {
        const docs = byKind.get(k)!;
        const isExpanded = expandedKinds.has(k) || activeKind !== 'all';
        if (!isExpanded) {
          kindLayouts.push({ kind: k, y: cursorY, docs: [], count: docs.length, expanded: false });
          cursorY += kindGap;
          return;
        }
        const docLayouts: DocLayout[] = [];
        const startY = cursorY;
        docs.forEach((d) => {
          const secs = (d.sections || []).filter((s) => s.level === 2);
          const docOpen = expandedDocs.has(d.id) && secs.length > 0;
          if (!docOpen) {
            docLayouts.push({ doc: d, y: cursorY, sections: [], open: false });
            cursorY += docGap;
          } else {
            const dStart = cursorY;
            const secLayouts = secs.map((s) => {
              const sy = cursorY;
              cursorY += secGap;
              return { sec: s, y: sy };
            });
            const dMid = (dStart + cursorY - secGap) / 2;
            docLayouts.push({ doc: d, y: dMid, sections: secLayouts, open: true });
            cursorY += 12;
          }
        });
        const kMid = (startY + cursorY - docGap) / 2;
        kindLayouts.push({ kind: k, y: kMid, docs: docLayouts, count: docs.length, expanded: true });
        cursorY += 20;
      });

      const rootY = kindLayouts.length ? (kindLayouts[0].y + kindLayouts[kindLayouts.length - 1].y) / 2 : 0;

      const edgeGroup = svgEl('g');
      const nodeGroup = svgEl('g');
      g.appendChild(edgeGroup);
      g.appendChild(nodeGroup);

      function curve(x1: number, y1: number, x2: number, y2: number, stroke: string, width: number, opacity: number) {
        const mx = (x1 + x2) / 2;
        edgeGroup.appendChild(
          svgEl('path', {
            d: 'M ' + x1 + ' ' + y1 + ' C ' + mx + ' ' + y1 + ', ' + mx + ' ' + y2 + ', ' + x2 + ' ' + y2,
            fill: 'none',
            stroke: stroke,
            'stroke-width': width || 1.5,
            'stroke-opacity': opacity || 0.7,
          }),
        );
      }

      let minX = xRoot - 85;
      let maxX = xKind + 150;
      let minY = rootY - 40;
      let maxY = rootY + 40;

      function track(x: number, y: number, w: number) {
        if (x < minX) minX = x;
        if (x + (w || 0) > maxX) maxX = x + (w || 0);
        if (y - 24 < minY) minY = y - 24;
        if (y + 24 > maxY) maxY = y + 24;
      }

      const raised = cssVar('--raised');
      const hairline = cssVar('--hairline-strong');
      const accent = cssVar('--accent');
      const accentWash = cssVar('--accent-wash');
      const accentFill = cssVar('--accent-fill');
      const ink = cssVar('--ink');
      const muted = cssVar('--muted');

      // Root node
      const rootW = 166;
      const rootH = 44;
      const rg = svgEl('g', { transform: 'translate(' + (xRoot - rootW / 2) + ',' + (rootY - rootH / 2) + ')' });
      rg.appendChild(svgEl('rect', { width: rootW, height: rootH, rx: 10, fill: accentFill }));
      rg.appendChild(svgEl('text', { x: 14, y: 19, fill: '#ffffff', 'font-size': 13, 'font-weight': 700 }, 'UAM Docs'));
      rg.appendChild(
        svgEl(
          'text',
          { x: 14, y: 34, fill: 'rgba(255,255,255,0.82)', 'font-size': 11, 'font-family': 'var(--font-mono)' },
          visible.length + ' docs · ' + data.edges.length + ' links',
        ),
      );
      nodeGroup.appendChild(rg);

      kindLayouts.forEach((kl) => {
        const col = kindColor(kl.kind);
        curve(xRoot + rootW / 2, rootY, xKind, kl.y, col, 2, 0.72);
        track(xKind, kl.y, 165);

        const kw = 158;
        const kh = 34;
        const kg = svgEl('g', {
          transform: 'translate(' + xKind + ',' + (kl.y - kh / 2) + ')',
          style: 'cursor:pointer',
        });
        kg.appendChild(
          svgEl('rect', {
            width: kw,
            height: kh,
            rx: 8,
            fill: raised,
            stroke: kl.expanded ? col : hairline,
            'stroke-width': kl.expanded ? 1.8 : 1,
          }),
        );
        kg.appendChild(svgEl('circle', { cx: 14, cy: kh / 2, r: 4.5, fill: col }));
        kg.appendChild(
          svgEl(
            'text',
            { x: 26, y: 21, class: 'graph-label', 'font-size': 12.5, 'font-weight': 600 },
            KIND_LABELS[kl.kind] || kl.kind,
          ),
        );
        kg.appendChild(
          svgEl(
            'text',
            { x: kw - 12, y: 21, 'text-anchor': 'end', class: 'graph-sublabel', 'font-size': 11 },
            (kl.expanded ? '− ' : '+ ') + kl.count,
          ),
        );
        kg.addEventListener('click', () => {
          if (expandedKinds.has(kl.kind)) expandedKinds.delete(kl.kind);
          else expandedKinds.add(kl.kind);
          renderMindMap(true);
        });
        nodeGroup.appendChild(kg);

        kl.docs.forEach((dl) => {
          const d = dl.doc;
          const isSel = d.id === selectedId;
          curve(xKind + kw, kl.y, xDoc, dl.y, col, isSel ? 2.2 : 1.4, isSel ? 0.95 : 0.55);
          const dw = 248;
          const dh = 30;
          track(xDoc, dl.y, dw);

          const dg = svgEl('g', {
            transform: 'translate(' + xDoc + ',' + (dl.y - dh / 2) + ')',
            style: 'cursor:pointer',
          });
          dg.appendChild(
            svgEl('rect', {
              width: dw,
              height: dh,
              rx: 7,
              fill: isSel ? accentWash : raised,
              stroke: isSel ? accent : hairline,
              'stroke-width': isSel ? 1.8 : 1,
            }),
          );
          const shortTitle = d.title.length > 29 ? d.title.slice(0, 28) + '…' : d.title;
          dg.appendChild(
            svgEl(
              'text',
              { x: 11, y: 19, fill: isSel ? accent : ink, 'font-size': 12, 'font-weight': isSel ? 650 : 500 },
              shortTitle,
            ),
          );
          const secCount = (d.sections || []).filter((s) => s.level === 2).length;
          if (secCount > 0) {
            dg.appendChild(
              svgEl(
                'text',
                {
                  x: dw - 10,
                  y: 19,
                  'text-anchor': 'end',
                  fill: muted,
                  'font-size': 10.5,
                  'font-family': 'var(--font-mono)',
                },
                dl.open ? '−' : '+' + secCount,
              ),
            );
          }
          dg.addEventListener('click', () => {
            selectedId = d.id;
            if (expandedDocs.has(d.id)) expandedDocs.delete(d.id);
            else expandedDocs.add(d.id);
            updateInspector(d.id);
            renderMindMap(false);
          });
          dg.addEventListener('dblclick', () => {
            window.location.href = docHref(d.id);
          });
          nodeGroup.appendChild(dg);

          dl.sections.forEach((sl) => {
            curve(xDoc + dw, dl.y, xSec, sl.y, col, 1.1, 0.4);
            const sw = 220;
            const sh = 23;
            track(xSec, sl.y, sw);
            const sg = svgEl('g', {
              transform: 'translate(' + xSec + ',' + (sl.y - sh / 2) + ')',
              style: 'cursor:pointer',
            });
            sg.appendChild(
              svgEl('rect', {
                width: sw,
                height: sh,
                rx: 5,
                fill: raised,
                stroke: hairline,
                'stroke-width': 1,
              }),
            );
            const secLabel = sl.sec.heading.length > 28 ? sl.sec.heading.slice(0, 27) + '…' : sl.sec.heading;
            sg.appendChild(svgEl('text', { x: 9, y: 15, class: 'graph-label', 'font-size': 11 }, '§ ' + secLabel));
            sg.addEventListener('click', () => {
              window.location.href = docHref(d.id, sl.sec.anchor);
            });
            nodeGroup.appendChild(sg);
          });
        });
      });

      if (autoFit) {
        fitBounds({ minX, maxX, minY, maxY }, 56);
      }
      applyTransform(g);
    };

    function computeForceLayout(nodes: GraphNode[], edges: GraphEdge[]) {
      const kinds = Array.from(new Set(nodes.map((n) => n.kind)));
      const kindAngle = new Map<string, number>();
      kinds.forEach((k, i) => kindAngle.set(k, (i / Math.max(kinds.length, 1)) * Math.PI * 2));

      const pos = new Map<string, Point>();
      const vel = new Map<string, Point>();
      nodes.forEach((n, i) => {
        const a = (kindAngle.get(n.kind) || 0) + ((i % 7) - 3) * 0.14;
        const r = 170 + (i % 5) * 42;
        pos.set(n.id, { x: Math.cos(a) * r, y: Math.sin(a) * r });
        vel.set(n.id, { x: 0, y: 0 });
      });

      const validEdges = edges.filter((e) => pos.has(e.source) && pos.has(e.target) && e.source !== e.target);

      for (let iter = 0; iter < 150; iter++) {
        const cooling = 1 - iter / 160;
        // Repulsion
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          const pa = pos.get(a.id)!;
          const va = vel.get(a.id)!;
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j];
            const pb = pos.get(b.id)!;
            const vb = vel.get(b.id)!;
            let dx = pa.x - pb.x;
            let dy = pa.y - pb.y;
            let d2 = dx * dx + dy * dy + 0.01;
            const d = Math.sqrt(d2);
            const rep = 4800 / d2;
            const fx = (dx / d) * rep;
            const fy = (dy / d) * rep;
            va.x += fx;
            va.y += fy;
            vb.x -= fx;
            vb.y -= fy;
          }
          // Gentle kind-cluster & center gravity
          const ka = kindAngle.get(a.kind) || 0;
          const gx = Math.cos(ka) * 165;
          const gy = Math.sin(ka) * 165;
          va.x += (gx - pa.x) * 0.012;
          va.y += (gy - pa.y) * 0.012;
        }
        // Attraction along wikilinks
        for (const e of validEdges) {
          const pa = pos.get(e.source)!;
          const pb = pos.get(e.target)!;
          const dx = pb.x - pa.x;
          const dy = pb.y - pa.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const desired = 125;
          const force = (d - desired) * 0.018;
          const fx = (dx / d) * force;
          const fy = (dy / d) * force;
          vel.get(e.source)!.x += fx;
          vel.get(e.source)!.y += fy;
          vel.get(e.target)!.x -= fx;
          vel.get(e.target)!.y -= fy;
        }
        // Integrate
        for (const n of nodes) {
          const p = pos.get(n.id)!;
          const v = vel.get(n.id)!;
          v.x *= 0.82;
          v.y *= 0.82;
          const step = Math.min(24, Math.hypot(v.x, v.y));
          if (step > 0) {
            p.x += (v.x / Math.hypot(v.x, v.y)) * step * cooling;
            p.y += (v.y / Math.hypot(v.x, v.y)) * step * cooling;
          }
        }
      }
      return pos;
    }

    const renderForceGraph = (autoFit: boolean) => {
      svg.innerHTML = '';
      const g = svgEl('g', { id: 'viewport-g' });
      svg.appendChild(g);

      const visible = getVisibleNodes();
      const visSet = new Set(visible.map((n) => n.id));
      const visEdges = data.edges.filter((e) => visSet.has(e.source) && visSet.has(e.target) && e.source !== e.target);

      if (!forcePositions || forcePositions.size !== visible.length) {
        forcePositions = computeForceLayout(visible, visEdges);
      }

      const edgeGroup = svgEl('g');
      const nodeGroup = svgEl('g');
      g.appendChild(edgeGroup);
      g.appendChild(nodeGroup);

      const edgeDefault = cssVar('--edge-default');
      const edgeHighlight = cssVar('--edge-highlight');
      const edgeBacklink = cssVar('--edge-backlink');
      const nodeStroke = cssVar('--node-stroke');

      const positions = forcePositions;
      const edgeEls = visEdges.map((e) => {
        const pa = positions.get(e.source)!;
        const pb = positions.get(e.target)!;
        const line = svgEl('line', {
          x1: pa.x,
          y1: pa.y,
          x2: pb.x,
          y2: pb.y,
          stroke: edgeDefault,
          'stroke-width': 1.2,
          'stroke-opacity': 0.72,
        });
        edgeGroup.appendChild(line);
        return { e, line };
      });

      const nodeEls = new Map<string, { ng: SVGGElement; p: Point }>();

      function highlightHover(hoverId: string | null) {
        if (!hoverId) {
          edgeEls.forEach(({ line }) => {
            line.setAttribute('stroke', edgeDefault);
            line.setAttribute('stroke-opacity', '0.72');
            line.setAttribute('stroke-width', '1.2');
          });
          nodeEls.forEach(({ ng }) => ng.setAttribute('opacity', '1'));
          return;
        }
        const out = outMap.get(hoverId) || new Set();
        const inc = inMap.get(hoverId) || new Set();
        edgeEls.forEach(({ e, line }) => {
          if (e.source === hoverId) {
            line.setAttribute('stroke', edgeHighlight);
            line.setAttribute('stroke-opacity', '0.95');
            line.setAttribute('stroke-width', '2');
          } else if (e.target === hoverId) {
            line.setAttribute('stroke', edgeBacklink);
            line.setAttribute('stroke-opacity', '0.95');
            line.setAttribute('stroke-width', '2');
          } else {
            line.setAttribute('stroke', edgeDefault);
            line.setAttribute('stroke-opacity', '0.14');
            line.setAttribute('stroke-width', '1');
          }
        });
        nodeEls.forEach(({ ng }, id) => {
          const keep = id === hoverId || out.has(id) || inc.has(id);
          ng.setAttribute('opacity', keep ? '1' : '0.22');
        });
      }

      let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity;

      visible.forEach((n) => {
        const p = positions.get(n.id)!;
        const deg = (outMap.get(n.id)?.size || 0) + (inMap.get(n.id)?.size || 0);
        const r = Math.min(16, 6 + Math.sqrt(deg) * 2.1);
        if (p.x - 90 < minX) minX = p.x - 90;
        if (p.x + 90 > maxX) maxX = p.x + 90;
        if (p.y - 40 < minY) minY = p.y - 40;
        if (p.y + 40 > maxY) maxY = p.y + 40;

        const ng = svgEl('g', {
          transform: 'translate(' + p.x + ',' + p.y + ')',
          style: 'cursor:pointer',
        });
        const circle = svgEl('circle', {
          r: r,
          fill: kindColor(n.kind),
          stroke: n.id === selectedId ? cssVar('--ink') : nodeStroke,
          'stroke-width': n.id === selectedId ? 2.5 : 1.5,
        });
        const label = svgEl(
          'text',
          {
            y: r + 13,
            'text-anchor': 'middle',
            class: 'graph-label',
            'font-size': 11,
            'font-weight': n.id === selectedId ? 700 : 500,
          },
          n.title.length > 24 ? n.title.slice(0, 23) + '…' : n.title,
        );
        ng.appendChild(circle);
        ng.appendChild(label);

        ng.addEventListener('mouseenter', () => highlightHover(n.id));
        ng.addEventListener('mouseleave', () => highlightHover(null));
        ng.addEventListener('click', (ev) => {
          ev.stopPropagation();
          selectedId = n.id;
          updateInspector(n.id);
          renderForceGraph(false);
        });
        ng.addEventListener('dblclick', (ev) => {
          ev.stopPropagation();
          window.location.href = docHref(n.id);
        });

        // Node drag
        ng.addEventListener('mousedown', (ev) => {
          if (ev.button !== 0) return;
          ev.stopPropagation();
          const startX = ev.clientX;
          const startY = ev.clientY;
          const origX = p.x;
          const origY = p.y;
          function onMove(me: MouseEvent) {
            p.x = origX + (me.clientX - startX) / scale;
            p.y = origY + (me.clientY - startY) / scale;
            ng.setAttribute('transform', 'translate(' + p.x + ',' + p.y + ')');
            edgeEls.forEach(({ e, line }) => {
              if (e.source === n.id) {
                line.setAttribute('x1', String(p.x));
                line.setAttribute('y1', String(p.y));
              }
              if (e.target === n.id) {
                line.setAttribute('x2', String(p.x));
                line.setAttribute('y2', String(p.y));
              }
            });
          }
          function onUp() {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
          }
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
        });

        nodeGroup.appendChild(ng);
        nodeEls.set(n.id, { ng, p });
      });

      if (autoFit && isFinite(minX)) {
        fitBounds({ minX, maxX, minY, maxY }, 52);
      }
      applyTransform(g);
    };

    function render(autoFit: boolean) {
      if (mode === 'mindmap') renderMindMap(autoFit);
      else renderForceGraph(autoFit);
    }

    // Pan & wheel zoom on SVG stage
    let panning = false;
    let panStartX = 0;
    let panStartY = 0;
    let panOrigTx = 0;
    let panOrigTy = 0;

    svg.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      panning = true;
      panStartX = e.clientX;
      panStartY = e.clientY;
      panOrigTx = tx;
      panOrigTy = ty;
      svg.classList.add('is-dragging');
    });
    window.addEventListener('mousemove', (e) => {
      if (!panning) return;
      tx = panOrigTx + (e.clientX - panStartX);
      ty = panOrigTy + (e.clientY - panStartY);
      const g = svg.querySelector('#viewport-g');
      if (g) applyTransform(g);
    });
    window.addEventListener('mouseup', () => {
      if (!panning) return;
      panning = false;
      svg.classList.remove('is-dragging');
    });
    svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = svg.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.1 : 0.91;
        const nextScale = Math.max(0.25, Math.min(2.6, scale * factor));
        tx = mx - ((mx - tx) / scale) * nextScale;
        ty = my - ((my - ty) / scale) * nextScale;
        scale = nextScale;
        const g = svg.querySelector('#viewport-g');
        if (g) applyTransform(g);
      },
      { passive: false },
    );

    // Wire toolbar controls
    document.querySelectorAll<HTMLElement>('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        setMode(btn.dataset.viewMode!);
      });
    });

    document.querySelectorAll<HTMLElement>('[data-kind-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeKind = btn.dataset.kindFilter || 'all';
        document.querySelectorAll<HTMLElement>('[data-kind-filter]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        forcePositions = null;
        render(true);
      });
    });

    const btnExpand = document.getElementById('btn-expand');
    if (btnExpand) {
      btnExpand.addEventListener('click', () => {
        data.nodes.forEach((n) => expandedKinds.add(n.kind));
        render(true);
      });
    }
    const btnCollapse = document.getElementById('btn-collapse');
    if (btnCollapse) {
      btnCollapse.addEventListener('click', () => {
        expandedKinds.clear();
        expandedDocs.clear();
        render(true);
      });
    }
    const btnReset = document.getElementById('btn-reset');
    if (btnReset) {
      btnReset.addEventListener('click', () => render(true));
    }
    const btnZoomIn = document.getElementById('btn-zoom-in');
    if (btnZoomIn) {
      btnZoomIn.addEventListener('click', () => {
        const rect = svg.getBoundingClientRect();
        const cx = rect.width / 2;
        const cy = rect.height / 2;
        const next = Math.min(2.6, scale * 1.18);
        tx = cx - ((cx - tx) / scale) * next;
        ty = cy - ((cy - ty) / scale) * next;
        scale = next;
        const g = svg.querySelector('#viewport-g');
        if (g) applyTransform(g);
      });
    }
    const btnZoomOut = document.getElementById('btn-zoom-out');
    if (btnZoomOut) {
      btnZoomOut.addEventListener('click', () => {
        const rect = svg.getBoundingClientRect();
        const cx = rect.width / 2;
        const cy = rect.height / 2;
        const next = Math.max(0.25, scale * 0.84);
        tx = cx - ((cx - tx) / scale) * next;
        ty = cy - ((cy - ty) / scale) * next;
        scale = next;
        const g = svg.querySelector('#viewport-g');
        if (g) applyTransform(g);
      });
    }

    const inspClose = document.getElementById('insp-close');
    if (inspClose && inspector) {
      inspClose.addEventListener('click', () => inspector.classList.add('is-hidden'));
    }

    // Left rail items on portal focus the node on single click (cmd/ctrl-click opens directly)
    document.querySelectorAll<HTMLElement>('#nav-rail .rail-item[data-doc-id]').forEach((item) => {
      item.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        const id = item.dataset.docId!;
        const node = byId.get(id);
        if (!node) return;
        e.preventDefault();
        selectedId = id;
        expandedKinds.add(node.kind);
        expandedDocs.add(id);
        document.querySelectorAll<HTMLElement>('#nav-rail .rail-item').forEach((el) => {
          el.classList.toggle('is-active', el.dataset.docId === id);
        });
        updateInspector(id);
        render(true);
      });
    });

    themeListeners.push(() => render(false));
    window.addEventListener('resize', () => render(true));

    updateInspector(selectedId);
    setMode(mode);
  }

  // ---------- 6. Doc Reader: Local Graph, Copy Code, TOC Scroll-Spy ----------
  async function initLocalGraph() {
    const svg = document.querySelector<SVGSVGElement>('#local-graph-svg');
    if (!svg || !CURRENT_DOC_ID) return;

    let data: GraphPayload;
    try {
      data = await loadGraphData();
    } catch (_) {
      return;
    }

    const byId = new Map<string, GraphNode>();
    data.nodes.forEach((n) => byId.set(n.id, n));
    const center = byId.get(CURRENT_DOC_ID);
    if (!center) return;

    const neighbors = new Map<string, { node: GraphNode; out: boolean; inc: boolean }>();
    data.edges.forEach((e) => {
      if (e.source === CURRENT_DOC_ID && e.target !== CURRENT_DOC_ID && byId.has(e.target)) {
        const cur = neighbors.get(e.target) || { node: byId.get(e.target)!, out: false, inc: false };
        cur.out = true;
        neighbors.set(e.target, cur);
      } else if (e.target === CURRENT_DOC_ID && e.source !== CURRENT_DOC_ID && byId.has(e.source)) {
        const cur = neighbors.get(e.source) || { node: byId.get(e.source)!, out: false, inc: false };
        cur.inc = true;
        neighbors.set(e.source, cur);
      }
    });

    const draw = () => {
      svg.innerHTML = '';
      const w = 264;
      const h = 204;
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      const cx = w / 2;
      const cy = h / 2;
      const list = Array.from(neighbors.values()).slice(0, 12);

      const accent = cssVar('--edge-highlight');
      const backlink = cssVar('--edge-backlink');
      const stroke = cssVar('--node-stroke');

      list.forEach((item, idx) => {
        const a = (idx / Math.max(list.length, 1)) * Math.PI * 2 - Math.PI / 2;
        const rx = Math.min(92, 62 + list.length * 2.5);
        const ry = Math.min(74, 54 + list.length * 1.8);
        const nx = cx + Math.cos(a) * rx;
        const ny = cy + Math.sin(a) * ry;

        svg.appendChild(
          svgEl('line', {
            x1: cx,
            y1: cy,
            x2: nx,
            y2: ny,
            stroke: item.out ? accent : backlink,
            'stroke-width': 1.4,
            'stroke-dasharray': item.out ? '' : '3 3',
            'stroke-opacity': 0.8,
          }),
        );

        const g = svgEl('g', { style: 'cursor:pointer' });
        g.appendChild(
          svgEl('circle', {
            cx: nx,
            cy: ny,
            r: 5.5,
            fill: kindColor(item.node.kind),
            stroke: stroke,
            'stroke-width': 1.4,
          }),
        );
        const short = item.node.id.split('/').pop() || item.node.title;
        g.appendChild(
          svgEl(
            'text',
            {
              x: nx,
              y: ny + (ny >= cy ? 14 : -9),
              'text-anchor': 'middle',
              class: 'graph-label',
              'font-size': 9.5,
            },
            short.length > 16 ? short.slice(0, 15) + '…' : short,
          ),
        );
        g.addEventListener('click', () => {
          window.location.href = docHref(item.node.id);
        });
        svg.appendChild(g);
      });

      // Center node
      svg.appendChild(
        svgEl('circle', {
          cx: cx,
          cy: cy,
          r: 8,
          fill: kindColor(center.kind),
          stroke: cssVar('--ink'),
          'stroke-width': 2,
        }),
      );
      if (list.length === 0) {
        svg.appendChild(
          svgEl(
            'text',
            { x: cx, y: cy + 28, 'text-anchor': 'middle', class: 'graph-sublabel', 'font-size': 10.5 },
            'No linked docs yet',
          ),
        );
      }
    };

    themeListeners.push(draw);
    draw();
  }

  function initDocEnhancements() {
    // Wrap tables for clean horizontal scroll inside full-viewport canvas
    document.querySelectorAll('.prose table').forEach((table) => {
      if (table.parentElement && table.parentElement.classList.contains('table-wrap')) return;
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      table.parentNode!.insertBefore(wrap, table);
      wrap.appendChild(table);
    });

    // Copy buttons on fenced code blocks
    document.querySelectorAll('.prose pre').forEach((pre) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-code-btn';
      btn.textContent = 'Copy';
      btn.addEventListener('click', async () => {
        const code = pre.querySelector('code');
        const text = code ? code.textContent : pre.textContent;
        try {
          await navigator.clipboard.writeText(text || '');
          btn.textContent = 'Copied';
          setTimeout(() => {
            btn.textContent = 'Copy';
          }, 1400);
        } catch (_) {
          btn.textContent = 'Failed';
        }
      });
      pre.appendChild(btn);
    });

    // TOC scroll-spy
    const scroller = document.querySelector('.doc-main');
    const tocLinks = Array.from(document.querySelectorAll('.toc-link'));
    if (scroller && tocLinks.length) {
      const targets = tocLinks
        .map((a) => ({ a, el: document.getElementById((a.getAttribute('href') || '').slice(1)) }))
        .filter((x): x is { a: Element; el: HTMLElement } => x.el !== null);
      const onScroll = () => {
        const top = scroller.scrollTop + 80;
        let current = targets[0];
        for (const t of targets) {
          if (t.el.offsetTop <= top) current = t;
        }
        tocLinks.forEach((a) => a.classList.toggle('is-active', current && a === current.a));
      };
      scroller.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
    }
  }

  // ---------- Boot ----------
  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initRail();
    initSearch();
    if (PAGE === 'portal') {
      initPortal();
    } else {
      initDocEnhancements();
      initLocalGraph();
    }
  });
})();
