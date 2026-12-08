// Split text into overlapping chunks, preferring paragraph, line and sentence
// boundaries so a chunk stays readable. Pure functions: no Workers APIs here.

export const CHUNK_SIZE = 800;
export const CHUNK_OVERLAP = 120;

const SENTENCE_ENDS = ['。', '！', '？', '；', '.', '!', '?', ';'];

/** Collapse whitespace without destroying paragraph breaks. */
export function normalize(text) {
  return String(text ?? '')
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Index to cut at (exclusive) inside `window`, or -1 when nothing sensible. */
function lastBoundary(window) {
  const half = window.length * 0.5;
  const paragraph = window.lastIndexOf('\n\n');
  if (paragraph > half) return paragraph + 2;
  const line = window.lastIndexOf('\n');
  if (line > half) return line + 1;
  let best = -1;
  for (const mark of SENTENCE_ENDS) {
    const index = window.lastIndexOf(mark);
    if (index > best) best = index;
  }
  if (best > half) return best + 1;
  const space = window.lastIndexOf(' ');
  if (space > half) return space + 1;
  return -1;
}

/**
 * @param {string} text
 * @param {{size?: number, overlap?: number}} [options]
 * @returns {string[]} non-empty chunks
 */
export function chunkText(text, { size = CHUNK_SIZE, overlap = CHUNK_OVERLAP } = {}) {
  const clean = normalize(text);
  if (!clean) return [];
  if (clean.length <= size) return [clean];

  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const cut = lastBoundary(clean.slice(start, end));
      if (cut > 0) end = start + cut;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}
