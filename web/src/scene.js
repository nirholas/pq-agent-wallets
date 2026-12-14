// The plaza: every agent is a small robot whose colours derive from its
// address. Undeployed agents are holograms; deployment drops a beam from the
// bundler; payments fly as light orbs from payer to payee.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function colorsFor(address) {
  const h = parseInt(address.slice(2, 8), 16);
  const hue = (h % 360) / 360;
  const hue2 = (((h >> 9) % 360) / 360 + 0.5) % 1;
  return {
    body: new THREE.Color().setHSL(hue, 0.55, 0.55),
    accent: new THREE.Color().setHSL(hue2, 0.9, 0.62),
    css: `hsl(${Math.round(hue * 360)} 55% 55%)`,
    cssAccent: `hsl(${Math.round(hue2 * 360)} 90% 62%)`,
  };
}

function shortAddr(a) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

export function createWorld({ canvas, labelRoot, onSelect }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  // Software rasterisers (no GPU) cannot afford shadows or a high pixel ratio.
  const gl = renderer.getContext();
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  const gpu = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "";
  const lowPower = /swiftshader|llvmpipe|software/i.test(gpu);
  if (lowPower) renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = !lowPower;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const labels = new CSS2DRenderer({ element: labelRoot });

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070a10);
  scene.fog = new THREE.Fog(0x070a10, 18, 46);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
  camera.position.set(0, 10.5, 18);

  const controls = new OrbitControls(camera, renderer.domElement);
  // Aim slightly in front of the pylon so the bottom panel does not hide the near ring.
  controls.target.set(0, 0.8, 2.4);
  controls.enableDamping = true;
  controls.minDistance = 6;
  controls.maxDistance = 34;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.autoRotate = !reduceMotion;
  controls.autoRotateSpeed = 0.35;

  scene.add(new THREE.HemisphereLight(0xbfd4ff, 0x10131a, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(6, 14, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -18;
  sun.shadow.camera.right = 18;
  sun.shadow.camera.top = 18;
  sun.shadow.camera.bottom = -18;
  scene.add(sun);
  const goldLight = new THREE.PointLight(0xf3ba2f, 18, 14, 2);
  goldLight.position.set(0, 4.5, 0);
  scene.add(goldLight);

  // Plaza floor, inner ring for the visitor's agents, outer ring for everyone else.
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(30, 96),
    new THREE.MeshStandardMaterial({ color: 0x0c111a, roughness: 0.9, metalness: 0.1 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const grid = new THREE.PolarGridHelper(22, 24, 10, 96, 0x1c2638, 0x121a28);
  grid.position.y = 0.002;
  scene.add(grid);
  for (const [r, color, opacity] of [[4.6, 0xf3ba2f, 0.55], [9.4, 0x57e3c1, 0.25]]) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(r - 0.03, r + 0.03, 128),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    scene.add(ring);
  }

  // Centre pylon: the EntryPoint the bundler calls.
  const pylon = new THREE.Group();
  const core = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.9, 0),
    new THREE.MeshStandardMaterial({ color: 0xf3ba2f, emissive: 0x6b4a00, metalness: 0.6, roughness: 0.25 }),
  );
  core.position.y = 2.6;
  core.castShadow = true;
  pylon.add(core);
  const base = new THREE.Mesh(
    new THREE.CylinderGeometry(1.2, 1.5, 0.35, 6),
    new THREE.MeshStandardMaterial({ color: 0x18202e, metalness: 0.4, roughness: 0.6 }),
  );
  base.position.y = 0.17;
  base.receiveShadow = true;
  pylon.add(base);
  scene.add(pylon);
  const pylonLabelEl = document.createElement("div");
  pylonLabelEl.className = "agent-label";
  const pylonDot = document.createElement("span");
  pylonDot.className = "dot gold";
  pylonLabelEl.append(pylonDot, "EntryPoint v0.8");
  const pylonLabel = new CSS2DObject(pylonLabelEl);
  pylonLabel.position.set(0, 4, 0);
  pylon.add(pylonLabel);

  // Shared geometry.
  const geo = {
    body: new THREE.CapsuleGeometry(0.32, 0.55, 6, 16),
    head: new THREE.SphereGeometry(0.28, 24, 16),
    visor: new THREE.TorusGeometry(0.2, 0.05, 8, 24, Math.PI),
    antenna: new THREE.CylinderGeometry(0.015, 0.015, 0.3, 6),
    tip: new THREE.SphereGeometry(0.05, 10, 8),
    ring: new THREE.RingGeometry(0.42, 0.52, 48),
    orb: new THREE.SphereGeometry(0.12, 16, 12),
    beam: new THREE.CylinderGeometry(0.18, 0.5, 14, 24, 1, true),
  };

  const agents = new Map(); // address(lowercase) -> entry
  const effects = [];
  let selected = null;

  function makeRobot(address) {
    const c = colorsFor(address);
    const group = new THREE.Group();
    const solid = new THREE.MeshStandardMaterial({ color: c.body, metalness: 0.35, roughness: 0.45 });
    const shell = new THREE.MeshStandardMaterial({ color: 0xdfe6f2, metalness: 0.2, roughness: 0.35 });
    const glow = new THREE.MeshStandardMaterial({ color: c.accent, emissive: c.accent, emissiveIntensity: 1.4 });
    const body = new THREE.Mesh(geo.body, solid);
    body.position.y = 0.62;
    const head = new THREE.Mesh(geo.head, shell);
    head.position.y = 1.32;
    const visor = new THREE.Mesh(geo.visor, glow);
    visor.position.set(0, 1.33, 0.22);
    visor.rotation.set(0, 0, Math.PI);
    const antenna = new THREE.Mesh(geo.antenna, shell);
    antenna.position.y = 1.72;
    const tip = new THREE.Mesh(geo.tip, glow);
    tip.position.y = 1.9;
    const ring = new THREE.Mesh(
      geo.ring,
      new THREE.MeshBasicMaterial({ color: c.accent, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    for (const m of [body, head, antenna]) m.castShadow = true;
    const parts = new THREE.Group();
    parts.add(body, head, visor, antenna, tip);
    group.add(parts, ring);
    return { group, parts, head, ring, materials: [solid, shell, glow], c };
  }

  function setHologram(entry, hologram) {
    for (const m of entry.robot.materials) {
      m.transparent = hologram;
      m.opacity = hologram ? 0.35 : 1;
      m.wireframe = hologram && m !== entry.robot.materials[2];
      m.needsUpdate = true;
    }
  }

  function layout() {
    const mine = [...agents.values()].filter((a) => a.mine);
    const others = [...agents.values()].filter((a) => !a.mine);
    const place = (list, radius, offset) =>
      list.forEach((a, i) => {
        const angle = offset + (i / Math.max(list.length, 1)) * Math.PI * 2;
        a.target.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
      });
    place(mine, 4.6, Math.PI / 2);
    // Outer ring grows when crowded.
    const outer = Math.max(9.4, (others.length * 1.4) / (Math.PI * 2));
    place(others, outer, Math.PI / 2 + 0.2);
  }

  function upsert({ address, name, mine, deployed }) {
    const key = address.toLowerCase();
    let entry = agents.get(key);
    if (!entry) {
      const robot = makeRobot(address);
      const el = document.createElement("div");
      el.className = "agent-label";
      const label = new CSS2DObject(el);
      label.position.set(0, 2.25, 0);
      robot.group.add(label);
      robot.group.userData.address = address;
      robot.group.position.set(0, 0, 0);
      scene.add(robot.group);
      entry = { address, robot, el, target: new THREE.Vector3(), phase: Math.random() * 10, deployed: null, mine: false, name: "" };
      agents.set(key, entry);
    }
    const changedRing = entry.mine !== Boolean(mine);
    entry.mine = Boolean(mine);
    entry.name = name ?? entry.name;
    if (entry.deployed !== Boolean(deployed)) {
      if (entry.deployed === false && deployed) beam(address);
      entry.deployed = Boolean(deployed);
      setHologram(entry, !entry.deployed);
    }
    entry.el.className = `agent-label${entry.deployed ? " deployed" : ""}${entry.mine ? " mine" : ""}${selected === key ? " selected" : ""}`;
    const dot = document.createElement("span");
    dot.className = "dot";
    const nameEl = document.createElement("span");
    nameEl.textContent = entry.name || "agent";
    const addrEl = document.createElement("span");
    addrEl.className = "addr";
    addrEl.textContent = shortAddr(address);
    entry.el.replaceChildren(dot, nameEl, addrEl);
    if (changedRing || !entry.placed) {
      entry.placed = true;
      layout();
      if (!entry.robot.group.position.lengthSq()) entry.robot.group.position.copy(entry.target);
    }
    return entry;
  }

  function remove(address) {
    const entry = agents.get(address.toLowerCase());
    if (!entry) return;
    entry.robot.group.traverse((o) => o instanceof CSS2DObject && o.element.remove());
    scene.remove(entry.robot.group);
    agents.delete(address.toLowerCase());
    layout();
  }

  function select(address) {
    selected = address ? address.toLowerCase() : null;
    for (const [k, e] of agents) e.el.classList.toggle("selected", k === selected);
    const e = selected && agents.get(selected);
    if (e) {
      controls.autoRotate = false;
      focus.from.copy(controls.target);
      focus.to.set(e.target.x * 0.6, 0.8, e.target.z * 0.6 + 2.4);
      focus.t = 0;
    }
  }
  const focus = { from: new THREE.Vector3(), to: new THREE.Vector3(), t: 1 };

  function positionOf(address) {
    const e = agents.get(address.toLowerCase());
    return e ? e.robot.group.position.clone().add(new THREE.Vector3(0, 1.2, 0)) : new THREE.Vector3(0, 2.6, 0);
  }

  function beam(address) {
    const e = agents.get(address.toLowerCase());
    if (!e) return;
    const mat = new THREE.MeshBasicMaterial({ color: 0xf3ba2f, transparent: true, opacity: 0.0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(geo.beam, mat);
    mesh.position.copy(e.robot.group.position).add(new THREE.Vector3(0, 7, 0));
    scene.add(mesh);
    effects.push({
      t: 0, dur: 2.2,
      update(t) {
        mesh.position.x = e.robot.group.position.x;
        mesh.position.z = e.robot.group.position.z;
        mat.opacity = Math.sin(Math.min(t, 1) * Math.PI) * 0.65;
        e.robot.ring.scale.setScalar(1 + Math.sin(t * Math.PI) * 0.8);
      },
      done() {
        scene.remove(mesh);
        mat.dispose();
        e.robot.ring.scale.setScalar(1);
      },
    });
  }

  function payment(from, to, { color = 0x57e3c1 } = {}) {
    const a = from ? positionOf(from) : new THREE.Vector3(0, 2.6, 0);
    const b = to ? positionOf(to) : new THREE.Vector3(0, 2.6, 0);
    const mid = a.clone().lerp(b, 0.5);
    mid.y += 2.5 + a.distanceTo(b) * 0.15;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    const mat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 2.2 });
    const orb = new THREE.Mesh(geo.orb, mat);
    const light = new THREE.PointLight(color, 6, 4, 2);
    orb.add(light);
    scene.add(orb);
    const trail = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(curve.getPoints(48)),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.35 }),
    );
    scene.add(trail);
    effects.push({
      t: 0, dur: 1.6,
      update(t) {
        orb.position.copy(curve.getPoint(Math.min(t, 1)));
        trail.material.opacity = 0.35 * (1 - t);
      },
      done() {
        scene.remove(orb, trail);
        mat.dispose();
        trail.geometry.dispose();
        trail.material.dispose();
        const target = to && agents.get(to.toLowerCase());
        if (target) {
          effects.push({
            t: 0, dur: 0.6,
            update: (u) => target.robot.ring.scale.setScalar(1 + Math.sin(u * Math.PI) * 0.6),
            done: () => target.robot.ring.scale.setScalar(1),
          });
        }
      },
    });
  }

  // Picking.
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let downAt = null;
  renderer.domElement.addEventListener("pointerdown", (e) => (downAt = [e.clientX, e.clientY]));
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects([...agents.values()].map((a) => a.robot.group), true);
    let hit = hits[0]?.object;
    while (hit && !hit.userData.address) hit = hit.parent;
    onSelect(hit?.userData.address ?? null);
  });

  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);
  resize();

  const timer = new THREE.Timer();
  timer.connect(document);
  renderer.setAnimationLoop(() => {
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    const time = timer.getElapsed();
    core.rotation.y += dt * 0.6;
    core.position.y = 2.6 + (reduceMotion ? 0 : Math.sin(time * 1.4) * 0.12);
    for (const a of agents.values()) {
      const g = a.robot.group;
      g.position.lerp(a.target, 1 - Math.pow(0.02, dt));
      g.lookAt(0, 0, 0);
      if (!reduceMotion) {
        a.robot.parts.position.y = Math.sin(time * 2 + a.phase) * 0.05;
        a.robot.head.rotation.y = Math.sin(time * 0.7 + a.phase) * 0.4;
      }
    }
    for (let i = effects.length - 1; i >= 0; i--) {
      const fx = effects[i];
      fx.t += dt / fx.dur;
      fx.update(Math.min(fx.t, 1));
      if (fx.t >= 1) {
        fx.done();
        effects.splice(i, 1);
      }
    }
    if (focus.t < 1) {
      focus.t = Math.min(1, focus.t + dt * 1.5);
      controls.target.lerpVectors(focus.from, focus.to, 1 - Math.pow(1 - focus.t, 3));
    }
    controls.update();
    renderer.render(scene, camera);
    labels.render(scene, camera);
  });

  return { upsert, remove, select, payment, beam, colorsFor };
}
