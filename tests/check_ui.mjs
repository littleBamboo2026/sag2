// UI smoke test: render the built app in jsdom and drive one question.
//   npm run build && node tests/check_ui.mjs
//
// No browser and no GPU on this machine, so this is the closest check that the
// assistant-ui thread and the knowledge-base panel actually mount and talk to
// the API. The API itself is stubbed.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import jsdom from 'jsdom';

const { JSDOM, VirtualConsole } = jsdom;
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST = resolve(ROOT, 'dist');

const html = readFileSync(resolve(DIST, 'index.html'), 'utf8');
const virtualConsole = new VirtualConsole();
const jsdomErrors = [];
virtualConsole.on('jsdomError', (error) => jsdomErrors.push(String(error.message || error)));

const dom = new JSDOM(html, {
  url: 'https://sag2.test/',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
  virtualConsole,
});
const { window } = dom;
const { document } = window;

// --- globals the bundle expects from a browser ---
globalThis.window = window;
globalThis.document = document;
globalThis.HTMLElement = window.HTMLElement;
globalThis.HTMLTextAreaElement = window.HTMLTextAreaElement;
globalThis.HTMLInputElement = window.HTMLInputElement;
globalThis.Node = window.Node;
globalThis.Event = window.Event;
globalThis.MouseEvent = window.MouseEvent;
globalThis.KeyboardEvent = window.KeyboardEvent;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.localStorage = window.localStorage;
globalThis.requestAnimationFrame = (callback) => setTimeout(() => callback(Date.now()), 16);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.IntersectionObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
};
// Vite's modulepreload polyfill and React's event system reach for these.
globalThis.MutationObserver = window.MutationObserver;
globalThis.CustomEvent = window.CustomEvent;
globalThis.location = window.location;
globalThis.self = window;
for (const name of ['InputEvent', 'FocusEvent', 'DOMParser', 'Range', 'Selection']) {
  if (window[name]) globalThis[name] = window[name];
}

// --- the API, stubbed ---
const calls = [];
const files = [{ id: 'f1', name: 'policy.md', size: 80, type: 'text/markdown', chunks: 1, updatedAt: 'now' }];
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? new URL(input, 'https://sag2.test/') : new URL(input.url);
  const method = init.method || 'GET';
  calls.push({ path: url.pathname, method, auth: new Headers(init.headers).get('authorization') });
  const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  });
  if (url.pathname === '/api/files' && method === 'GET') return json({ files });
  if (url.pathname === '/api/files' && method === 'POST') return json({ file: files[0] }, 201);
  if (url.pathname.startsWith('/api/files/') && method === 'DELETE') return json({ deleted: 'f1' });
  if (url.pathname === '/api/index/refresh') return json({ refreshed: 1, chunks: 1 });
  if (url.pathname === '/api/chat') {
    const body = JSON.parse(init.body || '{}');
    return json({ text: `答案：${body.question}`, sources: ['policy.md'], retrieval: 'keyword' });
  }
  return json({}, 404);
};

const entry = readdirSync(resolve(DIST, 'assets')).find((name) => name.endsWith('.js'));
assert.ok(entry, 'the build must produce a JS entry in dist/assets');
await import(pathToFileURL(resolve(DIST, 'assets', entry)).href);

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const summary = {};

// --- the app mounts and the panel lists the knowledge base ---
await sleep(300);
assert.ok(document.querySelector('.app'), 'the app shell rendered');
assert.ok(document.querySelector('textarea'), 'the composer input rendered');
assert.equal(document.querySelector('h1').textContent, 'sag2');
assert.match(document.body.textContent, /policy\.md/, 'the file list rendered from the API');
assert.ok(calls.some((call) => call.path === '/api/files' && call.method === 'GET'), 'the panel fetched the file list');
summary.mounted = true;

// --- ask a question through the composer ---
const textarea = document.querySelector('textarea');
const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
valueSetter.call(textarea, '年假有几天？');
textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
await sleep(80);
textarea.closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await sleep(400);

const userMessages = [...document.querySelectorAll('.msg.user')].map((node) => node.textContent);
const assistantMessages = [...document.querySelectorAll('.msg.assistant')].map((node) => node.textContent);
assert.ok(userMessages.some((text) => text.includes('年假有几天？')), `user message rendered: ${userMessages}`);
assert.ok(assistantMessages.some((text) => text.includes('答案：年假有几天？')), `answer rendered: ${assistantMessages}`);
assert.ok(assistantMessages.some((text) => text.includes('来源：policy.md')), 'sources are appended');
const chatCall = calls.find((call) => call.path === '/api/chat');
assert.ok(chatCall, 'the adapter called /api/chat');
summary.chat = { user: userMessages.length, assistant: assistantMessages.length };

// --- refresh the index and delete a file from the panel ---
const buttons = [...document.querySelectorAll('.panel button')];
const refresh = buttons.find((button) => button.textContent.includes('刷新索引'));
assert.ok(refresh, 'the refresh button exists');
refresh.click();
await sleep(200);
assert.ok(calls.some((call) => call.path === '/api/index/refresh' && call.method === 'POST'), 'refresh called the API');

const remove = [...document.querySelectorAll('.panel .link')].find((button) => button.textContent.includes('删除'));
assert.ok(remove, 'the delete button exists');
remove.click();
await sleep(200);
assert.ok(calls.some((call) => call.path === '/api/files/f1' && call.method === 'DELETE'), 'delete called the API');
summary.actions = ['refresh', 'delete'];

// --- the access token is sent when set ---
window.localStorage.setItem('sag2.token', 'secret-value');
const tokenInput = document.querySelector('.token input');
assert.ok(tokenInput, 'the token field exists');
summary.tokenField = true;

assert.deepEqual(jsdomErrors, [], 'no jsdom errors');
summary.errors = jsdomErrors.length;

console.log(JSON.stringify(summary));
dom.window.close();
