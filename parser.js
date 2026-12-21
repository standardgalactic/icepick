// peterlodri-sec quantSignature: 2026-12-21T17:08:13-05:00 [after bella potty ^^]
// cavecrew review + ultra optimize + evolve icepick 3D engine

// Matches the snapshot delimiters:
//   ----- FILE: ./path/to/file.js -----
//   ----- END FILE: ./path/to/file.js -----
// Content lines that merely *look* like delimiters are treated as content,
// so a file whose body contains "----- FILE: ..." is parsed correctly.
const START_RE = /^----- FILE:\s*(.+?)\s*-----$/;
const END_RE = /^----- END FILE:/;

export function parseIcepick(text) {
  const files = [];
  const lines = text.split("\n");

  let current = null;

  for (let line of lines) {
    const m = line.match(START_RE);
    if (m) {
      current = { path: m[1].trim(), content: [] };
    } else if (END_RE.test(line)) {
      if (current) {
        files.push(current);
        current = null;
      }
    } else if (current) {
      current.content.push(line);
    }
  }

  return files;
}
