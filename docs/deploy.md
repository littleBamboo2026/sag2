# sag2 部署

日期：2026-12-08 · 生产地址：<https://sag2-7g0.pages.dev>

## 1. 资源清单

| 资源 | 名称 / 标识 | 用途 |
|---|---|---|
| Pages 项目 | `sag2`（`sag2-7g0.pages.dev`） | 静态前端 + `/api/*` Functions |
| D1 数据库 | `sag2-kb`（`320d9904-2e5d-4af5-84c8-cf0c580442c0`，APAC） | 文件记录与解析文本 |
| Vectorize 索引 | `sag2-kb`（384 维，cosine） | 文本段向量 |
| Workers AI | 绑定 `AI` | 嵌入与回答 |
| 密钥 | `SAG2_TOKEN` | `/api/*` 的访问口令 |

账号没有 `workers.dev` 子域（`GET /accounts/{id}/workers/subdomain` 失败），
所以用 Pages + Functions 而不是独立 Worker：一次部署同时带静态资源和 API。

## 2. 命令

```bash
npm install
npx wrangler d1 execute sag2-kb --remote --file=schema.sql       # 首次建表
npx wrangler pages project create sag2 --production-branch=main  # 首次建项目
npx wrangler pages secret put SAG2_TOKEN --project-name=sag2     # 设置访问口令
npm run build
npx wrangler pages deploy ./dist --project-name=sag2 --branch=main
```

`wrangler pages deploy` 会自动编译 `functions/` 并上传 Functions bundle。

## 3. 线上实测

| 项 | 结果 |
|---|---|
| `/` 与静态资源 | 200，标题 `sag2 · 知识库问答` |
| 未知路径 `/nope/deep` | 404（自带 `public/404.html`） |
| 无口令 / 错误口令 | 401 / 401 |
| `GET /api/health` | `{"ok":true,"storage":"d1","files":0,"chunks":0}` |
| 上传 163 800 字节 txt | 201，82 段，size 与本地字节数一致 |
| 上传后立刻列表 | 1 个文件（D1 强一致；KV 时代这里返回空） |
| 上传 PDF（599 字节） | 201，1 段，PDF 文本提取在 Workers 运行时可用 |
| 上传后立刻提问 | `retrieval: keyword`，来源 `sag2-policy.md`，回答「员工每年有十五天带薪年假 [1]。」 |
| 刷新索引 | `{"refreshed":2,"chunks":83}` |
| 删除后 | `/api/health` 归零，D1 `files`/`chunks` 行数为 0 |
| 孤儿向量 | 已清空，索引查询 0 匹配 |

## 4. 已知限制

- **Vectorize 写入延迟**：upsert 后 1–3 分钟才可被查询；期间提问走关键词回退。
  写入未落地时的删除是空操作，所以删除后可能残留向量——由「只引用仍存在的文件」这条规则兜底。
- **R2 未启用**：原文件不保存。要留存原文件，先在控制台启用 R2，再在 `upload` 里加一次写入。
- **浏览器画面未验证**：本机无浏览器与 GPU。已用 jsdom 挂载构建产物，验证挂载、提问渲染、
  刷新与删除（`npm run test:ui`）；真实 GPU 渲染与鼠标操作仍需人工确认。
