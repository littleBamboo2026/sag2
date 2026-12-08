# sag2 设计

日期：2026-12-08 · 状态：已实现并上线

## 1. 目标

一个最精简的知识库问答界面：能上传文件、解析、删除，能主动刷新索引，能就资料提问。
其余一律不做：没有多用户、没有会话历史、没有原文件下载、没有管理后台。

## 2. 界面

用 assistant-ui 的 primitives（无样式层）自己拼，不引入它的 styled elements：

| 区域 | 用到的 primitive | 说明 |
|---|---|---|
| 对话区 | `ThreadPrimitive.Root` / `Viewport` / `Messages` / `ViewportFooter` | 消息列表与自动滚动 |
| 消息 | `MessagePrimitive.Root` / `Parts` | 用户与助手气泡 |
| 输入 | `ComposerPrimitive.Root` / `Input` / `Send` / `Cancel` | 回车发送，运行中可停止 |
| 条件渲染 | `AuiIf` | 空线程提示、发送/停止切换（取代已弃用的 `ThreadPrimitive.If`） |
| 运行时 | `useLocalRuntime(adapter)` + `AssistantRuntimeProvider` | 适配器是一个 `fetch('/api/chat')` |

右侧知识库面板是普通 React，不属于 assistant-ui：上传按钮、文件列表（名称、段数、大小、删除）、
「刷新索引」按钮、状态行、访问口令输入框。

适配器把最后一条用户消息作为 `question`，之前的消息作为 `history` 发给 `/api/chat`，
把返回的 `text` 加上「来源：…」脚注后作为一条文本消息交回 assistant-ui。

## 3. 数据流

上传：`multipart file` → 按扩展名解析成文本 → 切分（800 字，120 字重叠）→ 写 D1（记录 + 每段一行）
→ Workers AI 批量嵌入（每批 32）→ Vectorize upsert（每批 500）。

提问：问题嵌入 → Vectorize Top-4 → 过滤掉记录已不存在的向量 → 若为空，回退到 D1 关键词检索
→ 组装「资料 + 问题」→ Workers AI 生成回答 → 返回 `{ text, sources, retrieval }`。

刷新索引：遍历 D1 里的文件 → 读出已存文本段 → 删除旧向量 → 重新嵌入并写入 → 更新段数与时间。

## 4. 存储选型（含实测依据）

用户要求「用 cfat 在 Cloudflare 里找放知识库文件的合适地方」。结论与证据：

| 候选 | 实测结果 | 结论 |
|---|---|---|
| **R2** | `GET /accounts/{id}/r2/buckets` 返回 `10042 Please enable R2 through the Cloudflare Dashboard`；S3 端点不可达 | **最合适放原文件，但账号未启用**，需要在控制台启用（可能要绑支付方式） |
| **KV** | 上传成功（201）后立刻 `GET /api/files` 返回空列表；命名空间已删除 | 列表最终一致，不适合「上传后马上要看到」 |
| **D1** | 上传后立刻列表可见；删除后行数归零 | 采用：文件记录 + 解析文本 |
| **Vectorize** | upsert 后 1–3 分钟才可被查询到；写入未落地时发出的 `deleteByIds` 是空操作 | 采用：向量索引，但必须配两道防线 |

两道防线：

1. **孤儿过滤**：检索结果按 `fileId` 回查 D1，记录已不存在就不引用。
   实测遇到过：切换存储前上传的文件向量仍在，回答引用了已删除的文件。
2. **关键词回退**：向量没命中时扫描 D1 里的文本段（最多 500 段）按词项重合打分，
   保证上传完立刻提问也能回答（响应里的 `retrieval` 字段标明走的是 `vector`、`keyword` 还是 `none`）。

原文件目前不保存，只保存解析出的文本；启用 R2 后，在 `upload` 里加一次 `env.ORIGINALS.put()`
即可补上原文件留存，检索与删除逻辑不变。

## 5. 模型

| 用途 | 模型 | 说明 |
|---|---|---|
| 嵌入 | `@cf/baai/bge-small-en-v1.5` | 384 维，与 Vectorize 索引维度一致 |
| 回答 | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | 中文效果好；实测可用 |

选型实测：`@cf/meta/llama-3.1-8b-instruct` 已返回 `5028 … deprecated`；
`@cf/qwen/qwen3-30b-a3b-fp8` 已弃用；`@cf/google/gemma-3-12b-it` 账号无权。
**换模型前先用一次真实推理验证**，不要只看文档。

## 6. 接口

| 方法与路径 | 作用 |
|---|---|
| `GET /api/health` | 存储类型、文件数、段数、上限 |
| `GET /api/files` | 文件列表（不含文本） |
| `POST /api/files` | 上传一个文件（multipart 字段 `file`） |
| `DELETE /api/files/:id` | 删除文件、文本与向量 |
| `POST /api/index/refresh` | 重建向量索引 |
| `POST /api/chat` | `{ question, history? }` → `{ text, sources, retrieval }` |

设置 `SAG2_TOKEN` 后所有 `/api/*` 都需要 `Authorization: Bearer <口令>`；未设置则开放。

## 7. 限制与未做

- 共享口令，不是多用户；口令存在浏览器 `localStorage`。
- 不支持 docx / xlsx（Workers 运行时里没有可靠的解析器）。
- 上限：单文件 5 MB、50 个文件；关键词回退最多扫描 500 段。
- 切分参数变化后需要重新上传（已存的是切好的文本段）。
- 浏览器端画面：本机无浏览器与 GPU。已用 jsdom 挂载构建产物验证挂载、提问、刷新、删除
  （`npm run test:ui`）；真实 GPU 渲染与鼠标操作仍需人工在浏览器里确认。
