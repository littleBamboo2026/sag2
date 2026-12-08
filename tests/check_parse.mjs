// File parsing: type detection, text, HTML and PDF.
//   node tests/check_parse.mjs

import assert from 'node:assert/strict';
import {
  SUPPORTED, extensionOf, guessType, isSupported, parseFile, stripHtml,
} from '../worker/parse.js';

const summary = {};
const bytesOf = (text) => {
  const encoded = new TextEncoder().encode(text);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
};

// --- type detection by extension ---
assert.equal(extensionOf('docs/Notes.MD'), 'md');
assert.equal(extensionOf('noext'), '');
assert.equal(isSupported('a.pdf'), true);
assert.equal(isSupported('a.docx'), false);
assert.equal(isSupported('a.xlsx'), false);
assert.equal(guessType('a.pdf'), 'application/pdf');
assert.equal(guessType('a.md'), 'text/markdown');
assert.equal(guessType('a.bin'), 'application/octet-stream');
summary.supported = SUPPORTED;

// --- plain text, including Chinese ---
assert.equal(await parseFile({ name: 'a.txt', bytes: bytesOf('你好，世界') }), '你好，世界');
assert.equal(await parseFile({ name: 'a.md', bytes: bytesOf('# 标题\n\n正文') }), '# 标题\n\n正文');
summary.text = 'utf-8 round trip';

// --- HTML keeps words, drops markup and scripts ---
const html = await parseFile({
  name: 'a.html',
  bytes: bytesOf(
    '<html><head><style>p{color:red}</style></head><body>'
    + '<script>steal()</script><h1>标题</h1><p>正文 &amp; 更多</p></body></html>',
  ),
});
assert.ok(html.includes('标题'));
assert.ok(html.includes('正文 & 更多'), 'entities are decoded');
assert.ok(!html.includes('steal()'), 'script content is dropped');
assert.ok(!html.includes('color:red'), 'style content is dropped');
assert.ok(!html.includes('<h1>'), 'tags are dropped');
assert.equal(stripHtml('<b>x</b>'), ' x ');
summary.html = 'tags, scripts and styles removed';

// --- unsupported types are refused with a readable message ---
await assert.rejects(
  () => parseFile({ name: 'a.docx', bytes: bytesOf('x') }),
  /不支持的文件类型：\.docx/,
);

// --- PDF: a minimal one-page document built by hand ---
function makePdf(text) {
  const stream = `BT /F1 18 Tf 20 50 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Contents 4 0 R '
      + '/Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefStart = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return bytesOf(body);
}

const pdfText = await parseFile({ name: 'a.pdf', bytes: makePdf('Hello sag2') });
assert.match(pdfText, /Hello sag2/, `pdf text extracted, got: ${JSON.stringify(pdfText)}`);
summary.pdf = pdfText.trim();

console.log(JSON.stringify(summary));
