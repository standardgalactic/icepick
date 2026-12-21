// render_fp.js — first-person raycaster
//
// DDA (Digital Differential Analyzer) raycasting: steps cell-to-cell instead
// of fixed-step marching, cutting per-ray iterations by ~20x inside files and
// culling empty space outside files. Wall-side detection enables per-side
// shading; distance fog gives depth cueing; spawned words render as billboard
// sprites.

export function renderFP(ctx, state) {
  const { currentNode, player, insideFile, geometry, spawned } = state;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;

  // clear
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, W, H);

  const fov = Math.PI / 3;
  const rays = W; // one ray per offscreen column
  const maxDist = insideFile ? 30 : 20;
  const removed = geometry.removedLines;

  // ceiling / floor gradient bands
  ctx.fillStyle = "rgb(10,12,14)";
  ctx.fillRect(0, 0, W, H / 2);
  ctx.fillStyle = "rgb(20,24,28)";
  ctx.fillRect(0, H / 2, W, H / 2);

  // precompute player basis
  const cosA = Math.cos(player.angle);
  const sinA = Math.sin(player.angle);

  // spatial grid for outside world (lazy, rebuilt when node changes)
  let grid = null;
  if (!insideFile) grid = buildSpatialGrid(currentNode);

  // per-column wall data (for sprite z-sorting later)
  const walls = new Array(rays);

  // track nearest wall hit for the math HUD
  let nearest = maxDist;

  for (let x = 0; x < rays; x++) {
    const rayAngle =
      player.angle - fov / 2 + (x / rays) * fov;
    const dirX = Math.cos(rayAngle);
    const dirY = Math.sin(rayAngle);

    let hit;
    if (insideFile) {
      hit = castRayFileDDA(player, rayAngle, dirX, dirY, insideFile, state, maxDist);
    } else {
      hit = castRayWorldDDA(player, rayAngle, dirX, dirY, grid, maxDist);
    }

    // fisheye correction -> perpendicular distance
    const cosDiff = Math.cos(rayAngle - player.angle);
    const perpDist = Math.max(hit.dist * cosDiff, 0.0001);
    if (perpDist < nearest) nearest = perpDist;

    walls[x] = { dist: perpDist, side: hit.side };

    // wall height
    const wallHeight = Math.min(H, H / perpDist);
    const top = (H - wallHeight) / 2;

    // === shading: side + distance ===
    let sideShade = hit.side === 0 ? 1 : 0.65; // vertical walls brighter
    let shade = Math.max(0, 255 - perpDist * 45) * sideShade;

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

  // === sprites: spawned words as billboards ===
  drawSprites(ctx, state, walls, player, cosA, sinA, fov, rays);

  // === overlay text geometry if inside file ===
  if (insideFile) {
    drawFileText(ctx, state);
  }
}

// ---------------------------------------------------------------------------
// SPATIAL GRID (outside world)
// ---------------------------------------------------------------------------

function buildSpatialGrid(node) {
  const cellSize = 1;
  const grid = new Map(); // "cx,cy" -> [{px,py,r}]
  const add = (px, py, r) => {
    const key = Math.floor(px / cellSize) + "," + Math.floor(py / cellSize);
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
  const key = cx + "," + cy;
  const arr = grid.get(key);
  if (arr) for (const e of arr) out.push(e);
  // also check neighbours so a radius-0.4 pillar straddling cells is found
  for (const dk of ["-1,0","1,0","0,-1","0,1","-1,-1","-1,1","1,-1","1,1"]) {
    const [dx, dy] = dk.split(",").map(Number);
    const a = grid.get((cx + dx) + "," + (cy + dy));
    if (a) for (const e of a) out.push(e);
  }
}

// ---------------------------------------------------------------------------
// WORLD RAYCAST (outside file) — DDA through spatial grid
// ---------------------------------------------------------------------------

export function castRayWorldDDA(player, angle, dirX, dirY, grid, maxDist) {
  let mapX = Math.floor(player.x);
  let mapY = Math.floor(player.y);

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

    // bounds
    if (mapX < 0 || mapX > 10 || mapY < 0 || mapY > 10) { hit = true; break; }

    buf.length = 0;
    cellEntities(grid, mapX, mapY, buf);
    const rx = player.x + dirX * perpDist;
    const ry = player.y + dirY * perpDist;
    for (const e of buf) {
      if (Math.hypot(rx - e.px, ry - e.py) < e.r) { hit = true; break; }
    }
  }

  return { dist: hit ? perpDist : maxDist, side };
}

// ---------------------------------------------------------------------------
// FILE RAYCAST (inside file) — row-by-row DDA through corridor geometry
//
// Each row i is a horizontal strip y in [i, i+1] with a walkable corridor
// x in [indent(i), maxWidth(i)]. Rows outside the file are solid walls.
// Removed lines are open space.
// ---------------------------------------------------------------------------

export function castRayFileDDA(player, angle, dirX, dirY, file, state, maxDist) {
  const removed = state.geometry.removedLines;
  const content = file.content;

  let dist = 0;
  let row = Math.floor(player.y);

  const stepY = dirY > 0 ? 1 : dirY < 0 ? -1 : 0;
  let tMaxY;
  if (stepY > 0) tMaxY = (Math.floor(player.y) + 1 - player.y) / dirY;
  else if (stepY < 0) tMaxY = (player.y - Math.floor(player.y)) / (-dirY);
  else tMaxY = Infinity;
  const tDeltaY = stepY === 0 ? Infinity : 1 / Math.abs(dirY);

  let hit = false;
  let hitDist = maxDist;
  let side = 1;
  let steps = 0;

  while (!hit && steps++ < 400 && dist < maxDist) {
    if (tMaxY === Infinity) {
      // horizontal ray: check current row corridor only
      if (row >= 0 && row < content.length && !removed.has(row)) {
        const line = content[row] || "";
        const indent = (line.match(/^\s*/) || [""])[0].length * 0.1;
        const maxWidth = 5 + line.length * 0.05;
        const x = player.x + dirX * dist;
        if (x < indent || x > maxWidth) { hit = true; hitDist = dist; side = 0; }
      } else {
        hit = true; hitDist = dist; side = 1;
      }
      break;
    }

    const nextDist = dist + tMaxY;
    if (nextDist > maxDist) break;

    const nextRow = row + stepY;
    const nextX = player.x + dirX * nextDist;

    // horizontal wall: leaving the file vertically
    if (nextRow < 0 || nextRow >= content.length) {
      hit = true; hitDist = nextDist; side = 1;
      break;
    }

    // vertical wall: ray leaves this row's corridor
    if (!removed.has(row)) {
      const line = content[row] || "";
      const indent = (line.match(/^\s*/) || [""])[0].length * 0.1;
      const maxWidth = 5 + line.length * 0.05;
      const curX = player.x + dirX * dist;
      if (nextX < indent || nextX > maxWidth || curX < indent || curX > maxWidth) {
        let targetX;
        if (nextX < indent) targetX = indent;
        else if (nextX > maxWidth) targetX = maxWidth;
        else targetX = curX;
        const frac = (targetX - curX) / (nextX - curX);
        hitDist = dist + frac * tMaxY;
        hit = true; side = 0;
        break;
      }
    }

    // next row rejects us at its entry point
    if (!removed.has(nextRow)) {
      const line = content[nextRow] || "";
      const indent = (line.match(/^\s*/) || [""])[0].length * 0.1;
      const maxWidth = 5 + line.length * 0.05;
      if (nextX < indent || nextX > maxWidth) {
        hit = true; hitDist = nextDist; side = 1;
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
  // corridor bounds
  if (x < 0 || x > 20) return true;

  const lineIndex = Math.floor(y);

  // ===== DELETION EFFECT =====
  if (state.geometry.removedLines.has(lineIndex)) {
    return false; // deleted = open space
  }

  if (lineIndex < 0 || lineIndex >= file.content.length) {
    return true;
  }

  const line = file.content[lineIndex] || "";

  const indent = (line.match(/^\s*/) || [""])[0].length * 0.1;

  if (x < indent) return true;

  const maxWidth = 5 + line.length * 0.05;

  if (x > maxWidth) return true;

  return false;
}

// ---------------------------------------------------------------------------
// SPRITES — spawned words rendered as billboards
// ---------------------------------------------------------------------------

function drawSprites(ctx, state, walls, player, cosA, sinA, fov, rays) {
  const { insideFile, spawned } = state;
  if (!insideFile || !spawned.length) return;

  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const invDet = 1 / (cosA * 0 - (-sinA) * 0); // not used; keep simple

  const sprites = spawned.map(s => ({
    x: s.offset,
    y: s.line,
    word: s.word
  }));

  // sort by distance back-to-front (painter's algorithm)
  sprites.sort((a, b) => {
    const da = Math.hypot(a.x - player.x, a.y - player.y);
    const db = Math.hypot(b.x - player.x, b.y - player.y);
    return db - da;
  });

  ctx.font = "bold 14px monospace";
  ctx.textBaseline = "middle";

  for (const sp of sprites) {
    const dx = sp.x - player.x;
    const dy = sp.y - player.y;

    // transform to camera space (inverse rotation by player angle)
    // cameraX =  cosA*dx + sinA*dy   (right)
    // cameraY = -sinA*dx + cosA*dy   (forward)
    const cameraX = cosA * dx + sinA * dy;
    const cameraY = -sinA * dx + cosA * dy;

    if (cameraY <= 0.2) continue; // behind player

    const screenX = (W / 2) * (1 + cameraX / cameraY / Math.tan(fov / 2));
    const scale = H / cameraY;
    const height = Math.max(16, scale * 0.9);
    const width = height * 0.6;

    // hide if behind a wall (z-buffer check per column)
    const col = ((screenX / W) * rays) | 0;
    if (col < 0 || col >= rays) continue;
    if (walls[col].dist < cameraY * 0.95) continue;

    const alpha = Math.max(0, 1 - cameraY / 16);
    const top = (H - height) / 2;

    ctx.fillStyle = `rgba(255,255,255,${alpha})`;
    ctx.fillText(sp.word, screenX - width / 2, top + height / 2);
  }
}

// ---------------------------------------------------------------------------
// TEXT RENDERING
// ---------------------------------------------------------------------------

function drawFileText(ctx, state) {
  const { player, insideFile } = state;

  ctx.font = "14px monospace";

  for (let i = 0; i < insideFile.content.length; i++) {
    if (state.geometry.removedLines.has(i)) continue;

    const line = insideFile.content[i];

    const dx = 2 - player.x;
    const dy = i - player.y;

    const dist = Math.sqrt(dx * dx + dy * dy);

    if (dist < 0.5 || dist > 20) continue;

    const scale = 200 / dist;

    const screenX =
      ctx.canvas.width / 2 +
      (dx / dist) * scale * 2;

    const screenY =
      ctx.canvas.height / 2 -
      (dy / dist) * scale * 0.5;

    const alpha = Math.max(0, 1 - dist / 20);

    let r = 0;
    let g = 255;
    let b = 120;

    if (dist > 5 && dist < 10) {
      r = 180;
      g = 200;
      b = 60;
    }

    if (dist > 12) {
      r = 200;
      g = 50;
      b = 50;
    }

    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.globalAlpha = alpha;

    ctx.fillText(line.slice(0, 120), screenX, screenY);
  }

  ctx.globalAlpha = 1;
}
