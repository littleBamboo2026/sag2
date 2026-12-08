// Cloudflare Pages Function: every /api/* request goes to the Worker logic in
// worker/index.js, so the same code runs under Pages and under Workers.

import { handle } from '../../worker/index.js';

export async function onRequest(context) {
  return handle(context.request, context.env);
}
