# 阅译 · 私有学术文献研读工作台

面向个人学术精读的私有双栏文献工作台。前端基于 Next.js 16 + KaTeX，后端基于 Python FastAPI + Google ADK + Gemini Live 1，单容器全栈部署在 Google Cloud Run（`us-central1`），配合私有 Google Cloud Storage（GCS）与 Cloud Firestore 实现多设备实时同步，并通过 Cloudflare Zero Trust Access 边缘网关与容器内 RSA JWKS 签名校验双重保护私有访问。

## 核心能力

- **私有在线与个人额度托管**：通过 Cloudflare Access 登录本人账号后即可在电脑、平板与手机端访问；大模型额度统一在服务端 GCP Secret Manager（`GEMINI_API_KEY`）或 GCP 项目原生额度（`GOOGLE_GENAI_USE_ENTERPRISE=TRUE`）托管，无需在各终端手填 API Key 或加密同步口令。
- **云端文献库与一键导入**：支持本地 PDF 上传、ArXiv 编号 / 链接自动抓取（自动提取标题、作者、摘要、分类标签与章节目录 TOC），PDF 原文件存入私有 GCS 并在浏览器 IndexedDB 本地缓存，支持待读/在读/已归档筛选、自定义标签与全文检索。
- **学术排版与视觉公式 OCR**：译文与对话全面支持 LaTeX 数学公式（`remark-math` + `rehype-katex`）与参考文献编号保留；扫描页或复杂公式页直接使用内置 Gemini 多模态视觉引擎还原 Markdown + LaTeX。
- **Google ADK 多智能体研读**：支持每篇文献创建多个独立持久化对话线程；内置论文结构化拆解子智能体、全文跨页检索、跨文献库检索、ArXiv / Semantic Scholar 引文查证、Google Search 联网查证、自动写入云端书摘批注及控制阅读器自动跳页高亮。
- **Gemini Live 1 实时语音与页面视觉伴读**：基于 ADK `Runner.run_live()` 与 `gemini-live-1`（`v1beta`），支持 16kHz 麦克风采集、24kHz 无缝语音播放、随时打断（Barge-in）、实时双语滚动字幕、翻页自动同步 PDF 页面画面讲图表公式，以及语音触发翻页与记笔记。

## 本地开发

需要 Node.js 22+、Python 3.12+ 与 `uv`。

1. 复制 `.env.example` 为 `.env.local`，保持 `ENV=development`、`STORAGE_BACKEND=local`、`DEV_AUTH_EMAIL=dev@localhost`，并填入 `GEMINI_API_KEY`。
2. 安装依赖并启动前后端：

```powershell
npm install
uv --directory backend sync --python 3.12 --dev

# 终端 1：启动 Python FastAPI + ADK 后端 (http://127.0.0.1:8000)
npm run dev:backend

# 终端 2：启动 Next.js 开发前端 (http://localhost:3000)
npm run dev
```

常用校验命令：

```powershell
npm run typecheck
npm run lint
npm test
$env:NEXT_STATIC_EXPORT="1"; npm run build:static

uv --directory backend run ruff check .
uv --directory backend run mypy app
uv --directory backend run pytest -q
```

## Google Cloud 初始化与 GitHub Actions CI/CD

1. 执行幂等初始化脚本创建 Artifact Registry、私有 GCS 桶、Firestore Native 数据库、`GEMINI_API_KEY` Secret 槽位以及 GitHub OIDC Workload Identity Federation 无密钥部署绑定：

```powershell
.\scripts\bootstrap-gcp.ps1 -ProjectId "<你的GCP项目ID>" -Region "us-central1" -GithubRepo "NBananapie/aibooktranslator"
```

2. 写入 Gemini API Key 到 GCP Secret Manager：

```powershell
"你的GEMINI_API_KEY" | gcloud secrets versions add GEMINI_API_KEY --data-file=-
```

3. 在 Cloudflare Zero Trust 控制台为 `aitranslator.justganit.com` 创建 Access Application（仅放行你的邮箱），并将脚本输出的变量（含 `CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD`、`ALLOWED_USER_EMAILS`）填入 GitHub 仓库 `Settings -> Secrets and variables -> Actions -> Variables`。
4. 推送至 `main` 分支后，GitHub Actions（[.github/workflows/ci.yml](.github/workflows/ci.yml)）将自动执行前后端质量门禁、多阶段构建推送镜像、部署 Cloud Run 并执行 `/api/health` 与未授权拦截冒烟校验。

## 许可证

MIT，见 [LICENSE](./LICENSE)。
