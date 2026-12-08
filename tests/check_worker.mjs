// The Worker API against fake bindings: no network, no Cloudflare account.
//   node tests/check_worker.mjs

import assert from 'node:assert/strict';
import worker, { CHAT_MODEL, EMBED_MODEL, MAX_BYTES, MAX_FILES } from '../worker/index.js';
import { createDb } from '../worker/db.js';

const summary = {};
const ORIGIN = 'https://sag2.test';

// --- fakes -----------------------------------------------------------------

/** A D1 stand-in that understands exactly the statements in worker/db.js. */
function fakeD1() {
  const files = new Map();
  const chunks = new Map();

  function exec(sql, args) {
    if (sql.startsWith('SELECT id, name, size, type, chunks')) {
      if (sql.includes('WHERE id = ?')) {
        const row = files.get(args[0]);
        return row ? [row] : [];
      }
      return [...files.values()].sort((left, right) => (left.name > right.name ? 1 : -1));
    }
    if (sql.startsWith('INSERT INTO files')) {
      const [id, name, size, type, count, createdAt, updatedAt] = args;
      files.set(id, { id, name, size, type, chunks: count, createdAt, updatedAt });
      return [];
    }
    if (sql.startsWith('INSERT INTO chunks')) {
      const [fileId, index, text] = args;
      const list = chunks.get(fileId) || [];
      list[index] = text;
      chunks.set(fileId, list);
      return [];
    }
    if (sql.startsWith('SELECT text FROM chunks')) {
      return (chunks.get(args[0]) || []).map((text) => ({ text }));
    }
    if (sql.startsWith('SELECT c.file_id AS fileId')) {
      const rows = [];
      for (const [fileId, texts] of chunks) {
        const file = files.get(fileId);
        if (!file) continue;
        for (const text of texts) rows.push({ fileId, name: file.name, text });
      }
      return rows.slice(0, args[0] ?? 500);
    }
    if (sql.startsWith('UPDATE files')) {
      const [count, updatedAt, id] = args;
      const row = files.get(id);
      if (row) files.set(id, { ...row, chunks: count, updatedAt });
      return [];
    }
    if (sql.startsWith('DELETE FROM chunks')) {
      chunks.delete(args[0]);
      return [];
    }
    if (sql.startsWith('DELETE FROM files')) {
      files.delete(args[0]);
      return [];
    }
    throw new Error(`unexpected SQL: ${sql}`);
  }

  const prepare = (sql) => {
    const state = { sql, args: [] };
    const statement = {
      bind(...args) {
        state.args = args;
        return statement;
      },
      async all() {
        return { results: exec(state.sql, state.args) };
      },
      async first() {
        return exec(state.sql, state.args)[0] ?? null;
      },
      async run() {
        exec(state.sql, state.args);
        return { success: true };
      },
    };
    return statement;
  };

  return {
    files,
    chunks,
    prepare,
    async batch(statements) {
      for (const statement of statements) await statement.run();
      return [];
    },
  };
}

/** Deterministic tiny embedding: one dimension per letter bucket. */
function embed(text) {
  const values = new Array(8).fill(0);
  for (const char of String(text)) values[char.codePointAt(0) % 8] += 1;
  return values;
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function fakeVectorize() {
  const vectors = new Map();
  return {
    vectors,
    async upsert(list) {
      for (const vector of list) vectors.set(vector.id, vector);
    },
    async deleteByIds(ids) {
      for (const id of ids) vectors.delete(id);
    },
    async query(values, options) {
      const matches = [...vectors.values()]
        .map((vector) => ({ id: vector.id, score: cosine(values, vector.values), metadata: vector.metadata }))
        .sort((left, right) => right.score - left.score);
      return { matches: matches.slice(0, options.topK) };
    },
  };
}

function fakeAI() {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input });
      if (model === EMBED_MODEL) {
        const texts = Array.isArray(input.text) ? input.text : [input.text];
        return { data: texts.map(embed) };
      }
      const last = input.messages[input.messages.length - 1];
      return { choices: [{ message: { content: `回答：${last.content.slice(-30)}` } }] };
    },
  };
}

function makeEnv(overrides = {}) {
  return { DB: fakeD1(), VECTORIZE: fakeVectorize(), AI: fakeAI(), ...overrides };
}

const call = (env, path, init = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), env);

const uploadRequest = (name, content, type = 'text/plain') => {
  const form = new FormData();
  form.append('file', new File([content], name, { type }));
  return { method: 'POST', body: form };
};

// --- the data layer round-trips through D1 --------------------------------

{
  const db = createDb(fakeD1());
  await db.insertFile(
    { id: 'f1', name: 'a.txt', size: 3, type: 'text/plain', createdAt: 't0', updatedAt: 't0' },
    ['第一段', '第二段'],
  );
  assert.deepEqual((await db.listFiles()).map((file) => file.name), ['a.txt']);
  assert.equal((await db.getFile('f1')).chunks, 2);
  assert.deepEqual(await db.readChunks('f1'), ['第一段', '第二段']);
  await db.updateFile('f1', { chunks: 1, updatedAt: 't1' });
  assert.equal((await db.getFile('f1')).chunks, 1);
  await db.deleteFile('f1');
  assert.deepEqual(await db.listFiles(), []);
  assert.equal(await db.getFile('f1'), null);
  assert.throws(() => createDb(null), /缺少 DB 绑定/);
  summary.storage = 'd1 round trip';
}

// --- health on an empty knowledge base ---
{
  const env = makeEnv();
  const body = await (await call(env, '/api/health')).json();
  assert.deepEqual(
    { ok: body.ok, storage: body.storage, files: body.files, chunks: body.chunks },
    { ok: true, storage: 'd1', files: 0, chunks: 0 },
  );
  summary.health = body;
}

// --- upload, list, ask, delete ---
{
  const env = makeEnv();
  const content = `# 休假政策\n\n${'员工每年有十五天带薪年假。'.repeat(40)}`;
  const createdResponse = await call(env, '/api/files', uploadRequest('policy.md', content, 'text/markdown'));
  const created = await createdResponse.json();
  assert.equal(createdResponse.status, 201, JSON.stringify(created));
  const { file } = created;
  assert.equal(file.name, 'policy.md');
  assert.equal(file.type, 'text/markdown');
  assert.equal(file.size, new TextEncoder().encode(content).byteLength, 'size is the real byte count');
  assert.ok(file.chunks >= 1);
  assert.equal(env.VECTORIZE.vectors.size, file.chunks, 'one vector per chunk');
  assert.equal(env.DB.files.size, 1, 'the record is stored');

  const listed = await (await call(env, '/api/files')).json();
  assert.equal(listed.files.length, 1, 'the upload is visible immediately');
  assert.equal(listed.files[0].id, file.id);
  assert.equal(listed.files[0].text, undefined, 'the list never ships the text');

  const asked = await call(env, '/api/chat', {
    method: 'POST',
    body: JSON.stringify({ question: '年假有几天？', history: [] }),
  });
  assert.equal(asked.status, 200);
  const answer = await asked.json();
  assert.ok(answer.text.startsWith('回答：'), `model answer used: ${answer.text}`);
  assert.equal(answer.retrieval, 'vector', 'the vector index answered');
  assert.deepEqual(answer.sources, ['policy.md'], 'sources come from retrieved chunks');
  const chatCall = env.AI.calls.find((entry) => entry.model === CHAT_MODEL);
  assert.ok(chatCall, `chat used ${CHAT_MODEL}`);
  assert.equal(chatCall.input.messages[0].role, 'system');
  assert.ok(chatCall.input.messages.at(-1).content.includes('员工每年有十五天带薪年假'),
    'the retrieved chunk reached the model');
  assert.ok(chatCall.input.messages.at(-1).content.includes('年假有几天？'), 'the question reached the model');

  const deleted = await call(env, `/api/files/${file.id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal(env.VECTORIZE.vectors.size, 0, 'vectors removed with the file');
  assert.equal(env.DB.files.size, 0, 'record removed');
  assert.equal(env.DB.chunks.size, 0, 'stored text removed');
  assert.equal((await call(env, `/api/files/${file.id}`, { method: 'DELETE' })).status, 404);
  summary.upload = { chunks: file.chunks, sources: answer.sources };
}

// --- refresh rebuilds a lost index from the stored text ---
{
  const env = makeEnv();
  const created = await (await call(env, '/api/files', uploadRequest('a.txt', '第一版内容。'.repeat(200)))).json();
  const id = created.file.id;
  const before = env.VECTORIZE.vectors.size;
  assert.ok(before >= 1);
  env.VECTORIZE.vectors.clear();

  const refreshed = await (await call(env, '/api/index/refresh', { method: 'POST' })).json();
  assert.equal(refreshed.refreshed, 1);
  assert.equal(refreshed.chunks, before);
  assert.equal(env.VECTORIZE.vectors.size, before, 'the index is rebuilt');
  assert.ok(env.VECTORIZE.vectors.get(`${id}#0`).metadata.text.includes('第一版内容'));
  summary.refresh = { rebuilt: refreshed.chunks };
}

// --- vectors whose file record is gone are never cited ---
{
  const env = makeEnv();
  const created = await (await call(env, '/api/files', uploadRequest('gone.txt', '机密内容'.repeat(50)))).json();
  assert.equal(created.file.chunks >= 1, true);
  env.DB.files.clear(); // the record disappears, the vectors stay behind
  const answer = await (await call(env, '/api/chat', {
    method: 'POST',
    body: JSON.stringify({ question: '内容是什么？' }),
  })).json();
  assert.deepEqual(answer.sources, [], 'orphan vectors are not cited');
  assert.equal(answer.retrieval, 'none');
  assert.ok(!answer.text.includes('机密内容'), 'orphan text never reaches the answer');
  summary.orphans = 'filtered';
}

// --- a question right after an upload still finds the text ---
{
  const env = makeEnv();
  await call(env, '/api/files', uploadRequest('policy.md', '员工每年有十五天带薪年假。'.repeat(20), 'text/markdown'));
  env.VECTORIZE.vectors.clear(); // the vector write has not landed yet
  const answer = await (await call(env, '/api/chat', {
    method: 'POST',
    body: JSON.stringify({ question: '年假有几天？' }),
  })).json();
  assert.equal(answer.retrieval, 'keyword', 'the keyword fallback took over');
  assert.deepEqual(answer.sources, ['policy.md']);
  assert.ok(answer.text.includes('带薪年假'), 'the stored text reached the model');
  summary.fallback = answer.retrieval;
}

// --- rejections ---
{
  const env = makeEnv();
  assert.equal((await call(env, '/api/files', uploadRequest('empty.txt', ''))).status, 400);
  assert.equal((await call(env, '/api/files', uploadRequest('a.docx', 'x'))).status, 415);
  assert.equal((await call(env, '/api/files', uploadRequest('big.txt', 'x'.repeat(MAX_BYTES + 1)))).status, 413);
  assert.equal((await call(env, '/api/files', { method: 'POST', body: new FormData() })).status, 400);
  assert.equal(
    (await call(env, '/api/chat', { method: 'POST', body: JSON.stringify({ question: '  ' }) })).status,
    400,
  );
  assert.equal((await call(env, '/api/nope')).status, 404);
  assert.equal(env.VECTORIZE.vectors.size, 0, 'nothing was indexed by rejected requests');
  assert.equal(env.DB.files.size, 0, 'nothing was stored by rejected requests');
  summary.rejections = [400, 415, 413, 400, 400, 404];
}

// --- the file cap ---
{
  const env = makeEnv();
  for (let index = 0; index < MAX_FILES; index += 1) {
    const response = await call(env, '/api/files', uploadRequest(`f${index}.txt`, '内容'));
    assert.equal(response.status, 201, `file ${index} accepted`);
  }
  assert.equal((await call(env, '/api/files', uploadRequest('extra.txt', '内容'))).status, 409);
  summary.cap = MAX_FILES;
}

// --- the access token gates every /api route ---
{
  const env = makeEnv({ SAG2_TOKEN: 'secret-value' });
  assert.equal((await call(env, '/api/health')).status, 401);
  assert.equal((await call(env, '/api/health', { headers: { Authorization: 'Bearer wrong-value' } })).status, 401);
  assert.equal((await call(env, '/api/health', { headers: { Authorization: 'Bearer secret-value' } })).status, 200);
  const open = makeEnv();
  assert.equal((await call(open, '/api/health')).status, 200, 'no secret means open');
  summary.auth = '401 without token, 200 with token';
}

// --- non-API paths fall through to the static assets ---
{
  const env = makeEnv({
    ASSETS: { fetch: async () => new Response('<html>app</html>', { status: 200 }) },
  });
  const response = await call(env, '/');
  assert.equal(response.status, 200);
  assert.match(await response.text(), /app/);
  summary.assets = 'delegated';
}

console.log(JSON.stringify(summary));
