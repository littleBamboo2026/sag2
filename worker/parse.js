// Turn an uploaded file into plain text. The file type is decided by extension:
// a browser-supplied MIME type is not trustworthy.

import { extractText } from 'unpdf';

const TEXT_EXT = ['txt', 'md', 'markdown', 'csv', 'json', 'log', 'yaml', 'yml', 'xml'];
const HTML_EXT = ['html', 'htm'];
export const SUPPORTED = [...TEXT_EXT, ...HTML_EXT, 'pdf'];

const TYPES = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  log: 'text/plain',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  pdf: 'application/pdf',
};

export function extensionOf(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name ?? ''));
  return match ? match[1].toLowerCase() : '';
}

export function isSupported(name) {
  return SUPPORTED.includes(extensionOf(name));
}

export function guessType(name) {
  return TYPES[extensionOf(name)] || 'application/octet-stream';
}

export function decodeText(bytes) {
  return new TextDecoder('utf-8').decode(bytes);
}

/** Keep the words, drop the markup. */
export function stripHtml(html) {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+/g, ' ');
}

/**
 * @param {{name: string, bytes: ArrayBuffer}} file
 * @returns {Promise<string>} extracted text
 */
export async function parseFile({ name, bytes }) {
  const ext = extensionOf(name);
  if (!isSupported(name)) {
    throw new Error(`不支持的文件类型：.${ext || '未知'}（支持 ${SUPPORTED.join(' / ')}）`);
  }
  if (ext === 'pdf') {
    const { text } = await extractText(new Uint8Array(bytes), { mergePages: true });
    return Array.isArray(text) ? text.join('\n') : String(text ?? '');
  }
  const raw = decodeText(bytes);
  return HTML_EXT.includes(ext) ? stripHtml(raw) : raw;
}
