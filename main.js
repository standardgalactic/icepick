import { parseIcepick } from "./parser.js";
import { buildWorld } from "./world.js";
import { renderTerminal } from "./render_terminal.js";
import { render2D } from "./render_2d.js";
import { renderFP, isWallFile } from "./render_fp.js";
import { handleVimInput } from "./vim.js";

console.log("MAIN.JS LOADED");

const canvas = document.getElementById("screen");
const ctx = canvas.getContext("2d");

// Offscreen render buffer capped for performance. Rays are cast into this
// smaller canvas then stretched to screen, so render cost is bounded
// regardless of display resolution (helps mobile / HiDPI).
const offscreen = document.createElement("canvas");
const octx = offscreen.getContext("2d");
const MAX_RENDER_W = 640;
const MAX_RENDER_H = 360;

resize();
window.addEventListener("resize", resize);

function resize() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  // single scale factor preserves the viewport's aspect ratio while capping
  // render cost; avoids vertical/horizontal stretch on portrait phones
  const scale = Math.min(
    1,
    canvas.width / MAX_RENDER_W,
    canvas.height / MAX_RENDER_H
  );
  offscreen.width = Math.max(1, MAX_RENDER_W * scale);
  offscreen.height = Math.max(1, MAX_RENDER_H * scale);
}

let lastTime = null;
let frameCount = 0;
let fps = 0;
let fpsTime = 0;

let state = {
  mode: "fp",
  world: null,
  currentNode: null,
  path: [],
  player: { x: 5, y: 5, angle: 0 },
  insideFile: null,
  geometry: { removedLines: new Set() },
  history: [],
  vim: { registers: {}, pending: null },
  spawned: [],
  debug: { fps: 0, rays: 0, dist: 0, wall: 0, fog: 0, dt: 16 },
  fileEdits: new Map(),
};

console.log("INITIAL MODE:", state.mode);

fetch("icepick_snapshot.txt")
  .then(r => r.text())
  .then(text => {
    console.log("SNAPSHOT LOADED:", text.length);
    const files = parseIcepick(text);
    state.world = buildWorld(files);
    state.currentNode = state.world;
    console.log("FILES FOUND:", state.currentNode.files);
    if (state.currentNode.files.length > 0) {
      enterFile(state.currentNode.files[0]);
    }
    loop();
  })
  .catch(err => {
    console.error("FAILED TO LOAD SNAPSHOT:", err);
  });

function loop(now) {
  const dt = lastTime ? now - lastTime : 16;
  lastTime = now;

  // FPS tracking
  frameCount++;
  fpsTime += dt;
  if (fpsTime >= 1000) {
    fps = Math.round((frameCount * 1000) / fpsTime);
    frameCount = 0;
    fpsTime = 0;
    state.debug.fps = fps;
  }
  state.debug.rays = 640; // offscreen render width
  state.debug.dt = dt; // expose to input handler (loop-local otherwise)

  updateHUD();
  updateMathHud();

  // clear offscreen buffer
  octx.fillStyle = "black";
  octx.fillRect(0, 0, offscreen.width, offscreen.height);

  if (state.mode === "terminal") {
    renderTerminal(octx, state);
  } else if (state.mode === "2d") {
    render2D(octx, state);
  } else {
    renderFP(octx, state);
    // capture last-ray distance for the math HUD
    state.debug.dist = state.player.x.toFixed(2);
    state.debug.wall = "-";
  }

  // stretch the capped buffer to the full screen (crisp via CSS)
  ctx.drawImage(offscreen, 0, 0, canvas.width, canvas.height);
  requestAnimationFrame(loop);
}

function updateHUD() {
  const modeEl = document.getElementById("mode");
  const pathEl = document.getElementById("path");

  if (modeEl) modeEl.textContent = "MODE: " + state.mode.toUpperCase();
  if (pathEl) pathEl.textContent = state.path.join(" / ");
}

function updateMathHud() {
  const els = {
    mMode: document.getElementById("mMode"),
    mFps: document.getElementById("mFps"),
    mX: document.getElementById("mX"),
    mY: document.getElementById("mY"),
    mA: document.getElementById("mA"),
    mFov: document.getElementById("mFov"),
    mDist: document.getElementById("mDist"),
    mRays: document.getElementById("mRays"),
    mWall: document.getElementById("mWall"),
    mFog: document.getElementById("mFog"),
  };
  const p = state.player;
  const fov = Math.PI / 3;
  const fog = Math.min(1, 5 / 14);
  if (els.mMode) els.mMode.textContent = state.mode;
  if (els.mFps) els.mFps.textContent = state.debug.fps + " fps";
  if (els.mX) els.mX.textContent = p.x.toFixed(2);
  if (els.mY) els.mY.textContent = p.y.toFixed(2);
  if (els.mA) els.mA.textContent = p.angle.toFixed(3) + " rad";
  if (els.mFov) els.mFov.textContent = fov.toFixed(3) + " rad";
  if (els.mDist) els.mDist.textContent = state.debug.dist;
  if (els.mRays) els.mRays.textContent = state.debug.rays;
  if (els.mWall) els.mWall.textContent = state.debug.wall;
  if (els.mFog) els.mFog.textContent = fog.toFixed(2);
}

window.addEventListener("keydown", e => {
  const p = state.player;

  if (e.key === "Tab") {
    e.preventDefault();
    if (state.mode === "fp") state.mode = "2d";
    else if (state.mode === "2d") state.mode = "terminal";
    else state.mode = "fp";
    return;
  }

  // direct mode jumps: 1 = fp, 2 = 2d, 3 = terminal
  if (e.key === "1") { state.mode = "fp"; return; }
  if (e.key === "2") { state.mode = "2d"; return; }
  if (e.key === "3") { state.mode = "terminal"; return; }

  // round-trip export: Ctrl/Cmd + S
  if ((e.ctrlKey || e.metaKey) && e.key === "s") {
    e.preventDefault();
    exportSnapshot();
    return;
  }

  if (state.mode === "fp") {
    const scale = state.debug.dt / 16; // delta-normalised (60 fps baseline)
    const move = 0.25 * scale;
    const turn = 0.1 * scale;

    if (e.key === "w") tryMove(p, +move);
    if (e.key === "s") tryMove(p, -move);
    if (e.key === "a") p.angle -= turn;
    if (e.key === "d") p.angle += turn;

    if (e.key === "Enter") {
      tryEnterObject();
      return;
    }

    if (e.key === "Backspace") {
      exitFile();
      return;
    }

    if (state.insideFile) {
      handleVimInput(e.key, state);
    }
  }
});

// ---------- pointer lock (desktop FPS look) ----------
canvas.addEventListener("click", () => {
  if (state.mode === "fp") {
    canvas.requestPointerLock().catch(() => {});
  }
});
document.addEventListener("pointerlockchange", () => {
  document.body.style.cursor = document.pointerLockElement === canvas ? "none" : "auto";
});
window.addEventListener("mousemove", e => {
  if (document.pointerLockElement === canvas && state.mode === "fp") {
    state.player.angle += e.movementX * 0.002;
  }
});

// ---------- touch input (mobile) ----------
// touchStart holds the ORIGINAL coordinates (never mutated) so touchend
// measures the full gesture, not just the segment since the last touchmove.
let touchStart = null;
let lastTouch = null; // mutated on touchmove for incremental look delta

function onTouchStart(e) {
  const t = e.touches[0];
  touchStart = { x: t.clientX, y: t.clientY, time: Date.now() };
  lastTouch = { x: t.clientX, y: t.clientY };
}
function onTouchMove(e) {
  if (!touchStart) return;
  e.preventDefault();
  const t = e.touches[0];
  const dx = t.clientX - lastTouch.x;
  state.player.angle += dx * 0.004;
  lastTouch.x = t.clientX;
  lastTouch.y = t.clientY;
}
function onTouchEnd(e) {
  if (!touchStart) return;
  const t = e.changedTouches[0];
  const elapsed = Date.now() - touchStart.time;
  const dx = Math.abs(t.clientX - touchStart.x);
  const dy = Math.abs(t.clientY - touchStart.y);
  // a quick tap = enter / interact (measured from initial coordinates)
  if (elapsed < 300 && dx < 25 && dy < 25 && state.mode === "fp") {
    tryEnterObject();
  }
  touchStart = null;
  lastTouch = null;
}

canvas.addEventListener("touchstart", onTouchStart, { passive: false });
canvas.addEventListener("touchmove", onTouchMove, { passive: false });
canvas.addEventListener("touchend", onTouchEnd, { passive: false });

// on-screen control buttons (mobile)
document.addEventListener("DOMContentLoaded", () => {
  const controls = document.getElementById("controls");
  const isTouch = "ontouchstart" in window || navigator.maxTouchPoints > 0;
  if (controls) controls.classList.toggle("hidden", !isTouch);

  const moveAmount = 0.3;
  document.querySelectorAll("#controls button[data-action='move']").forEach(btn => {
    const dir = btn.dataset.dir;
    const action = () => {
      const p = state.player;
      if (dir === "forward") tryMove(p, +moveAmount);
      if (dir === "back") tryMove(p, -moveAmount);
      if (dir === "left") p.angle -= 0.15;
      if (dir === "right") p.angle += 0.15;
    };
    btn.addEventListener("touchstart", e => { e.preventDefault(); action(); }, { passive: false });
    btn.addEventListener("click", action);
  });
  const enterBtn = document.querySelector("#controls button[data-action='enter']");
  if (enterBtn) {
    enterBtn.addEventListener("touchstart", e => { e.preventDefault(); tryEnterObject(); }, { passive: false });
    enterBtn.addEventListener("click", tryEnterObject);
  }
});

function tryMove(player, amount) {
  const nx = player.x + Math.cos(player.angle) * amount;
  const ny = player.y + Math.sin(player.angle) * amount;

  if (!isWall(nx, ny)) {
    player.x = nx;
    player.y = ny;
  }
}

// Unified collision: inside a file the player is bounded by the same corridor
// geometry the FP raycaster renders (indent = left wall, line length = right
// wall, removed lines = open space). Outside a file the grid pillars apply.
function isWall(x, y) {
  const node = state.currentNode;

  if (x < 0 || y < 0) return true;

  if (state.insideFile) {
    // shares geometry with the FP raycaster: indent = left wall,
    // line length = right wall, removed lines = open space
    return isWallFile(x, y, state.insideFile, state);
  }

  if (x > 10 || y > 10) return true;

  let i = 0;
  for (const dir in node.children) {
    const px = (i % 5) * 2 + 1;
    const py = Math.floor(i / 5) * 2 + 1;
    if (Math.hypot(x - px, y - py) < 0.4) return true;
    i++;
  }
  for (const file of node.files) {
    const px = (i % 5) * 2 + 1;
    const py = Math.floor(i / 5) * 2 + 1;
    if (Math.hypot(x - px, y - py) < 0.25) return true;
    i++;
  }
  return false;
}

function tryEnterObject() {
  const node = state.currentNode;
  const p = state.player;

  let i = 0;
  for (const name in node.children) {
    const px = (i % 5) * 2 + 1;
    const py = Math.floor(i / 5) * 2 + 1;
    if (Math.hypot(p.x - px, p.y - py) < 0.6) {
      state.currentNode = node.children[name];
      state.path.push(name);
      resetPlayer();
      return;
    }
    i++;
  }
  for (const file of node.files) {
    const px = (i % 5) * 2 + 1;
    const py = Math.floor(i / 5) * 2 + 1;
    if (Math.hypot(p.x - px, p.y - py) < 0.6) {
      enterFile(file);
      return;
    }
    i++;
  }
}

function enterFile(file) {
  console.log("ENTER FILE:", file.name);

  state.insideFile = file;
  state.spawned = [];
  state.history = []; // edits are per-file; don't leak undo across files

  // restore this file's prior edits (removed lines + pasted words) so
  // edits survive navigation between files (round-trip editing)
  const edits = state.fileEdits.get(file);
  if (edits) {
    state.geometry.removedLines = new Set(edits.removedLines);
    state.spawned = edits.spawned.map(o => ({ ...o }));
  } else {
    state.geometry.removedLines.clear();
  }

  state.currentNode = {
    children: {},
    files: file.content.map((line, i) => ({
      name: "line_" + i,
      content: [line]
    }))
  };

  state.path.push(file.name);
  resetPlayer();
}

function exitFile() {
  if (state.path.length === 0) return;

  // persist this file's edits before leaving, so they survive re-entry
  if (state.insideFile) {
    state.fileEdits.set(state.insideFile, {
      removedLines: new Set(state.geometry.removedLines),
      spawned: state.spawned.map(o => ({ ...o }))
    });
  }

  state.path.pop();

  let node = state.world;
  for (const p of state.path) {
    node = node.children?.[p] || node;
  }

  state.currentNode = node;
  state.insideFile = null;
  state.geometry.removedLines.clear();
  state.spawned = [];
  state.history = [];

  resetPlayer();
}

function resetPlayer() {
  state.player.x = 5;
  state.player.y = 5;
  state.player.angle = 0;
}

// ---------- round-trip editing ----------
// Collect every file node in the world tree (depth-first), tracking each
// file's relative path so the export preserves directory structure.
function collectFiles(node, prefix = "", out = []) {
  for (const file of node.files) out.push({ node, file, relPath: prefix + file.name });
  for (const name in node.children) {
    collectFiles(node.children[name], prefix + name + "/", out);
  }
  return out;
}

// Render the current world back into icepick snapshot format, applying the
// live edits (removed lines + spawned words) to the file currently inside.
function buildSnapshotText() {
  const lines = [];
  lines.push("===== ICEPICK SNAPSHOT =====");
  lines.push("Generated: " + new Date().toString());
  lines.push("Root: (live edit)");
  lines.push("");
  lines.push("===== DIRECTORY TREE =====");

  // tree (mirrors icepick.sh shape)
  function tree(node, prefix) {
    let entries = [];
    for (const name in node.children) entries.push({ name, type: "dir" });
    for (const file of node.files) entries.push({ name: file.name, type: "file" });
    entries.forEach((e, idx) => {
      const last = idx === entries.length - 1;
      lines.push(prefix + (last ? "└── " : "├── ") + e.name);
      if (e.type === "dir") {
        const child = node.children[e.name];
        tree(child, prefix + (last ? "    " : "│   "));
      }
    });
  }
  tree(state.world, "");
  lines.push("0 directories, " + collectFiles(state.world).length + " files");
  lines.push("");
  lines.push("===== FILE CONTENTS =====");

  for (const { node, file, relPath } of collectFiles(state.world)) {
    lines.push("");
    lines.push("----- FILE: " + relPath + " -----");

    const content = file.content || [];
    const removed = state.insideFile === file ? state.geometry.removedLines : new Set();
    const spawned = state.insideFile === file ? state.spawned : [];

    for (let i = 0; i < content.length; i++) {
      if (removed.has(i)) continue; // demolished line
      let line = content[i];
      // append any words pasted onto this line
      const words = spawned.filter(o => o.line === i).map(o => o.word);
      if (words.length) line = line + " " + words.join(" ");
      lines.push(line);
    }
    lines.push("----- END FILE: " + relPath + " -----");
  }

  lines.push("");
  lines.push("===== END SNAPSHOT =====");
  return lines.join("\n");
}

function exportSnapshot() {
  const text = buildSnapshotText();
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "icepick_edited_snapshot.txt";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  console.log("SNAPSHOT EXPORTED:", text.length, "bytes");
}
