// The only place that talks to the Worker API.

export type KbFile = {
  id: string;
  name: string;
  size: number;
  type: string;
  chunks: number;
  updatedAt: string;
};

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

const TOKEN_KEY = 'sag2.token';

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) ?? '';
}

export function setToken(value: string): void {
  if (value) localStorage.setItem(TOKEN_KEY, value);
  else localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(path, { ...init, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`);
  return data as T;
}

export const api = {
  health: () =>
    request<{ ok: boolean; storage: string; files: number; chunks: number }>('/api/health'),

  listFiles: () => request<{ files: KbFile[] }>('/api/files'),

  upload: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ file: KbFile }>('/api/files', { method: 'POST', body: form });
  },

  remove: (id: string) => request<{ deleted: string }>(`/api/files/${id}`, { method: 'DELETE' }),

  refresh: () => request<{ refreshed: number; chunks: number }>('/api/index/refresh', { method: 'POST' }),

  chat: (question: string, history: ChatTurn[], signal?: AbortSignal) =>
    request<{ text: string; sources: string[]; retrieval: 'vector' | 'keyword' | 'none' }>('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ question, history }),
      signal,
    }),
};
