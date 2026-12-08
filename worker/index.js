// sag2 knowledge base API.
//
//   GET    /api/health          storage kind, file and chunk counts
//   GET    /api/files           list files
//   POST   /api/files           upload one file (multipart field "file")
//   DELETE /api/files/:id       delete a file, its text and its vectors
//   POST   /api/index/refresh   rebuild the vector index from the stored text
//   POST   /api/chat            { question, history? } -> { text, sources }
//
// Everything else falls through to the static assets. When SAG2_TOKEN is set,
// every /api route requires `Authorization: Bearer <token>`.
//
// Storage: D1 holds the file records and the parsed text (strongly consistent,
// so an upload is visible in the list at once); Vectorize holds the chunk
// vectors; Workers AI embeds and answers. Original binaries are not kept.

import { chunkText } from './chunk.js';
import { createDb } from './db.js';
import { keywordHits } from './keyword.js';
import { guessType, parseFile } from './parse.js';

export const EMBED_MODEL = '@cf/baai/bge-small-en-v1.5';
export const CHAT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_FILES = 50;
export const TOP_K = 4;
const EMBED_BATCH = 32;
const UPSERT_BATCH = 500;

const SYSTEM_PROMPT = [
  '你是一个知识库问答助手。只能根据用户消息里给出的「资料」回答。',
  '资料里没有的内容，直接回答「知识库里没有这部分内容」，不要猜测，也不要补充资料之外的事实。',
  '回答用中文，简洁，必要时引用资料编号，例如 [1]。',
].join('\n');

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** Constant-time-ish comparison so the token cannot be probed byte by byte. */
function sameSecret(given, required) {
  if (typeof given !== 'string' || given.length !== required.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i += 1) diff |= given.charCodeAt(i) ^ required.charCodeAt(i);
  return diff === 0;
}

function authorize(request, env) {
  const required = env.SAG2_TOKEN;
  if (!required) return null; // open until a secret is configured
  const header = request.headers.get('authorization') || '';
  const given = header.replace(/^Bearer\s+/i, '');
  if (sameSecret(given, required)) return null;
  return json({ error: '需要访问口令' }, 401);
}

async function indexFile(env, { id, name, chunks }) {
  const vectors = [];
  for (let start = 0; start < chunks.length; start += EMBED_BATCH) {
    const batch = chunks.slice(start, start + EMBED_BATCH);
    const { data } = await env.AI.run(EMBED_MODEL, { text: batch });
    batch.forEach((text, offset) => {
      vectors.push({
        id: `${id}#${start + offset}`,
        values: data[offset],
        metadata: { fileId: id, name, text },
      });
    });
  }
  if (vectors.length > 0) {
    for (let start = 0; start < vectors.length; start += UPSERT_BATCH) {
      await env.VECTORIZE.upsert(vectors.slice(start, start + UPSERT_BATCH));
    }
  }
  return vectors.length;
}

async function deleteVectors(env, id, count) {
  if (!count) return;
  const ids = Array.from({ length: count }, (_, index) => `${id}#${index}`);
  await env.VECTORIZE.deleteByIds(ids);
}

async function health(db) {
  const files = await db.listFiles();
  return json({
    ok: true,
    storage: 'd1',
    files: files.length,
    chunks: files.reduce((total, file) => total + (file.chunks || 0), 0),
    limits: { maxBytes: MAX_BYTES, maxFiles: MAX_FILES },
  });
}

async function upload(request, env, db) {
  const form = await request.formData();
  const file = form.get('file');
  if (!file || typeof file === 'string') return json({ error: '缺少文件字段 file' }, 400);

  const bytes = await file.arrayBuffer();
  const size = bytes.byteLength; // read once: handing the buffer on can detach it
  if (size === 0) return json({ error: '文件是空的' }, 400);
  if (size > MAX_BYTES) {
    return json({ error: `文件超过 ${MAX_BYTES / 1024 / 1024} MB 上限` }, 413);
  }
  if ((await db.listFiles()).length >= MAX_FILES) {
    return json({ error: `最多 ${MAX_FILES} 个文件` }, 409);
  }

  const name = file.name || 'untitled';
  let text;
  try {
    text = await parseFile({ name, bytes });
  } catch (error) {
    return json({ error: error.message }, 415);
  }
  const texts = chunkText(text);
  if (texts.length === 0) return json({ error: '文件里没有可提取的文字' }, 422);

  const now = new Date().toISOString();
  const record = { id: crypto.randomUUID(), name, size, type: guessType(name), createdAt: now, updatedAt: now };
  // Store first: if indexing fails the file stays visible and "刷新索引" repairs it.
  await db.insertFile(record, texts);
  const indexed = await indexFile(env, { id: record.id, name, chunks: texts });

  return json({ file: { ...record, chunks: indexed } }, 201);
}

async function remove(id, env, db) {
  const file = await db.getFile(id);
  if (!file) return json({ error: '文件不存在' }, 404);
  await deleteVectors(env, id, file.chunks);
  await db.deleteFile(id);
  return json({ deleted: id });
}

async function refresh(env, db) {
  const files = await db.listFiles();
  let chunks = 0;
  for (const file of files) {
    const texts = await db.readChunks(file.id);
    await deleteVectors(env, file.id, file.chunks);
    const count = await indexFile(env, { id: file.id, name: file.name, chunks: texts });
    chunks += count;
    await db.updateFile(file.id, { chunks: count, updatedAt: new Date().toISOString() });
  }
  return json({ refreshed: files.length, chunks });
}

async function chat(request, env, db) {
  const body = await request.json().catch(() => ({}));
  const question = String(body.question ?? '').trim();
  if (!question) return json({ error: '缺少 question' }, 400);

  const { data } = await env.AI.run(EMBED_MODEL, { text: [question] });
  const result = await env.VECTORIZE.query(data[0], { topK: TOP_K, returnMetadata: 'all' });

  // Only cite chunks whose file still exists: vectors can outlive a record.
  const exists = new Map();
  const hits = [];
  for (const match of result.matches || []) {
    const metadata = match.metadata;
    if (!metadata?.text || !metadata.fileId) continue;
    if (!exists.has(metadata.fileId)) {
      exists.set(metadata.fileId, Boolean(await db.getFile(metadata.fileId)));
    }
    if (exists.get(metadata.fileId)) hits.push(match);
  }

  // Vectorize writes take a minute or two to become searchable, so fall back to
  // a keyword scan of the stored text when the index has nothing usable yet.
  let retrieval = hits.length > 0 ? 'vector' : 'none';
  if (hits.length === 0) {
    const fallback = keywordHits(await db.allChunks(), question, TOP_K);
    if (fallback.length > 0) {
      hits.push(...fallback);
      retrieval = 'keyword';
    }
  }

  const context = hits
    .map((match, index) => `[${index + 1}] ${match.metadata.name}\n${match.metadata.text}`)
    .join('\n\n');

  const history = Array.isArray(body.history)
    ? body.history
        .filter((item) => item && (item.role === 'user' || item.role === 'assistant'))
        .map((item) => ({ role: item.role, content: String(item.content ?? '') }))
        .slice(-6)
    : [];

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history,
    {
      role: 'user',
      content: `资料：\n${context || '（知识库里没有相关内容）'}\n\n问题：${question}`,
    },
  ];

  const answer = await env.AI.run(CHAT_MODEL, { messages, max_tokens: 700, temperature: 0.2 });
  const text = answer?.choices?.[0]?.message?.content ?? answer?.response ?? '';
  const sources = [...new Set(hits.map((match) => match.metadata.name))];
  return json({ text: String(text).trim(), sources, retrieval });
}

async function route(request, env, url) {
  const db = createDb(env.DB);
  const { pathname } = url;

  if (pathname === '/api/health' && request.method === 'GET') return health(db);
  if (pathname === '/api/files' && request.method === 'GET') {
    return json({ files: await db.listFiles() });
  }
  if (pathname === '/api/files' && request.method === 'POST') return upload(request, env, db);

  const file = pathname.match(/^\/api\/files\/([\w-]+)$/);
  if (file && request.method === 'DELETE') return remove(file[1], env, db);

  if (pathname === '/api/index/refresh' && request.method === 'POST') return refresh(env, db);
  if (pathname === '/api/chat' && request.method === 'POST') return chat(request, env, db);

  return json({ error: 'not found' }, 404);
}

/** One request in, one Response out: used by Workers and by Pages Functions. */
export async function handle(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) {
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  }
  const denied = authorize(request, env);
  if (denied) return denied;
  try {
    return await route(request, env, url);
  } catch (error) {
    return json({ error: error.message || String(error) }, 500);
  }
}

export default { fetch: handle };
