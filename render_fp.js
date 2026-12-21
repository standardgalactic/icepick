// render_fp.js — first-person raycaster (ultra-optimized)
//
// peterlodri-sec quantSignature: 2026-12-21T17:08:13-05:00 [after bella potty ^^]
// cavecrew review + ultra optimize + evolve icepick 3D engine
//
// DDA (Digital Differential Analyzer) raycasting: steps cell-to-cell instead
// of fixed-step marching. Wall-side detection enables per-side shading;
// distance fog gives depth cueing; spawned words render as billboard sprites.
// Per-row corridor geometry is precomputed; the outside-world spatial grid is
// cached and invalidated only when the node changes.

// ---- precomputed constants -------------------------------------------------
const FOV = Math.PI / 3;
const TAN_HALF_FOV = Math.tan(FOV / 2);
const INV_TAN_HALF_FOV = 1 / TAN_HALF_FOV;

// ---- corridor geometry cache (per file) -----------------------------------
// Maps file object -> { indent: Float32Array, maxWidth: Float32Array }
const corridorCache = new WeakMap();

function getCorridors(file) {
  let c = corridorCache.get(file);
  if (!c) {
    const n = file.content.length;
    const indent = new Float32Array(n);
    const maxWidth = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const line = file.content[i] || "";
      const m = line.match(/^\s*/);
      indent[i] = (m ? m[0].length : 0) * 0.1;
      maxWidth[i] = 5 + line.length * 0.05;
    }
    c = { indent, maxWidth };
    corridorCache.set(file, c);
  }
  return c;
}

// ---- main render -----------------------------------------------------------

export function renderFP(ctx, state) {
  const { currentNode, player, insideFile, geometry, spawned } = state;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;

  // clear
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, W, H);

  const maxDist = insideFile ? 30 : 20;
  const removed = geometry.removedLines;

  // ceiling / floor gradient bands
  ctx.fillStyle = "rgb(10,12,14)";
  ctx.fillRect(0, 0, W, H >> 1);
  ctx.fillStyle = "rgb(20,24,28)";
  ctx.fillRect(0, H >> 1, W, H - (H >> 1));

  // precompute player basis
  const cosA = Math.cos(player.angle);
  const sinA = Math.sin(player.angle);

  // spatial grid for outside world (cached, invalidated on node change)
  let grid = null;
  if (!insideFile) {
    if (state._fpGridNode !== currentNode) {
      state._fpGrid = buildSpatialGrid(currentNode);
      state._fpGridNode = currentNode;
    }
    grid = state._fpGrid;
  }

  // per-column wall data (for sprite z-buffer)
  const walls = state._fpWalls || new Array(W);
  state._fpWalls = walls;

  let nearest = maxDist;

  for (let x = 0; x < W; x++) {
    const rayAngle = player.angle - FOV / 2 + (x / W) * FOV;
    const dirX = Math.cos(rayAngle);
    const dirY = Math.sin(rayAngle);

    let hit;
    if (insideFile) {
      hit = castRayFileDDA(player, dirX, dirY, insideFile, state, maxDist);
    } else {
      hit = castRayWorldDDA(player, dirX, dirY, grid, maxDist);
    }

    // fisheye correction -> perpendicular distance
    const cosDiff = Math.cos(rayAngle - player.angle);
    const perpDist = Math.max(hit.dist * cosDiff, 0.0001);
    if (perpDist < nearest) nearest = perpDist;

    walls[x] = { dist: perpDist, side: hit.side };

    // wall height
    const wallHeight = Math.min(H, H / perpDist);
    const top = (H - wallHeight) >> 1;

    // shading: side + distance
    const sideShade = hit.side === 0 ? 1 : 0.65;
    const shade = Math.max(0, 255 - perpDist * 45) * sideShade;

    // distance fog toward background
    const fog = Math.min(1, perpDist / 14);
    const r = Math.max(0, (perpDist - 4) * 32) * (1 - fog) + 10 * fog;
    const g = shade * (1 - fog) + 12 * fog;
    const b = (shade * 0.22) * (1 - fog) + 14 * fog;

    ctx.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
    ctx.fillRect(x, top, 1, wallHeight);
  }

  // expose nearest wall distance to the math HUD
  state.debug.dist = nearest.toFixed(2);

  // sprites: spawned words as billboards
  drawSprites(ctx, state, walls, player, cosA, sinA, W, H);

  // overlay text geometry if inside file
  if (insideFile) {
    drawFileText(ctx, state);
  }
}

// ---- spatial grid (outside world) ------------------------------------------

function buildSpatialGrid(node) {
  const cellSize = 1;
  const grid = new Map();
  const add = (px, py, r) => {
    const key = (Math.floor(px / cellSize) << 16) | (Math.floor(py / cellSize) & 0xffff);
    let arr = grid.get(key);
    if (!arr) { arr = []; grid.set(key, arr); }
    arr.push({ px, py, r });
  };
  let i = 0;
  for (const name in node.children) {
    add((i % 5) * 2 + 1, Math.floor(i / 5) * 2 + 1, 0.4);
    i++;
  }
  for (const file of node.files) {
    add((i % 5) * 2 + 1, Math.floor(i / 5) * 2 + 1, 0.25);
    i++;
  }
  return grid;
}

function cellEntities(grid, cx, cy, out) {
  const key = (cx << 16) | (cy & 0xffff);
  const arr = grid.get(key);
  if (arr) for (const e of arr) out.push(e);
  const s = cellEntities;
  // neighbours so radius-0.4 pillar straddling cells is found
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const a = grid.get(((cx + dx) << 16) | ((cy + dy) & 0xffff));
      if (a) for (const e of a) out.push(e);
    }
  }
}

// ---- world raycast (outside file) — DDA through spatial grid ---------------

export function castRayWorldDDA(player, dirX, dirY, grid, maxDist) {
  let mapX = player.x | 0;
  let mapY = player.y | 0;

  const deltaDistX = Math.abs(1 / dirX);
  const deltaDistY = Math.abs(1 / dirY);

  let sideDistX, sideDistY;
  let stepX, stepY;
  if (dirX < 0) { stepX = -1; sideDistX = (player.x - mapX) * deltaDistX; }
  else { stepX = 1; sideDistX = (mapX + 1.0 - player.x) * deltaDistX; }
  if (dirY < 0) { stepY = -1; sideDistY = (player.y - mapY) * deltaDistY; }
  else { stepY = 1; sideDistY = (mapY + 1.0 - player.y) * deltaDistY; }

  let hit = false;
  let side = 0;
  let perpDist = 0;
  const buf = [];
  let steps = 0;

  while (!hit && steps++ < 400) {
    if (sideDistX < sideDistY) {
      perpDist = sideDistX;
      sideDistX += deltaDistX;
      mapX += stepX;
      side = 0;
    } else {
      perpDist = sideDistY;
      sideDistY += deltaDistY;
      mapY += stepY;
      side = 1;
    }
    if (perpDist > maxDist) break;

    if (mapX < 0 || mapX > 10 || mapY < 0 || mapY > 10) { hit = true; break; }

    buf.length = 0;
    cellEntities(grid, mapX, mapY, buf);
    const rx = player.x + dirX * perpDist;
    const ry = player.y + dirY * perpDist;
    for (let e = 0; e < buf.length; e++) {
      const ent = buf[e];
      const dx = rx - ent.px;
      const dy = ry - ent.py;
      if (dx * dx + dy * dy < ent.r * ent.r) { hit = true; break; }
    }
  }

  return { dist: hit ? perpDist : maxDist, side };
}

// ---- file raycast (inside file) — row-by-row DDA through corridor ----------

export function castRayFileDDA(player, dirX, dirY, file, state, maxDist) {
  const removed = state.geometry.removedLines;
  const content = file.content;
  const { indent, maxWidth } = getCorridors(file);
  const n = content.length;

  let dist = 0;
  let row = player.y | 0;

  const stepY = dirY > 0 ? 1 : dirY < 0 ? -1 : 0;
  let tMaxY;
  if (stepY > 0) tMaxY = ((row + 1) - player.y) / dirY;
  else if (stepY < 0) tMaxY = (player.y - row) / (-dirY);
  else tMaxY = Infinity;
  const tDeltaY = stepY === 0 ? Infinity : 1 / Math.abs(dirY);

  let hitDist = maxDist;
  let side = 1;
  let steps = 0;

  while (steps++ < 400 && dist < maxDist) {
    if (tMaxY === Infinity) {
      // horizontal ray: march along current row corridor
      if (row >= 0 && row < n && !removed.has(row)) {
        const il = indent[row];
        const mw = maxWidth[row];
        // already outside the corridor -> immediate hit
        if (player.x < il || player.x > mw) { hitDist = 0; side = 0; break; }
        if (dirX > 0) {
          hitDist = mw - player.x;
          if (hitDist > 0 && hitDist < maxDist) { side = 0; }
          else hitDist = maxDist;
        } else if (dirX < 0) {
          hitDist = player.x - il;
          if (hitDist > 0 && hitDist < maxDist) { side = 0; }
          else hitDist = maxDist;
        } else {
          hitDist = maxDist;
        }
      } else {
        hitDist = 0;
      }
      break;
    }

    const nextDist = dist + tMaxY;
    if (nextDist > maxDist) break;

    const nextRow = row + stepY;
    const nextX = player.x + dirX * nextDist;

    // horizontal wall: leaving the file vertically
    if (nextRow < 0 || nextRow >= n) {
      hitDist = nextDist; side = 1;
      break;
    }

    // vertical wall: ray leaves this row's corridor
    if (!removed.has(row)) {
      const il = indent[row];
      const mw = maxWidth[row];
      const curX = player.x + dirX * dist;
      if (nextX < il || nextX > mw || curX < il || curX > mw) {
        let targetX;
        if (nextX < il) targetX = il;
        else if (nextX > mw) targetX = mw;
        else targetX = curX;
        const frac = (targetX - curX) / (nextX - curX);
        hitDist = dist + frac * tMaxY;
        side = 0;
        break;
      }
    }

    // next row rejects us at its entry point
    if (!removed.has(nextRow)) {
      const il = indent[nextRow];
      const mw = maxWidth[nextRow];
      if (nextX < il || nextX > mw) {
        hitDist = nextDist; side = 1;
        break;
      }
    }

    dist = nextDist;
    row = nextRow;
    tMaxY = tDeltaY;
  }

  return { dist: Math.max(hitDist, 0.0001), side };
}

export function isWallFile(x, y, file, state) {
  if (x < 0 || x > 20) return true;
  const lineIndex = y | 0;
  if (state.geometry.removedLines.has(lineIndex)) return false;
  const content = file.content;
  if (lineIndex < 0 || lineIndex >= content.length) return true;
  const { indent, maxWidth } = getCorridors(file);
  if (x < indent[lineIndex]) return true;
  if (x > maxWidth[lineIndex]) return true;
  return false;
}

// ---- sprites — spawned words as billboards ---------------------------------

function drawSprites(ctx, state, walls, player, cosA, sinA, W, H) {
  const { insideFile, spawned } = state;
  if (!insideFile || !spawned.length) return;

  const tanHalf = TAN_HALF_FOV;

  // build + sort back-to-front (painter's algorithm), reuse array
  const sprites = state._fpSprites || [];
  sprites.length = 0;
  for (let s = 0; s < spawned.length; s++) {
    const o = spawned[s];
    sprites.push({ x: o.offset, y: o.line, word: o.word, d: 0 });
  }
  for (let s = 0; s < sprites.length; s++) {
    const sp = sprites[s];
    const dx = sp.x - player.x;
    const dy = sp.y - player.y;
    sp.d = dx * dx + dy * dy;
  }
  sprites.sort((a, b) => b.d - a.d);

  ctx.font = "bold 14px monospace";
  ctx.textBaseline = "middle";

  for (let s = 0; s < sprites.length; s++) {
    const sp = sprites[s];
    const dx = sp.x - player.x;
    const dy = sp.y - player.y;

    // camera space (inverse rotation by player angle)
    const cameraX = cosA * dx + sinA * dy;
    const cameraY = -sinA * dx + cosA * dy;

    if (cameraY <= 0.2) continue;

    const screenX = (W / 2) * (1 + cameraX / cameraY * INV_TAN_HALF_FOV);
    const scale = H / cameraY;
    const height = Math.max(16, scale * 0.9);
    const width = height * 0.6;

    // z-buffer: hide behind walls (compare perpDist consistently)
    const col = ((screenX / W) * W) | 0;
    if (col < 0 || col >= W) continue;
    if (walls[col].dist < cameraY * 0.9) continue;

    const alpha = Math.max(0, 1 - cameraY / 16);
    const top = (H - height) >> 1;

    ctx.fillStyle = `rgba(255,255,255,${alpha})`;
    ctx.fillText(sp.word, screenX - width / 2, top + height / 2);
  }
  state._fpSprites = sprites;
}

// ---- text rendering --------------------------------------------------------

function drawFileText(ctx, state) {
  const { player, insideFile } = state;
  const removed = state.geometry.removedLines;

  ctx.font = "14px monospace";

  const cx = 2 - player.x;
  for (let i = 0; i < insideFile.content.length; i++) {
    if (removed.has(i)) continue;

    const line = insideFile.content[i];
    const dy = i - player.y;
    const d2 = cx * cx + dy * dy;
    const dist = Math.sqrt(d2);

    if (dist < 0.5 || dist > 20) continue;

    const scale = 200 / dist;
    const screenX = ctx.canvas.width / 2 + (cx / dist) * scale * 2;
    const screenY = ctx.canvas.height / 2 - (dy / dist) * scale * 0.5;

    const alpha = Math.max(0, 1 - dist / 20);
    let r = 0, g = 255, b = 120;
    if (dist > 5 && dist < 10) { r = 180; g = 200; b = 60; }
    if (dist > 12) { r = 200; g = 50; b = 50; }

    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.globalAlpha = alpha;
    ctx.fillText(line.slice(0, 120), screenX, screenY);
  }
  ctx.globalAlpha = 1;
}
