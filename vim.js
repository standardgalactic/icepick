import { isWallFile } from "./render_fp.js";

// peterlodri-sec quantSignature: 2026-12-21T17:08:13-05:00 [after bella potty ^^]
// cavecrew review + ultra optimize + evolve icepick 3D engine

export function handleVimInput(key, state) {
  const vim = state.vim;
  const p = state.player;
  const scale = (state.debug && state.debug.dt ? state.debug.dt / 16 : 1);
  const move = 0.3 * scale;

  // ===== repeat =====
  if (key === ".") {
    if (state.lastCommand) {
      state.lastCommand(state);
    }
    return;
  }

  // ===== operator pending =====
  if (key === "d") {
    if (vim.pending === "d") {
      execute(state, dd);
      vim.pending = null;
    } else {
      vim.pending = "d";
    }
    return;
  }

  if (key === "y") {
    if (vim.pending === "y") {
      execute(state, yw);
      vim.pending = null;
    } else {
      vim.pending = "y";
    }
    return;
  }

  // ===== paste =====
  if (key === "p") {
    execute(state, paste);
    return;
  }

  // ===== undo =====
  if (key === "u") {
    undo(state);
    return;
  }

  // ===== visual mode toggle =====
  if (key === "v") {
    vim.visual = !vim.visual;
    return;
  }

  // ===== write / export snapshot (:w equivalent) =====
  if (key === ":" && vim.onExport) {
    vim.onExport();
    return;
  }

  // ===== movement inside file (wall-aware) =====
  const inside = state.insideFile;
  if (inside) {
    const removed = state.geometry.removedLines;
    const tryStep = (nx, ny) => {
      if (isWallFile(nx, ny, inside, state)) return;
      p.x = nx; p.y = ny;
    };
    if (key === "h") tryStep(p.x - move, p.y);
    if (key === "l") tryStep(p.x + move, p.y);
    if (key === "k") tryStep(p.x, p.y - move);
    if (key === "j") tryStep(p.x, p.y + move);
    return;
  }
}

// Monotonic id so each spawned object can be reverted individually.
let spawnId = 0;


//
// ===== COMMAND EXECUTION =====
//

function execute(state, fn) {
  fn(state);
  state.lastCommand = fn;
}

//
// ===== COMMANDS =====
//

function dd(state) {
  if (!state.insideFile) return;

  const line = Math.floor(state.player.y);

  const change = {
    line,
    apply(s) {
      s.geometry.removedLines.add(line);
    },
    revert(s) {
      s.geometry.removedLines.delete(line);
    }
  };

  applyChange(state, change);
}

function yw(state) {
  if (!state.insideFile) return;

  const line = Math.floor(state.player.y);
  const text = state.insideFile.content[line] || "";

  const word = text.trim().split(/\s+/)[0] || "";

  state.vim.registers["0"] = word;
}

function paste(state) {
  const word = state.vim.registers["0"];
  if (!word) return;

  const line = Math.floor(state.player.y);
  const id = ++spawnId;

  const change = {
    line,
    word,
    id,
    apply(s) {
      s.spawned ||= [];
      s.spawned.push({
        id,
        line,
        word,
        offset: Math.random() * 2
      });
    },
    revert(s) {
      s.spawned = s.spawned.filter(o => o.id !== id);
    }
  };

  applyChange(state, change);
}

//
// ===== HISTORY =====
//

function applyChange(state, change) {
  change.apply(state);
  state.history.push(change);
}

function undo(state) {
  const change = state.history.pop();
  if (!change) return;

  change.revert(state);
}
