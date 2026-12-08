# sag2

最精简的知识库问答：左边一个 assistant-ui 对话区，右边一个知识库面板（上传、解析、删除、刷新索引）。

- 线上地址：<https://sag2-7g0.pages.dev>
- 部署：Cloudflare Pages（静态前端 + `/api/*` Functions）
- 存储：D1（文件记录与解析文本）+ Vectorize（向量索引）+ Workers AI（向量与问答）

## 功能

| 能力 | 说明 |
|---|---|
| 上传 | txt / md / markdown / csv / json / log / yaml / yml / xml / html / pdf，单文件 ≤ 5 MB，最多 50 个 |
| 解析 | 按扩展名判断类型；PDF 用 unpdf 提取文字，HTML 去标签与脚本 |
| 删除 | 同时删除 D1 记录、解析文本和该文件的向量 |
| 刷新索引 | 按已存文本重新嵌入并重建向量索引（向量丢失或换模型后使用） |
| 问答 | 向量检索 Top-4 → Workers AI 回答，只依据资料作答，并附来源文件名 |
| 访问口令 | 设置 `SAG2_TOKEN` 后，所有 `/api/*` 都需要 `Authorization: Bearer <口令>` |

原文件不落盘：只保存解析出的文本。启用 R2 后可以补上原文件留存（见 `docs/design.md` §4）。

## 本地

```bash
npm install
npm test            # 四个检查脚本：切分、解析、关键词检索、Worker API
npm run typecheck   # tsc --noEmit
npm run test:ui     # 构建后在 jsdom 里挂载真实产物，驱动一次提问（无浏览器时的界面验证）
npm run build       # 产物在 dist/
npm run dev         # Vite 开发服务器，/api 代理到 127.0.0.1:8787（另开 npx wrangler dev）
```

## 部署

```bash
npx wrangler d1 execute sag2-kb --remote --file=schema.sql        # 首次
npx wrangler pages secret put SAG2_TOKEN --project-name=sag2      # 访问口令
npm run build && npx wrangler pages deploy ./dist --project-name=sag2 --branch=main
```

细节与线上验证记录见 `docs/deploy.md`；存储选型与实测依据见 `docs/design.md`。

## 目录

```
src/            前端：App.tsx（assistant-ui 线程 + 知识库面板）、api.ts、styles.css
worker/         后端逻辑：index.js（路由）、db.js（D1）、chunk.js、parse.js、keyword.js
functions/api/  Pages Functions 入口，转发到 worker/index.js
tests/          Node 检查脚本，不需要网络
```
