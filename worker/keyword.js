// Keyword retrieval, used when the vector index has nothing yet.
//
// Vectorize writes become searchable a minute or two after the upsert, so a
// question asked right after an upload would otherwise find nothing. Scanning
// the stored chunks in D1 (strongly consistent) closes that gap.

const SPLIT = /[\s,，。？?！!、；;：:（）()【】[\]"'“”‘’]+/;

/**
 * Overlapping two-character terms plus whole words: works for Chinese, which
 * has no spaces, as well as for English.
 * @param {string} question
 * @returns {string[]}
 */
export function termsOf(question) {
  const words = String(question ?? '')
    .split(SPLIT)
    .filter((word) => word.length >= 2);
  const terms = new Set(words);
  for (const word of words) {
    for (let index = 0; index + 2 <= word.length; index += 1) {
      terms.add(word.slice(index, index + 2));
    }
  }
  return [...terms].slice(0, 24);
}

/** How many distinct terms appear in the text. */
export function scoreText(text, terms) {
  let score = 0;
  const haystack = String(text ?? '');
  for (const term of terms) {
    if (haystack.includes(term)) score += 1;
  }
  return score;
}

/**
 * @param {{fileId: string, name: string, text: string}[]} rows
 * @param {string} question
 * @param {number} topK
 * @returns {{metadata: {fileId: string, name: string, text: string}, score: number}[]}
 */
export function keywordHits(rows, question, topK) {
  const terms = termsOf(question);
  if (terms.length === 0) return [];
  return rows
    .map((row) => ({ metadata: row, score: scoreText(row.text, terms) }))
    .filter((hit) => hit.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, topK);
}
