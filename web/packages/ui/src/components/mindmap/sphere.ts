// 3D "thought sphere": WebGPU renderer (auto-fallback to WebGL2), TSL shaders, compute-driven motes.
// Ported from the Mind Map prototype with demand-driven rendering (no idle loop), visibility/tab pause,
// prefers-reduced-motion support, and full resource disposal on unmount.
import * as THREE from 'three/webgpu';
import {
  pass,
  uniform,
  attribute,
  time,
  vec3,
  float,
  mix,
  pow,
  abs,
  dot,
  sin,
  cos,
  fract,
  smoothstep,
  oneMinus,
  hash,
  vertexIndex,
  normalView,
  positionViewDirection,
  materialColor,
  materialOpacity,
  screenUV,
  color,
  instancedArray,
  instanceIndex,
  Fn,
  select,
  positionLocal,
  uniformArray,
  int,
  shapeCircle,
  instancedDynamicBufferAttribute,
  instancedBufferAttribute,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import type { MindMapConcept } from '../../api';
import type { NormalizedGraph } from './graph';

export interface SphereEvents {
  onSelect(concept: MindMapConcept | null): void;
  onHud?(text: string): void;
}

export interface SphereHandle {
  select(id: string | null): void;
  highlight(ids: string[]): void;
  clearHighlight(): void;
  setDay(d: number): void;
  play(cb: (d: number) => void): void;
  setActive(on: boolean): void;
  dispose(): void;
}

interface SphereNode {
  i: number;
  id: string;
  label: string;
  theme: string;
  color: THREE.Color;
  weight: number;
  firstDay: number;
  hub: boolean;
  pos: THREE.Vector3;
  size: number;
  scale: number;
  dim: number;
  nb: Set<SphereNode>;
  edges: SphereEdge[];
  div: HTMLDivElement;
  lo: CSS2DObject;
  op: number;
  concept?: MindMapConcept;
}

interface SphereEdge {
  a: SphereNode;
  b: SphereNode;
  kind: 'hub' | 'related' | 'tension';
  mat: THREE.LineBasicNodeMaterial;
  base: number;
}

const R = 100;
const PANEL_OFFSET = 0.32; // rad: fly-to leaves room for the detail panel on the right

export async function createSphere(
  host: HTMLElement,
  normalized: NormalizedGraph,
  ev: SphereEvents,
  isCancelled?: () => boolean,
): Promise<SphereHandle> {
  const { graph, totalDays, dayOf } = normalized;
  const renderer = new THREE.WebGPURenderer({ antialias: true });
  await renderer.init();
  if (isCancelled?.()) {
    renderer.dispose();
    return {
      select() {},
      highlight() {},
      clearHighlight() {},
      setDay() {},
      play() {},
      setActive() {},
      dispose() {},
    };
  }
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  renderer.domElement.className = 'mm-canvas';
  host.appendChild(renderer.domElement);
  const labels = new CSS2DRenderer();
  labels.domElement.className = 'mm-labels';
  host.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  scene.backgroundNode = mix(color(0x111c38), color(0x02040a), smoothstep(0, 0.8, screenUV.sub(0.5).length()));
  const fog = new THREE.Fog(0x060a14, 1, 1000);
  scene.fog = fog;
  const camera = new THREE.PerspectiveCamera(46, 1, 1, 4000);
  const initW = host.clientWidth || 1;
  const initH = host.clientHeight || 1;
  const initAspect = initW / initH;
  const initDist = initAspect < 1 ? Math.min(520, (320 / Math.max(0.55, initAspect)) * 0.78) : 320;
  camera.position.set(0, 40, initDist);

  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = reducedQuery.matches;

  const controls = new OrbitControls(camera, renderer.domElement);
  Object.assign(controls, {
    enableDamping: !reduced,
    autoRotate: false,
    enablePan: false,
    minDistance: 170,
    maxDistance: 560,
    rotateSpeed: 0.6,
  });

  // ---------- shared shader nodes
  const facing = abs(dot(normalView, positionViewDirection));
  const rim = pow(oneMinus(facing), 2.2);
  const flowSpeed = uniform(reduced ? 0 : 0.35);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  // ---------- starfield (twinkle in shader)
  {
    const g = new THREE.BufferGeometry();
    const p: number[] = [];
    for (let i = 0; i < 2200; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(800 + Math.random() * 1200);
      p.push(v.x, v.y, v.z);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    const m = new THREE.PointsNodeMaterial({ transparent: true, depthWrite: false, fog: false });
    m.colorNode = vec3(0.62, 0.7, 0.92);
    m.opacityNode = sin(time.mul(hash(vertexIndex).mul(1.5).add(0.4)).add(hash(vertexIndex.add(9)).mul(6.28)))
      .mul(0.3)
      .add(0.5);
    scene.add(new THREE.Points(g, m));
    geometries.push(g);
    materials.push(m);
  }

  // ---------- layout: themes are caps on the sphere, concepts spiral inside each cap
  const themeIds = graph.themes.map((t) => t.id);
  const centers: Record<string, THREE.Vector3> = {};
  themeIds.forEach((k, i) => {
    const y = 1 - (2 * (i + 0.5)) / Math.max(1, themeIds.length);
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.39996;
    centers[k] = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
  });
  const nodes: SphereNode[] = [];
  const byId: Record<string, SphereNode> = {};
  const addNode = (
    id: string,
    label: string,
    theme: string,
    weight: number,
    firstDay: number,
    dir: THREE.Vector3,
    hub: boolean,
    concept?: MindMapConcept,
  ) => {
    const t = graph.themes.find((x) => x.id === theme) ?? { id: theme, label: theme, color: '#8f9bb6' };
    const size = hub ? 5.2 : 1.5 + weight * 0.62;
    const div = document.createElement('div');
    div.className = 'mm-lbl' + (hub ? ' hub' : '');
    div.textContent = label;
    if (hub) div.style.color = t.color;
    const lo = new CSS2DObject(div);
    const pos = dir.clone().normalize().multiplyScalar(R);
    lo.position.copy(pos).addScaledVector(pos.clone().normalize(), size + 4);
    scene.add(lo);
    const n: SphereNode = {
      i: nodes.length,
      id,
      label,
      theme,
      color: new THREE.Color(t.color),
      weight,
      firstDay,
      hub,
      pos,
      size,
      scale: 1,
      dim: 1,
      nb: new Set(),
      edges: [],
      div,
      lo,
      op: -1,
      concept,
    };
    nodes.push(n);
    byId[id] = n;
    return n;
  };
  const hubs: Record<string, SphereNode> = {};
  graph.themes.forEach((t) => {
    hubs[t.id] = addNode('theme:' + t.id, t.label, t.id, 5, 0, centers[t.id], true);
  });
  themeIds.forEach((k) => {
    const cs = graph.concepts.filter((c) => c.theme === k);
    const c0 = centers[k];
    const t1 = new THREE.Vector3(0, 1, 0).cross(c0);
    if (t1.lengthSq() < 1e-3) t1.set(1, 0, 0);
    t1.normalize();
    const t2 = c0.clone().cross(t1).normalize();
    cs.forEach((c, i) => {
      const ang = 0.2 + (0.36 * Math.sqrt(i + 1)) / Math.sqrt(Math.max(1, cs.length));
      const th = i * 2.39996;
      const d = c0
        .clone()
        .multiplyScalar(Math.cos(ang))
        .add(t1.clone().multiplyScalar(Math.sin(ang) * Math.cos(th)))
        .add(t2.clone().multiplyScalar(Math.sin(ang) * Math.sin(th)));
      addNode(c.id, c.label, k, c.weight, dayOf(c.first_seen), d, false, c);
    });
  });
  const N = Math.max(1, nodes.length);

  // ---------- concept orbs: ONE instanced draw call for every node, plus one for the glow halos
  const colAttr = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
  nodes.forEach((n) => {
    const c = n.color.clone().multiplyScalar(n.hub ? 1.3 : 1.05);
    colAttr.setXYZ(n.i, c.r, c.g, c.b);
  });
  const dimAttr = new THREE.InstancedBufferAttribute(new Float32Array(N).fill(1), 1);
  dimAttr.setUsage(THREE.DynamicDrawUsage);
  const iColor = instancedBufferAttribute<'vec3'>(colAttr, 'vec3');
  const iDim = instancedDynamicBufferAttribute<'float'>(dimAttr, 'float');

  const orbGeo = new THREE.SphereGeometry(1, 32, 32);
  const orbMat = new THREE.MeshBasicNodeMaterial({ transparent: true });
  orbMat.colorNode = mix(iColor, vec3(1), rim.mul(0.55)).mul(rim.mul(1.3).add(1));
  orbMat.opacityNode = iDim;
  const orbs = new THREE.InstancedMesh(orbGeo, orbMat, nodes.length);

  const haloGeo = new THREE.SphereGeometry(1, 20, 20);
  const haloMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  haloMat.positionNode = positionLocal.mul(1.9);
  haloMat.colorNode = iColor;
  haloMat.opacityNode = pow(facing, 2.5).mul(iDim).mul(0.38);
  const halos = new THREE.InstancedMesh(haloGeo, haloMat, nodes.length);
  halos.instanceMatrix = orbs.instanceMatrix;
  scene.add(halos, orbs);
  geometries.push(orbGeo, haloGeo);
  materials.push(orbMat, haloMat);

  const mtx = new THREE.Matrix4();
  const writeInstances = () => {
    for (const n of nodes) {
      const s = Math.max(n.scale, 1e-4) * n.size;
      mtx.makeScale(s, s, s).setPosition(n.pos);
      orbs.setMatrixAt(n.i, mtx);
      dimAttr.setX(n.i, n.dim);
    }
    orbs.instanceMatrix.needsUpdate = true;
    dimAttr.needsUpdate = true;
  };
  writeInstances();
  orbs.computeBoundingSphere();

  // ---------- edges: great-circle arcs with energy pulses flowing a -> b (shader-animated)
  const edges: SphereEdge[] = [];
  const arc = (a: SphereNode | undefined, b: SphereNode | undefined, kind: SphereEdge['kind']) => {
    if (!a || !b) return;
    const va = a.pos.clone().normalize();
    const vb = b.pos.clone().normalize();
    const om = va.angleTo(vb);
    const lift = kind === 'hub' ? 0.04 : kind === 'tension' ? 0.22 : 0.14;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 48; i++) {
      const t = i / 48;
      const v =
        om < 1e-4
          ? va.clone()
          : va
              .clone()
              .multiplyScalar(Math.sin((1 - t) * om) / Math.sin(om))
              .add(vb.clone().multiplyScalar(Math.sin(t * om) / Math.sin(om)));
      pts.push(v.normalize().multiplyScalar(R * (1 + lift * Math.sin(Math.PI * t))));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(new THREE.CatmullRomCurve3(pts).getPoints(96));
    geo.setAttribute(
      'arc',
      new THREE.Float32BufferAttribute(
        Float32Array.from({ length: 97 }, (_, i) => i / 96),
        1,
      ),
    );
    const col = kind === 'tension' ? new THREE.Color('#ff5d73') : a.color.clone().lerp(b.color, 0.5);
    const base = kind === 'hub' ? 0.3 : kind === 'tension' ? 0.8 : 0.42;
    const mat = new THREE.LineBasicNodeMaterial({ color: col, transparent: true, opacity: base });
    const pulse = smoothstep(
      0.82,
      1,
      fract(attribute('arc', 'float').mul(1.5).sub(time.mul(flowSpeed)).add(uniform(Math.random()))),
    );
    mat.colorNode = materialColor.mul(pulse.mul(1.8).add(1));
    mat.opacityNode = materialOpacity.mul(pulse.mul(0.9).add(0.55));
    scene.add(new THREE.Line(geo, mat));
    geometries.push(geo);
    materials.push(mat);
    const e: SphereEdge = { a, b, kind, mat, base };
    edges.push(e);
    a.edges.push(e);
    b.edges.push(e);
    a.nb.add(b);
    b.nb.add(a);
  };
  graph.concepts.forEach((c) => arc(hubs[c.theme], byId[c.id], 'hub'));
  graph.links.forEach((l) => arc(byId[l.a], byId[l.b], l.kind));

  // ---------- motes: one particle per prompt, simulated on the GPU (compute shader, spring + orbit)
  const moteCount = graph.motes.concept.length;
  const M = Math.max(1, moteCount);
  const homeArr = new Float32Array(M * 4);
  const metaArr = new Float32Array(M * 4);
  const mcolArr = new Float32Array(M * 4);
  const conceptNode = graph.concepts.map((c) => byId[c.id]);
  for (let k = 0; k < moteCount; k++) {
    const n = conceptNode[graph.motes.concept[k]];
    if (!n) continue;
    homeArr.set([n.pos.x, n.pos.y, n.pos.z, graph.motes.day[k]], k * 4);
    metaArr.set([n.i, Math.random(), n.size + 2.5 + Math.random() * 6, 0], k * 4);
    mcolArr.set([n.color.r, n.color.g, n.color.b, 1], k * 4);
  }
  const home = instancedArray(homeArr, 'vec4');
  const meta = instancedArray(metaArr, 'vec4');
  const mcol = instancedArray(mcolArr, 'vec4');
  const mpos = instancedArray(M, 'vec3');
  const mvel = instancedArray(M, 'vec3');
  const uCut = uniform(totalDays);
  const uFocus = uniform(-1);
  const uDt = uniform(1 / 60);

  type Vec4El = ReturnType<typeof home.element>;
  const orbitTarget = (h: Vec4El, m: Vec4El) => {
    const r = m.z.mul(select(m.x.equal(uFocus), 2.3, 1));
    const a = time.mul(float(0.18).add(m.y.mul(0.3))).add(m.y.mul(6.2831));
    const b = sin(m.y.mul(97)).mul(1.3);
    return h.xyz.add(vec3(cos(a).mul(cos(b)), sin(b), sin(a).mul(cos(b))).mul(r));
  };
  const computeInit = Fn(() => {
    const h = home.element(instanceIndex);
    const m = meta.element(instanceIndex);
    mpos.element(instanceIndex).assign(orbitTarget(h, m));
  })().compute(M);
  const computeUpdate = Fn(() => {
    const h = home.element(instanceIndex);
    const m = meta.element(instanceIndex);
    const p = mpos.element(instanceIndex);
    const v = mvel.element(instanceIndex);
    const target = select(h.w.lessThanEqual(uCut), orbitTarget(h, m), h.xyz);
    v.assign(v.add(target.sub(p).mul(16).mul(uDt)).mul(float(1).sub(uDt.mul(5.5)).max(0)));
    p.addAssign(v.mul(uDt));
  })().compute(M);
  renderer.compute(computeInit);

  const moteMat = new THREE.SpriteNodeMaterial({
    transparent: true,
    depthWrite: true,
    alphaTest: 0.05,
    blending: THREE.AdditiveBlending,
  });
  const mh = home.toAttribute();
  const mm = meta.toAttribute();
  const isFocus = mm.x.equal(uFocus);
  const born = select(mh.w.lessThanEqual(uCut), float(1), float(0));
  const moteGain = new Array<number>(N).fill(1);
  const uGain = uniformArray<'float'>(moteGain, 'float');
  const dimOthers = uGain.element(int(mm.x));
  moteMat.positionNode = mpos.toAttribute();
  moteMat.colorNode = mcol.toAttribute().xyz.mul(1.35);
  moteMat.opacityNode = (shapeCircle() as unknown as ReturnType<typeof float>).mul(born).mul(dimOthers).mul(0.55);
  moteMat.scaleNode = select(isFocus, float(1.9), float(1.15));
  const motes = new THREE.Sprite(moteMat);
  motes.count = moteCount;
  motes.visible = moteCount > 0;
  motes.frustumCulled = false;
  scene.add(motes);
  materials.push(moteMat);

  // ---------- post: depth of field (focus follows the selected node) + bloom
  const scenePass = pass(scene, camera);
  const sceneColor = scenePass.getTextureNode('output');
  const uFocusDist = uniform(camera.position.length() - R);
  const uFocal = uniform(260);
  const uBokeh = uniform(0);
  const glow = bloom(sceneColor, 0.6, 0.5, 0.15);
  const OUT = {
    full: (dof(sceneColor, scenePass.getViewZNode(), uFocusDist, uFocal, uBokeh) as unknown as typeof sceneColor).add(
      glow,
    ),
    bloom: sceneColor.add(glow),
    plain: sceneColor,
  };
  const pipe = new THREE.RenderPipeline(renderer);
  pipe.outputNode = OUT.full;

  // ---------- frame pacing & demand-driven loop
  let disposed = false;
  let active = true;
  let raf = 0;
  let last = 0;
  let acc = 0;
  let dragging = false;
  let inTick = false;
  let settleUntil = 0;

  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const LEVELS = [
    { name: 'High', pr: DPR, out: OUT.full, motes: 1 },
    { name: 'Medium', pr: Math.min(DPR, 1.5), out: OUT.full, motes: 1 },
    { name: 'Low', pr: 1, out: OUT.bloom, motes: 1 },
    { name: 'Minimal', pr: 1, out: OUT.plain, motes: 0.5 },
  ];
  const FLOOR = 1 / 55;
  const HOPELESS = 1 / 48;
  let level = 0;
  let cap30 = false;
  let hz = 60;
  let ema = 1 / 60;
  let slowFor = 0;
  let fastFor = 0;
  let upWait = 6;
  let sinceUp = 1e9;
  const samples: number[] = [];

  function resize() {
    if (disposed) return;
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  const applyLevel = () => {
    const L = LEVELS[level];
    renderer.setPixelRatio(L.pr);
    pipe.outputNode = L.out;
    pipe.needsUpdate = true;
    motes.count = Math.floor(moteCount * L.motes);
    resize();
  };

  const governor = (interval: number) => {
    if (samples.length < 45) {
      samples.push(interval);
      if (samples.length === 45) {
        hz = Math.round(1 / [...samples].sort((a, b) => a - b)[22]);
        if (hz < 50) cap30 = true;
      }
      return;
    }
    if (cap30) return;
    ema += (interval - ema) * 0.1;
    sinceUp += interval;
    const lowest = level === LEVELS.length - 1;
    if (ema > (lowest ? HOPELESS : FLOOR)) {
      slowFor += interval;
      fastFor = 0;
    } else {
      slowFor = 0;
      fastFor = ema < 1.08 / hz ? fastFor + interval : 0;
    }
    if (slowFor > 0.75) {
      slowFor = 0;
      ema = 1 / hz;
      if (lowest) cap30 = true;
      else {
        level++;
        applyLevel();
        if (sinceUp < 10) upWait = Math.min(upWait * 2, 120);
      }
    }
    if (fastFor > upWait && level > 0) {
      fastFor = 0;
      sinceUp = 0;
      level--;
      applyLevel();
    }
  };

  const wake = (settleSeconds = 0.25) => {
    if (disposed || !active || document.hidden) return;
    const extra = reduced ? 0 : settleSeconds;
    settleUntil = Math.max(settleUntil, performance.now() + extra * 1000);
    if (!raf) {
      last = 0;
      raf = requestAnimationFrame(tick);
    }
  };

  const stopInternalLoop = () => {
    // WebGPURenderer starts an internal rAF loop on every render(); stop it when idle or hidden.
    (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
  };

  const stopLoop = () => {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    last = 0;
    stopInternalLoop();
  };

  // ---------- selection, hover, fly-to
  let sel: SphereNode | null = null;
  let hover: SphereNode | null = null;
  let matches: Set<SphereNode> | null = null;
  let fly: { from: THREE.Vector3; to: THREE.Vector3; t: number } | null = null;
  const flyTo = (dir: THREE.Vector3, dist = 330) => {
    const to = dir.clone().normalize().multiplyScalar(Math.max(camera.position.length(), dist));
    to.applyAxisAngle(new THREE.Vector3(0, 1, 0), PANEL_OFFSET);
    fly = { from: camera.position.clone(), to, t: 0 };
    wake(0.6);
  };
  const selectNode = (n: SphereNode | null, notify = true) => {
    sel = n;
    matches = null;
    uFocus.value = n ? n.i : -1;
    if (n) flyTo(n.pos);
    else wake(0.5);
    if (notify) ev.onSelect(n?.concept ?? null);
  };

  const ray = new THREE.Raycaster();
  const ptr = new THREE.Vector2();
  const pick = (e: PointerEvent) => {
    const r = renderer.domElement.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const h = ray
      .intersectObject(orbs, false)
      .find((hit) => hit.instanceId !== undefined && nodes[hit.instanceId].scale > 0.3);
    return h ? nodes[h.instanceId!] : null;
  };

  let down: [number, number] | null = null;
  const onPointerMove = (e: PointerEvent) => {
    const next = pick(e);
    if (next !== hover) {
      hover = next;
      renderer.domElement.style.cursor = hover ? 'pointer' : 'grab';
      wake(0.35);
    }
  };
  const onPointerDown = (e: PointerEvent) => {
    down = [e.clientX, e.clientY];
    wake(0.2);
  };
  const onPointerUp = (e: PointerEvent) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) {
      const n = pick(e);
      selectNode(n && !n.hub ? n : null);
    }
    down = null;
  };
  const onControlStart = () => {
    dragging = true;
    wake(0.25);
  };
  const onControlChange = () => {
    if (!inTick) wake(0.2);
  };
  const onControlEnd = () => {
    dragging = false;
    wake(0.35);
  };
  const onVisibility = () => {
    if (document.hidden) stopLoop();
    else if (active) wake(0);
  };
  const onReducedChange = (e: MediaQueryListEvent) => {
    reduced = e.matches;
    controls.enableDamping = !reduced;
    flowSpeed.value = reduced ? 0 : 0.35;
    wake(0);
  };

  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  controls.addEventListener('start', onControlStart);
  controls.addEventListener('change', onControlChange);
  controls.addEventListener('end', onControlEnd);
  document.addEventListener('visibilitychange', onVisibility);
  reducedQuery.addEventListener('change', onReducedChange);

  // ---------- time
  let cutDay = totalDays;
  let playing: { from: number; t: number } | null = null;
  const setDay = (d: number) => {
    cutDay = d;
    uCut.value = d;
  };

  const ro = new ResizeObserver(() => {
    resize();
    wake(0);
  });
  ro.observe(host);
  applyLevel();
  resize();

  const damp = (cur: number, target: number, rate: number, dt: number) =>
    reduced ? target : cur + (target - cur) * (1 - Math.exp(-rate * dt));
  const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const camDir = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const fa = new THREE.Vector3();
  const fb = new THREE.Vector3();
  const prevCamPos = new THREE.Vector3();
  let hudT = 1;
  let onTime: ((d: number) => void) | undefined;

  function tick(now: number) {
    raf = 0;
    if (disposed || !active || document.hidden || !host.clientWidth) return;
    inTick = true;
    try {
      const interval = last ? (now - last) / 1000 : 1 / 60;
      last = now;
      const resync = interval > 1;
      if (!resync) governor(Math.min(interval, 0.25));
      if (cap30 && !resync) {
        acc += interval;
        if (acc < 1 / 30 - 0.002) {
          raf = requestAnimationFrame(tick);
          return;
        }
      }
      const dt = resync ? 1 / 60 : Math.min(cap30 ? acc : interval, 0.1);
      acc = 0;

      if (playing) {
        playing.t = reduced ? 1 : Math.min(1, playing.t + dt / 12);
        setDay(playing.from + (totalDays - playing.from) * playing.t);
        if (playing.t >= 1) playing = null;
        onTime?.(cutDay);
      }
      if (fly) {
        fly.t = reduced ? 1 : Math.min(1, fly.t + dt / 1.3);
        const k = ease(fly.t);
        fa.copy(fly.from).normalize();
        fb.copy(fly.to).normalize();
        camera.position.copy(
          fa
            .lerp(fb, k)
            .normalize()
            .multiplyScalar(THREE.MathUtils.lerp(fly.from.length(), fly.to.length(), k)),
        );
        if (fly.t >= 1) fly = null;
      }

      prevCamPos.copy(camera.position);
      controls.dampingFactor = 1 - Math.pow(1 - 0.06, dt * 60);
      controls.update(dt);
      const camMoved = camera.position.distanceToSquared(prevCamPos) > 1e-4;

      camera.getWorldDirection(camDir);
      const d = camera.position.length();
      fog.near = d - R * 0.7;
      fog.far = d + R * 2.6;
      const focus = sel ?? hover;
      let animating = false;
      for (const n of nodes) {
        const bornNode = n.hub || n.firstDay <= cutDay;
        const targetScale = bornNode ? (focus === n ? 1.25 : 1) : 0;
        n.scale = damp(n.scale, targetScale, 7.7, dt);
        const inSet = matches ? matches.has(n) : !focus || focus === n || focus.nb.has(n);
        const targetDim = inSet || n.hub ? 1 : 0.16;
        n.dim = damp(n.dim, targetDim, 9.8, dt);
        if (Math.abs(n.scale - targetScale) > 0.005) animating = true;
        else n.scale = targetScale;
        if (Math.abs(n.dim - targetDim) > 0.005) animating = true;
        else n.dim = targetDim;
        tmp.copy(n.pos).normalize();
        const front = -tmp.dot(camDir);
        const show =
          n.scale > 0.5 &&
          (n.hub || (matches ? matches.has(n) : focus === n || !!focus?.nb.has(n) || (!focus && n.weight >= 5)));
        const op = !show ? 0 : front > 0.1 ? Math.min(1, 0.4 + (front - 0.1) * 4) : 0.32;
        if (Math.abs(op - n.op) > 0.01) {
          n.op = op;
          n.div.style.opacity = String(op);
          n.lo.visible = op > 0;
          n.div.classList.toggle('sel', n === sel);
        }
      }
      writeInstances();
      for (const n of nodes) {
        moteGain[n.i] = matches ? (matches.has(n) ? 1.4 : 0.2) : sel ? (n === sel ? 1.7 : 0.22) : 1;
      }
      for (const e of edges) {
        const on = Math.min(e.a.scale, e.b.scale);
        const hot = focus && (e.a === focus || e.b === focus);
        const pulse = e.kind === 'tension' && !reduced ? 0.6 + 0.4 * Math.sin(now / 250) : 1;
        e.mat.opacity =
          on *
          pulse *
          (matches
            ? matches.has(e.a) && matches.has(e.b)
              ? e.base * 2
              : e.base * 0.15
            : focus
              ? hot
                ? Math.min(1, e.base * 2.2)
                : e.base * 0.15
              : e.base);
      }

      const focusDistTarget = sel ? camera.position.distanceTo(sel.pos) : d - R;
      const bokehTarget = sel ? 2.2 : 0;
      uFocusDist.value = damp(uFocusDist.value, focusDistTarget, 6, dt);
      uBokeh.value = damp(uBokeh.value, bokehTarget, 4, dt);
      if (Math.abs(uFocusDist.value - focusDistTarget) > 0.25) animating = true;
      else uFocusDist.value = focusDistTarget;
      if (Math.abs(uBokeh.value - bokehTarget) > 0.01) animating = true;
      else uBokeh.value = bokehTarget;
      uDt.value = Math.min(dt, 1 / 30);

      renderer.compute(computeUpdate);
      pipe.render();
      labels.render(scene, camera);
      if (ev.onHud && (hudT += dt) > 0.5) {
        hudT = 0;
        ev.onHud(
          `${backend} · ${samples.length < 45 ? 'measuring…' : (cap30 ? 30 : hz) + ' Hz'} · ${LEVELS[level].name}${cap30 ? ' · capped' : ''}`,
        );
      }

      const stillMoving = Boolean(playing || fly || dragging || camMoved || animating || now < settleUntil);
      if (stillMoving) {
        raf = requestAnimationFrame(tick);
      } else {
        last = 0;
        stopInternalLoop();
      }
    } finally {
      inTick = false;
    }
  }

  wake(reduced ? 0 : 0.6);

  return {
    select(id: string | null) {
      selectNode(id ? (byId[id] ?? null) : null, false);
    },
    highlight(ids: string[]) {
      sel = null;
      uFocus.value = -1;
      matches = new Set(ids.map((i) => byId[i]).filter((n): n is SphereNode => Boolean(n)));
      if (matches.size) {
        const c = new THREE.Vector3();
        matches.forEach((n) => c.add(n.pos));
        flyTo(c.lengthSq() > 1 ? c : [...matches][0].pos, 360);
      } else {
        wake(0.4);
      }
    },
    clearHighlight() {
      matches = null;
      wake(0.4);
    },
    setDay(d: number) {
      playing = null;
      setDay(d);
      wake(0.6);
    },
    play(cb: (d: number) => void) {
      onTime = cb;
      playing = { from: cutDay >= totalDays - 1 ? 0 : cutDay, t: 0 };
      wake(0.6);
    },
    setActive(on: boolean) {
      if (on === active || disposed) return;
      active = on;
      if (on) {
        resize();
        wake(0);
      } else {
        stopLoop();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopLoop();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      reducedQuery.removeEventListener('change', onReducedChange);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('change', onControlChange);
      controls.removeEventListener('end', onControlEnd);
      controls.dispose();
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      renderer.dispose();
      renderer.domElement.remove();
      labels.domElement.remove();
    },
  };
}
