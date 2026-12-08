// Chunking invariants.
//   node tests/check_chunk.mjs

import assert from 'node:assert/strict';
import { CHUNK_SIZE, chunkText, normalize } from '../worker/chunk.js';

const summary = {};

assert.equal(normalize('a\r\n\r\n\r\n\r\nb  \n'), 'a\n\nb', 'blank lines collapse');
assert.equal(normalize('  \n  '), '');
assert.deepEqual(chunkText(''), []);
assert.deepEqual(chunkText('   \n\n '), [], 'whitespace only yields no chunk');
assert.deepEqual(chunkText('短文本'), ['短文本'], 'short text stays whole');
summary.short = 1;

// --- long text with paragraph boundaries ---
const paragraphs = Array.from({ length: 12 }, (_, index) => `第 ${index} 段。${'内容'.repeat(120)}`)
  .join('\n\n');
const chunks = chunkText(paragraphs);
assert.ok(chunks.length > 1, 'long text is split');
for (const chunk of chunks) {
  assert.ok(chunk.length <= CHUNK_SIZE, `chunk longer than ${CHUNK_SIZE}: ${chunk.length}`);
  assert.equal(chunk, chunk.trim(), 'chunks are trimmed');
  assert.ok(chunk.length > 0);
}
const joined = chunks.join('\n');
for (let index = 0; index < 12; index += 1) {
  assert.ok(joined.includes(`第 ${index} 段。`), `paragraph ${index} survived`);
}
summary.paragraphChunks = chunks.length;

// --- no boundary at all: still bounded, still covers the text ---
const solid = 'x'.repeat(2500);
const solidChunks = chunkText(solid);
assert.ok(solidChunks.length >= 3);
assert.ok(solidChunks.every((chunk) => chunk.length <= CHUNK_SIZE));
assert.equal(solidChunks.join('').length >= solid.length - 1, true, 'no text is lost');
summary.solidChunks = solidChunks.length;

// --- custom size and overlap ---
const small = chunkText(paragraphs, { size: 200, overlap: 20 });
assert.ok(small.length > chunks.length, 'a smaller size makes more chunks');
assert.ok(small.every((chunk) => chunk.length <= 200));
summary.smallChunks = small.length;

// --- Chinese without spaces ---
const chinese = '知识库问答'.repeat(600);
const chineseChunks = chunkText(chinese);
assert.ok(chineseChunks.every((chunk) => chunk.length <= CHUNK_SIZE));
assert.ok(chineseChunks.length > 1);
summary.chineseChunks = chineseChunks.length;

// --- overlap really overlaps: neighbouring chunks share a tail ---
const overlapping = chunkText(paragraphs, { size: 300, overlap: 120 });
let shared = 0;
for (let index = 1; index < overlapping.length; index += 1) {
  const tail = overlapping[index - 1].slice(-40);
  if (overlapping[index].includes(tail.slice(-20))) shared += 1;
}
assert.ok(shared >= 1, 'consecutive chunks overlap');
summary.overlappingPairs = shared;

console.log(JSON.stringify(summary));
