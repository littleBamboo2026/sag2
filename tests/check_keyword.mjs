// Keyword retrieval used while the vector index catches up.
//   node tests/check_keyword.mjs

import assert from 'node:assert/strict';
import { keywordHits, scoreText, termsOf } from '../worker/keyword.js';

const summary = {};

// --- Chinese has no spaces: overlapping two-character terms ---
const terms = termsOf('年假有几天？');
assert.ok(terms.includes('年假'), 'bigram 年假');
assert.ok(terms.includes('几天'), 'bigram 几天');
assert.ok(!terms.some((term) => term.includes('？')), 'punctuation is dropped');
summary.terms = terms;

// --- English keeps whole words ---
const english = termsOf('What is the leave policy?');
assert.ok(english.includes('leave'));
assert.ok(english.includes('policy'));

// --- scoring counts distinct terms ---
assert.equal(scoreText('员工每年有十五天带薪年假', ['年假', '十五天']), 2);
assert.equal(scoreText('无关内容', ['年假']), 0);

// --- ranking and topK ---
const rows = [
  { fileId: 'a', name: 'a.txt', text: '员工每年有十五天带薪年假。' },
  { fileId: 'b', name: 'b.txt', text: '报销流程需要提交发票。' },
  { fileId: 'd', name: 'd.txt', text: '年假有几天？年假有几天' },
];
const hits = keywordHits(rows, '年假有几天？', 4);
assert.equal(hits[0].metadata.name, 'd.txt', 'the densest match ranks first');
assert.deepEqual(hits.map((hit) => hit.metadata.name).sort(), ['a.txt', 'd.txt']);
assert.ok(hits.every((hit) => hit.score > 0), 'irrelevant rows are dropped');
assert.equal(keywordHits(rows, '年假', 1).length, 1, 'topK is honoured');
assert.deepEqual(keywordHits(rows, '量子力学', 4), [], 'no overlap, no hits');
assert.deepEqual(keywordHits(rows, '', 4), [], 'empty question, no hits');
assert.deepEqual(keywordHits([], '年假', 4), [], 'empty knowledge base, no hits');
summary.hits = hits.map((hit) => [hit.metadata.name, hit.score]);

console.log(JSON.stringify(summary));
