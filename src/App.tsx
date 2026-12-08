import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AssistantRuntimeProvider,
  AuiIf,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useLocalRuntime,
  type ChatModelAdapter,
  type ThreadMessage,
} from '@assistant-ui/react';
import { api, getToken, setToken, type KbFile } from './api';

function textOf(message: ThreadMessage): string {
  return message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// --- chat: assistant-ui primitives, unstyled except for this file's CSS -----

const UserMessage = () => (
  <MessagePrimitive.Root className="msg user">
    <MessagePrimitive.Parts />
  </MessagePrimitive.Root>
);

const AssistantMessage = () => (
  <MessagePrimitive.Root className="msg assistant">
    <MessagePrimitive.Parts />
  </MessagePrimitive.Root>
);

function Thread() {
  return (
    <ThreadPrimitive.Root className="thread">
      <ThreadPrimitive.Viewport className="viewport">
        <AuiIf condition={(s) => s.thread.isEmpty}>
          <p className="empty">上传几份资料，然后直接提问。</p>
        </AuiIf>
        <ThreadPrimitive.Messages>
          {({ message }) => (message.role === 'user' ? <UserMessage /> : <AssistantMessage />)}
        </ThreadPrimitive.Messages>
        <ThreadPrimitive.ViewportFooter className="composer-wrap">
          <ComposerPrimitive.Root className="composer">
            <ComposerPrimitive.Input
              className="composer-input"
              placeholder="向知识库提问…"
              rows={1}
            />
            <AuiIf condition={(s) => !s.thread.isRunning}>
              <ComposerPrimitive.Send className="composer-send">发送</ComposerPrimitive.Send>
            </AuiIf>
            <AuiIf condition={(s) => s.thread.isRunning}>
              <ComposerPrimitive.Cancel className="composer-send">停止</ComposerPrimitive.Cancel>
            </AuiIf>
          </ComposerPrimitive.Root>
        </ThreadPrimitive.ViewportFooter>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
}

// --- knowledge base panel: upload, parse, delete, refresh index ------------

function KnowledgePanel() {
  const [files, setFiles] = useState<KbFile[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setTokenValue] = useState(getToken());
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.listFiles();
      setFiles(result.files);
    } catch (error) {
      setStatus((error as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (file: File) => {
    setBusy(true);
    setStatus(`正在解析 ${file.name}…`);
    try {
      const { file: saved } = await api.upload(file);
      setStatus(`已加入 ${saved.name}，切分为 ${saved.chunks} 段`);
      await load();
    } catch (error) {
      setStatus((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (file: KbFile) => {
    setBusy(true);
    try {
      await api.remove(file.id);
      setStatus(`已删除 ${file.name}`);
      await load();
    } catch (error) {
      setStatus((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    setBusy(true);
    setStatus('正在重新解析并重建索引…');
    try {
      const result = await api.refresh();
      setStatus(`索引已刷新：${result.refreshed} 个文件，${result.chunks} 段`);
      await load();
    } catch (error) {
      setStatus((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="panel">
      <h2>知识库</h2>
      <div className="row">
        <button type="button" onClick={() => inputRef.current?.click()} disabled={busy}>
          上传文件
        </button>
        <button type="button" onClick={() => void refresh()} disabled={busy}>
          刷新索引
        </button>
        <input
          ref={inputRef}
          type="file"
          hidden
          accept=".txt,.md,.markdown,.csv,.json,.log,.yaml,.yml,.xml,.html,.htm,.pdf"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
            event.target.value = '';
          }}
        />
      </div>

      <ul className="files">
        {files.map((file) => (
          <li key={file.id}>
            <span className="name" title={file.name}>
              {file.name}
            </span>
            <span className="meta">
              {file.chunks} 段 · {formatSize(file.size)}
            </span>
            <button type="button" className="link" onClick={() => void remove(file)} disabled={busy}>
              删除
            </button>
          </li>
        ))}
        {files.length === 0 && <li className="none">还没有文件</li>}
      </ul>

      <p className="status">{status}</p>

      <label className="token">
        访问口令
        <input
          type="password"
          value={token}
          placeholder="部署时设置的口令"
          onChange={(event) => {
            setTokenValue(event.target.value);
            setToken(event.target.value);
          }}
        />
      </label>
      <p className="hint">支持 txt / md / csv / json / html / pdf，单个文件不超过 5 MB。</p>
    </aside>
  );
}

export default function App() {
  const adapter = useMemo<ChatModelAdapter>(
    () => ({
      async run({ messages, abortSignal }) {
        const last = messages[messages.length - 1];
        const question = last ? textOf(last) : '';
        const history = messages.slice(0, -1).map((message) => ({
          role: message.role === 'user' ? ('user' as const) : ('assistant' as const),
          content: textOf(message),
        }));
        const { text, sources } = await api.chat(question, history, abortSignal);
        const footer = sources.length > 0 ? `\n\n来源：${sources.join('、')}` : '';
        return { content: [{ type: 'text', text: `${text}${footer}` }] };
      },
    }),
    [],
  );

  const runtime = useLocalRuntime(adapter);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className="app">
        <main className="chat">
          <header className="top">
            <h1>sag2</h1>
            <span>知识库问答</span>
          </header>
          <Thread />
        </main>
        <KnowledgePanel />
      </div>
    </AssistantRuntimeProvider>
  );
}
