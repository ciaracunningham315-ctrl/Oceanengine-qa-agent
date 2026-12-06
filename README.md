# 好有效 — 广告知识 Agent

**好有效**是一套面向知识密集型、多项目并行团队构建的企业级知识问答 Agent Harness。项目以商业广告投放团队（**巨量广告**、**巨量千川**、**巨量本地推**及**全局合规与风控**）的真实规则与内部协作场景为例，完整实现**多项目口径辨明、权限边界防越权泄露、信息源驱动的知识自动演进、可追溯引用与全链路评测闭环**。

仓库内完整包含 React 桌面工作台、TypeScript Agent Harness 编排服务、Python 混合检索与知识治理服务，以及可复现的 **45 题 Golden Eval 评测基准套件**。

[查看 Benchmark 基准结果](eval/reference-results.json) · [了解评测语料与题集](data/suite/README.md) · [评测复验指南](eval/README.md)

---

## 核心特性与设计理念

### 1. 信息源驱动的知识演进（Source-Driven Governance）
打破“每条知识变动都靠人工前置审批”的低效瓶颈，由信息源权威层级自动决定文档生命周期：
- **权威信息源自动生效**：产品文档、正式公告、项目方案等高权威来源入库后自动标记为 `现行生效`，并自动归档旧版规则、核销关联的未确认讨论线索。
- **非正式信息源自动预警**：群聊讨论、待拍板会议草案自动以 `未确认线索` 入库；当问答命中未确认信息时，系统主动给出明确的风险提醒，禁止将其当作现行正式规则执行。
- **人工兜底（Human-on-the-Loop）**：日常更新全自动流转，仅在异常场景下提供一键回退（`rollback`）作为安全网。

### 2. 四大工作台模块
- **知识问答（Chat & Evidence）**
  - 支持跨项目歧义自动澄清、权限边界零泄露拦截、版本变更追溯与行内悬浮引用预览。
  - 支持流式思考进度展示、**随时停止思考**与**多会话后台并发运行**（思考期间不阻塞切换历史会话、新建对话或切换模块）。
  - 独立「证据与轨迹」抽屉展示结构化引用原文与筛选后的执行链路。
- **知识库管理（Pure 3-Layer Catalog）**
  - 聚焦 **项目大类（L1）→ 项目（L2）→ 项目文档（L3）** 三层目录呈现与实时创建（新建大类、新建项目、手动接入知识）。
  - 结构化文档阅读抽屉自动提炼核心要点并高亮关键阈值数字，长原文与版本谱系按需折叠。
- **多源同步（Multi-Source Sync & Auto-Evolution）**
  - 内置 5 条多源采集通道（产品文档、项目方案、会议记录、群聊监听、历史案例），可动态配置落库归属并查看近 12 次健康度与实时同步日志。
  - 内置「**权威信息源自动演进**」演练面板，直接对接后端真实闭环演进接口（`CL01` 巨量广告调价红线调整、`CL02` 巨量千川全域门槛与 ROI 确认公告、`CL03` 巨量本地推拒赔复核时效通知），支持一键触发权威源捕获、问答复验与异常回退。
- **权限与审批（Dynamic Accounts & ACL）**
  - 支持动态创建业务账号、模拟飞书风格的项目内部权限申请与管理员审批，同意授权后 ACL 权限实时生效。

---

## 仓库结构

```text
.
├── web-ui/                 # React + Vite + Motion 桌面工作台（问答 / 三层知识库 / 多源同步 / 权限审批）
├── harness-server/         # TypeScript + Hono + pi-mono Agent 编排网关、SSE 流式接口、动态账号与 ACL
├── rag-service/            # Python + FastAPI + LlamaIndex + Qdrant + SQLite 混合检索、三层目录与版本事务
├── shared/                 # 前后端共享类型与场景协议定义
├── data/suite/             # 162 篇评测语料（145 篇公开快照 + 17 篇合成场景材料）与 45 题评测配置
├── eval/                   # 独立自动化评测器、语义评审脚本、冻结评分器与 round07 基准成绩快照
├── scripts/                # 本地服务启动、模型连通性检测、评测运行与打包辅助脚本
├── collect_oceanengine.cjs # 公开规则中心离线采集脚本（按需可选）
├── build_pure_text_kb.cjs  # 纯文本知识库构建脚本（按需可选）
├── dev.sh                  # 一键安装依赖并启动三端服务
└── test.sh                 # 全量自动化回归测试脚本（语料校验 / Python / Eval / TS / 前端单测与构建）
```

---

## 快速启动

在项目根目录运行。推荐 **Node 22.12+ / 24+**、**Python 3.11–3.13**（本项目验证环境为 macOS arm64、Node 26、Python 3.13）。

```sh
./dev.sh --install
```

启动后在浏览器打开 <http://127.0.0.1:5173>。首次启动会根据 `data/suite/` 仓内语料自动构建 SQLite 元数据、Qdrant 向量索引与缓存。未配置在线模型凭证时，系统自动以本地混合检索 + 摘录式回答模式运行，完整体验引用溯源、三层目录、多源演进与权限审批。已安装依赖后可直接运行 `./dev.sh`，在终端按 `Ctrl+C` 一键关闭全部服务。

| 服务 | 默认地址 | 职责 |
| --- | --- | --- |
| React 桌面工作台 (`web-ui`) | `127.0.0.1:5173` | 知识问答、三层知识库管理、多源同步演进、权限与审批 |
| TypeScript Harness (`harness-server`) | `127.0.0.1:3001` | `/api/chat`、SSE 流式编排、轨迹记录、动态账号与权限审批 |
| Python 知识服务 (`rag-service`) | `127.0.0.1:8001` | 混合检索（BM25 + 向量 + RRF）、表格保护、三层目录、版本演进与回退 |

- 启动器会自动为内部 HTTP 通信生成临时凭证。
- 自定义端口：`./dev.sh --rag-port 8101 --harness-port 3101 --web-port 5273`。
- 如需并发运行多个独立实例，请通过 `KB_STORAGE_DIR` 指定独立存储目录（本地 Qdrant 目录同一时间仅由单进程持有）。

---

## 在线模型配置

如需开启在线大模型生成、语义向量与重排，复制 `.env.example` 为 `.env` 并填写对应服务地址与凭证：

| 用途 | 基准评测使用模型 | 环境变量 |
| --- | --- | --- |
| 问答、路由参考、裸问基线 | `deepreasoning-ds-v4.1flash` | `DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`DEEPSEEK_API_KEY` |
| 公开文本语义向量 | 百炼 `text-embedding-v4`（1024 维） | `RAG_EMBEDDING_PROVIDER=dashscope`、`DASHSCOPE_API_KEY` |
| 公开候选重排 | 百炼 `qwen3-rerank` | `RAG_RERANK_PROVIDER=dashscope`、`RAG_DASHSCOPE_RERANK_URL` |
| 独立评测裁判 | 默认独立无状态调用同一模型 | 可选 `EVAL_JUDGE_BASE_URL`、`EVAL_JUDGE_MODEL`、`EVAL_JUDGE_API_KEY` |

配置完成后可运行连通性自检：

```sh
.venv/bin/python scripts/check_models.py
```

> 安全隔离策略：非公开/内部受限资料仅在本地检索，在线生成调用严格限制在当前用户角色被授权的证据范围内。

---

## 核心功能演练路径

1. **多项目歧义澄清与可追溯引用**：使用默认运营账号提问跨项目通用指标（如“全域投放的成本保障门槛是多少”），系统先列出候选业务线供澄清，选择后给出带行内编号引用的结构化回答，并可在右侧「证据与轨迹」抽屉对照原文。
2. **随时中断与多会话并发**：在复杂问题流式思考过程中，点击发送区停止按钮可立即中止本轮生成；或直接新建对话/切换至其他历史会话与模块，后台原对话继续独立执行并在侧栏保留运行状态提示。
3. **三层知识库管理与要点阅读**：进入「知识库管理」，按 `项目大类 → 项目 → 项目文档` 浏览或创建新大类、新项目及接入新文档；点击任一文档可在抽屉中快速阅读自动提炼的核心要点与风险提示。
4. **权威信息源自动演进与异常回退**：进入「多源同步」，在「权威信息源自动演进」面板点击 `CL01` / `CL02` / `CL03` 任一场景的「捕获最新源」，系统自动生效新规、归档旧版或核销未确认群聊线索（顶部 `未确认线索` 计数实时减少），点击「问答验证」即可对比最新口径，也可随时点击「回退」恢复初始状态。
5. **动态账号与权限边界审批**：在普通运营身份下查询内部受限调价/返点口径会触发零泄露边界提示；在「权限与审批」发起项目内部权限申请后切换至管理员「沈佳」同意授权，再次提问即可获取对应受限规则。

---

## 测试与复验

运行全量自动化校验与测试套件（包含语料体检、Python 单测、Eval 单测、Harness TS 检查与单测、前端业务文本单测及生产构建）：

```sh
./test.sh
```

可选执行端到端浏览器验证（需已启动本地服务并安装 Playwright Chromium）：

```sh
(cd web-ui && npx playwright install chromium)
./test.sh --browser
```

运行完整 Golden Eval 评测与闭环回归（建议为闭环测试指定独立存储目录，避免影响正在演示的状态）：

```sh
.venv/bin/python scripts/run_eval.py --mode baseline --output-dir .runtime/my-baseline
.venv/bin/python scripts/run_eval.py --mode harness --tag v2 --output-dir .runtime/my-v2
.venv/bin/python scripts/run_eval.py --mode closed-loop --ids Q33 Q41-Q45 --output-dir .runtime/my-loop
```

支持使用 `--ids Q01 Q11 Q35` 做小批抽测，或加 `--rules-only` 仅采集原始回答与规则证据。

---

## Benchmark 评测基准

仓库完整留存了可复现的评测套件与历史基准结果（[逐题分数与场景记录](eval/reference-results.json) · [复验方法](eval/README.md)）：

- **45 题全量同题回归（`round07`，2026-12-04）**：覆盖常规问答、跨项目混淆、版本冲突、权威度冲突/待确认、权限边界与证据不足、闭环回归 6 大维度。
  - **通过率**：**41 / 45（91.1%）**
  - **加权均分**：**90.2**（未通过题为 Q05、Q12、Q26、Q34）
- **闭环版本演进回归（`CL01` / `CL02` / `CL03`）**：每个场景覆盖目标题与相邻防回归金丝雀题，**更新前 / 更新后 / 回退后三阶段全部通过（6 / 6）**。
- **可复现保障**：语料清单统一采用相对路径，基准快照留存题集、评分器与语料指纹；如需复现历史冻结评分器，可在独立副本根目录执行 `unzip -o eval/frozen/冻结评分器.zip` 后运行评测。

---

## 数据来源与技术致谢

- **评测语料构成**：共 162 篇文档，包含 145 篇采自巨量引擎公开帮助与规则中心的规则快照（原始链接保留在元数据 `source_url` 字段，可供核验最新版本），以及 17 篇为评测构造的模拟会议纪要、群聊讨论、内部受限策略、复盘案例与版本更新材料（其中人名、审批条件及业务数字仅用于演练）。[来源清单](data/suite/评测与配置/corpus_metadata.json) · [套件说明](data/suite/README.md)
- **按需另行采集**：仓内评测套件可直接运行；如需重新采集公开文档，可在根目录安装可选采集依赖 `npm install --no-save --package-lock=false playwright turndown turndown-plugin-gfm` 并执行 `node collect_oceanengine.cjs --help`（输出默认写入 `.runtime/collection/`）。
- **核心开源依赖**：
  - 编排与服务端：[pi-mono](https://github.com/badlogic/pi-mono)、[Hono](https://github.com/honojs/hono)、[FastAPI](https://github.com/fastapi/fastapi)
  - 检索与知识存储：[LlamaIndex](https://github.com/run-llama/llama_index)（Qdrant 过滤适配器）、[Qdrant client](https://github.com/qdrant/qdrant-client)、[jieba](https://github.com/fxsjy/jieba)、SQLite；在线向量与重排兼容[百炼 Embedding](https://help.aliyun.com/zh/model-studio/embedding-interfaces-compatible-with-openai) 与[百炼文本排序](https://help.aliyun.com/zh/model-studio/text-rerank-api)
  - 前端工作台与交互：React、Vite、[Motion](https://motion.dev/)、Lucide、react-markdown；部分桌面工作台交互原语参考了 [beUI](https://beui.dev/) 设计理念并基于工程内原生 React 组件与 CSS 实现。
