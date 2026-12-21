import { parseIcepick } from "./parser.js";
import { buildWorld } from "./world.js";
import { renderTerminal } from "./render_terminal.js";
import { render2D } from "./render_2d.js";
import { renderFP, isWallFile } from "./render_fp.js";
import { handleVimInput } from "./vim.js";

// peterlodri-sec quantSignature: 2026-12-21T17:08:13-05:00 [after bella potty ^^]
// cavecrew review + ultra optimize + evolve icepick 3D engine

console.log("MAIN.JS LOADED");

const canvas = document.getElementById("screen");
const ctx = canvas.getContext("2d", { alpha: false });

// Offscreen render buffer — capped for performance, aspect-preserving.
const offscreen = document.createElement("canvas");
const octx = offscreen.getContext("2d", { alpha: false });
const MAX_RENDER_W = 640;
const MAX_RENDER_H = 360;

// adaptive resolution: lower render scale when FPS drops
let renderScale = 1;
let lowFpsFrames = 0;
let highFpsFrames = 0;

resize();
window.addEventListener("resize", resize);

function resize() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  const base = Math.min(
    1,
    canvas.width / MAX_RENDER_W,
    canvas.height / MAX_RENDER_H
  );
  const s = Math.max(0.25, Math.min(1, base * renderScale));
  offscreen.width = Math.max(1, MAX_RENDER_W * s);
  offscreen.height = Math.max(1, MAX_RENDER_H * s);
}

let lastTime = null;
let frameCount = 0;
let fps = 0;
let fpsTime = 0;

// cached DOM refs (queried once, not every frame)
const els = {};
function cacheEls() {
  const ids = ["mode","path","mMode","mFps","mX","mY","mA","mFov","mDist","mRays","mWall","mFog"];
  for (const id of ids) els[id] = document.getElementById(id);
}
cacheEls();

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
  _trail: [],        // player path ghost trail
  _trailMax: 120,
  _fpGrid: null,     // cached spatial grid
  _fpGridNode: null, // node the grid was built for
  _lastNode: null,
};

// wire up vim :w export
state.vim.onExport = exportSnapshot;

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

  // FPS tracking + adaptive resolution
  frameCount++;
  fpsTime += dt;
  if (fpsTime >= 1000) {
    fps = Math.round((frameCount * 1000) / fpsTime);
    frameCount = 0;
    fpsTime = 0;
    state.debug.fps = fps;
    // adaptive: step down scale if FPS < 45 for 3 seconds, step up if > 58
    if (fps < 45) { lowFpsFrames++; highFpsFrames = 0; }
    else if (fps > 58) { highFpsFrames++; lowFpsFrames = 0; }
    else { lowFpsFrames = 0; highFpsFrames = 0; }
    if (lowFpsFrames >= 3 && renderScale > 0.4) {
      renderScale -= 0.15; lowFpsFrames = 0; resize();
    } else if (highFpsFrames >= 6 && renderScale < 1) {
      renderScale = Math.min(1, renderScale + 0.15); highFpsFrames = 0; resize();
    }
  }
  state.debug.rays = offscreen.width;
  state.debug.dt = dt;

  updateHUD();
  updateMathHud();

  // record trail ghost
  const p = state.player;
  const t = state._trail;
  t.push({ x: p.x, y: p.y, a: p.angle });
  if (t.length > state._trailMax) t.shift();

  // clear offscreen buffer
  octx.fillStyle = "black";
  octx.fillRect(0, 0, offscreen.width, offscreen.height);

  if (state.mode === "terminal") {
    renderTerminal(octx, state);
  } else if (state.mode === "2d") {
    render2D(octx, state);
  } else {
    renderFP(octx, state);
    // minimap / trail overlay (top-down) in corner
    drawMinimap(octx, state);
  }

  // stretch the capped buffer to the full screen (crisp via CSS)
  ctx.drawImage(offscreen, 0, 0, canvas.width, canvas.height);
  requestAnimationFrame(loop);
}

function updateHUD() {
  const modeEl = els.mode;
  const pathEl = els.path;
  let modeText = state.mode.toUpperCase();
  if (state.vim.visual) modeText += " [VISUAL]";
  if (modeEl) modeEl.textContent = "MODE: " + modeText;
  if (pathEl) pathEl.textContent = state.path.join(" / ");
}

function updateMathHud() {
  const p = state.player;
  const fov = FOV;
  const fog = Math.min(1, 5 / 14);
  const d = els;
  if (d.mMode) d.mMode.textContent = state.mode;
  if (d.mFps) d.mFps.textContent = state.debug.fps + " fps";
  if (d.mX) d.mX.textContent = p.x.toFixed(2);
  if (d.mY) d.mY.textContent = p.y.toFixed(2);
  if (d.mA) d.mA.textContent = p.angle.toFixed(3) + " rad";
  if (d.mFov) d.mFov.textContent = fov.toFixed(3) + " rad";
  if (d.mDist) d.mDist.textContent = state.debug.dist;
  if (d.mRays) d.mRays.textContent = state.debug.rays;
  if (d.mWall) d.mWall.textContent = state.debug.wall;
  if (d.mFog) d.mFog.textContent = fog.toFixed(2);
}

// ---------- minimap + trail (top-down overlay) -----------------------------

function drawMinimap(ctx, state) {
  const { currentNode, player, insideFile, path, geometry } = state;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const mw = Math.min(W, H) * 0.22;
  const mx = W - mw - 10;
  const my = 10;

  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(mx, my, mw, mw);
  ctx.strokeStyle = "rgba(0,255,136,0.35)";
  ctx.lineWidth = 1;
  ctx.strokeRect(mx, my, mw, mw);

  const playerDot = (px, py) => {
    ctx.fillStyle = "#00ff88";
    ctx.beginPath();
    ctx.arc(px, py, 2.5, 0, Math.PI * 2);
    ctx.fill();
  };

  if (insideFile) {
    // top-down view of file corridors: x = line width, y = line index
    const content = insideFile.content;
    const n = content.length;
    const scaleX = mw / 22;  // corridor max ~20 wide
    const scaleY = mw / Math.max(n, 1);
    for (let i = 0; i < n; i++) {
      if (geometry.removedLines.has(i)) continue;
      const line = content[i] || "";
      const indent = (line.match(/^\s*/) || [""])[0].length * 0.1;
      const maxW = 5 + line.length * 0.05;
      ctx.fillStyle = "rgba(0,255,136,0.25)";
      ctx.fillRect(mx + indent * scaleX, my + i * scaleY, (maxW - indent) * scaleX, scaleY * 0.85);
    }
    // player
    const px = mx + player.x * scaleX;
    const py = my + player.y * scaleY;
    if (px >= mx && px <= mx + mw && py >= my && py <= my + mw) playerDot(px, py);
  } else {
    // grid pillars
    const cols = 5;
    const cellW = mw / cols;
    const cellH = mw / cols;
    let i = 0;
    for (const name in currentNode.children) {
      const gx = (i % cols) * cellW;
      const gy = Math.floor(i / cols) * cellH;
      ctx.fillStyle = "#ffaa00";
      ctx.fillRect(mx + gx + 4, my + gy + 4, cellW - 8, cellH - 8);
      i++;
    }
    for (const file of currentNode.files) {
      const gx = (i % cols) * cellW;
      const gy = Math.floor(i / cols) * cellH;
      ctx.fillStyle = "#00ff88";
      ctx.fillRect(mx + gx + 4, my + gy + 4, cellW - 8, cellH - 8);
      i++;
    }
    // player
    const px = mx + (player.x / 10) * mw;
    const py = my + (player.y / 10) * mw;
    if (px >= mx && px <= mx + mw && py >= my && py <= my + mw) playerDot(px, py);
  }

  // trail ghost
  const t = state._trail;
  if (t.length > 1) {
    ctx.strokeStyle = "rgba(0,255,136,0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let first = true;
    for (let k = 0; k < t.length; k++) {
      const tp = t[k];
      let gx, gy;
      if (insideFile) {
        gx = mx + tp.x * (mw / 22);
        gy = my + tp.y * (mw / Math.max(insideFile.content.length, 1));
      } else {
        gx = mx + (tp.x / 10) * mw;
        gy = my + (tp.y / 10) * mw;
      }
      if (first) { ctx.moveTo(gx, gy); first = false; }
      else ctx.lineTo(gx, gy);
    }
    ctx.stroke();
  }

  ctx.restore();
}

// ---------- input -----------------------------------------------------------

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

// ---------- pointer lock (desktop FPS look) --------------------------------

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
    state.player.angle += e.movementX * 0.002 * (state.debug.dt / 16);
  }
});

// ---------- touch input (mobile) ------------------------------------------

let touchStart = null;
let lastTouch = null;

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
  state.player.angle += dx * 0.004 * (state.debug.dt / 16);
  lastTouch.x = t.clientX;
  lastTouch.y = t.clientY;
}
function onTouchEnd(e) {
  if (!touchStart) return;
  const t = e.changedTouches[0];
  const elapsed = Date.now() - touchStart.time;
  const dx = Math.abs(t.clientX - touchStart.x);
  const dy = Math.abs(t.clientY - touchStart.y);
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

// ---------- unified collision ----------------------------------------------

function isWall(x, y) {
  const node = state.currentNode;
  if (x < 0 || y < 0) return true;

  if (state.insideFile) {
    return isWallFile(x, y, state.insideFile, state);
  }

  if (x > 10 || y > 10) return true;

  let i = 0;
  for (const dir in node.children) {
    const px = (i % 5) * 2 + 1;
    const py = Math.floor(i / 5) * 2 + 1;
    const dx = x - px, dy = y - py;
    if (dx * dx + dy * dy < 0.16) return true;
    i++;
  }
  for (const file of node.files) {
    const px = (i % 5) * 2 + 1;
    const py = Math.floor(i / 5) * 2 + 1;
    const dx = x - px, dy = y - py;
    if (dx * dx + dy * dy < 0.0625) return true;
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
    const dx = p.x - px, dy = p.y - py;
    if (dx * dx + dy * dy < 0.36) {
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
    const dx = p.x - px, dy = p.y - py;
    if (dx * dx + dy * dy < 0.36) {
      enterFile(file);
      return;
    }
    i++;
  }
}

function enterFile(file) {
  state.insideFile = file;
  state.spawned = [];
  state.history = []; // edits are per-file; don't leak undo across files

  // restore this file's prior edits (removed lines + pasted words)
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

  // persist this file's edits before leaving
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

// ---------- round-trip editing ---------------------------------------------

function collectFiles(node, prefix = "", out = []) {
  for (const file of node.files) out.push({ node, file, relPath: prefix + file.name });
  for (const name in node.children) {
    collectFiles(node.children[name], prefix + name + "/", out);
  }
  return out;
}

function buildSnapshotText() {
  const lines = [];
  lines.push("===== ICEPICK SNAPSHOT =====");
  lines.push("Generated: " + new Date().toString());
  lines.push("Root: (live edit)");
  lines.push("");
  lines.push("===== DIRECTORY TREE =====");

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

  const collected = collectFiles(state.world);
  for (const { node, file, relPath } of collected) {
    lines.push("");
    lines.push("----- FILE: " + relPath + " -----");

    const content = file.content || [];
    // use live edits if this is the inside file, else persisted edits from fileEdits
    let removed;
    let spawned;
    if (state.insideFile === file) {
      removed = state.geometry.removedLines;
      spawned = state.spawned;
    } else {
      const pe = state.fileEdits.get(file);
      removed = pe ? pe.removedLines : new Set();
      spawned = pe ? pe.spawned : [];
    }

    for (let i = 0; i < content.length; i++) {
      if (removed.has(i)) continue;
      let line = content[i];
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
