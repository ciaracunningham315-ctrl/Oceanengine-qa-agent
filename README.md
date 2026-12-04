# 知序 · 团队知识问答 Harness

知序让多项目团队在各自的资料和权限范围内问答。它以巨量广告、千川和本地推的规则为例：当用户只问“全域投放的成本保障门槛是多少”时，系统可以先澄清项目，再用引用指出答案出自哪一版文档。工作台也支持在同一问题上比较规则更新前、更新后及回退后的回答。

仓库包含本地工作台、问答和检索服务，以及为本项目构建的 45 题评测套件。[查看评测结果](eval/reference-results.json) · [了解语料和题集](data/suite/README.md)

## 启动

在项目根目录运行。推荐 Node 22.12+ 或 24+、Python 3.11–3.13。本项目实际验证环境为 macOS arm64、Node 26、Python 3.13。

```sh
./dev.sh --install
```

启动后打开 <http://127.0.0.1:5173>。第一次启动会根据仓内语料建立 SQLite 元数据、Qdrant 索引和向量缓存。没有配置模型凭证时，可以使用本地检索、摘录式回答、引用和版本演练。已安装依赖时直接运行 `./dev.sh`，在原终端按 Ctrl+C 可一起关闭三个服务。

| 服务 | 默认地址 | 用途 |
| --- | --- | --- |
| React 工作台 | 127.0.0.1:5173 | 角色切换、问答、引用和知识更新 |
| TypeScript Harness | 127.0.0.1:3001 | `/api/chat`、SSE、会话轨迹和反馈 |
| Python 知识服务 | 127.0.0.1:8001 | 文档索引、检索、版本管理、审计与回退 |

启动器为内部 HTTP 调用生成临时凭证。更换端口可使用 `./dev.sh --rag-port 8101 --harness-port 3101 --web-port 5273`。另起一个实例时指定不同的 `KB_STORAGE_DIR`，每个本地 Qdrant 目录同时只由一个进程打开。

工作台支持 Enter 发送、Shift + Enter 换行。对话记录按演示角色存于当前浏览器，侧栏按最近发消息的日期分组。问答服务根据问题内容确定业务线。

## 模型配置

启用在线生成时，复制 `.env.example` 为 `.env`，填写自己可访问的 Chat Completions 服务地址、模型 ID 和对应的凭证。在线向量与重排可以分别开启。

| 用途 | 历史评测使用的模型 | 配置 |
| --- | --- | --- |
| 问答、路由参考、裸问 | `deepreasoning-ds-v4.1flash` | `DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`DEEPSEEK_API_KEY` |
| 公开文本语义向量 | 百炼 `text-embedding-v4`，1024 维 | `RAG_EMBEDDING_PROVIDER=dashscope`、`DASHSCOPE_API_KEY` |
| 公开候选重排 | 百炼 `qwen3-rerank` | `RAG_RERANK_PROVIDER=dashscope`、`RAG_DASHSCOPE_RERANK_URL` |
| 评测裁判 | 默认同一模型的独立请求 | 可用 `EVAL_JUDGE_BASE_URL`、`EVAL_JUDGE_MODEL`、`EVAL_JUDGE_API_KEY` 单独设置 |

三项在线服务配置完成后，运行 `.venv/bin/python scripts/check_models.py` 可以分别检查问答、向量和重排接口。非公开资料在本地检索。启用在线问答后，用于生成的模型会收到当前演示角色可访问的证据。界面显示本轮生成方式和筛选后的轨迹。

## 现场演示

1. 保持“通用运营”，点“辨明项目”。系统列出候选项目，点“巨量本地推”，再展开答案引用，对照原文。
2. 新建对话，点“查看访问边界”。普通运营应得到联系权限负责人的指引；同时查看右侧引用和轨迹。
3. 选择“巨量广告运营”，打开“知识更新”。在“巨量广告调价规则”点“复问当前规则”，保留旧版回答。
4. 点“应用更新”，再点“复问当前规则”，对照每天两次与每天一次、单次幅度不超过 15% 的内部口径。核对平台官方规则的引用，然后点“回退此更新”恢复初始状态。
5. 在“知识更新”下方展开“录入项目资料”，输入标题和项目会议结论或待确认讨论。成功后复制返回的文档 ID，回到问答页查询刚录入的主题。

每次复问均请求问答服务。比较面板最多保留本次演练相邻的两次回答。Q41 与 Q44 的正式闭环记录由独立评测器生成。预置三个场景用于演示，本机角色选择器模拟可信身份；部署到共享环境前需要接入登录、组成员映射和写入审批。

## 开发与复验

- `data/suite/知识库语料/` 与 `data/suite/评测与配置/` 是本项目构建的评测套件。服务读取文档、元数据、项目注册表和更新定义，独立评测器读取问题、标准答案和评分配置。
- `rag-service/` 保存切片、检索、来源权限和版本事务。运行数据保存在 `rag-service/storage/`，可用 `KB_STORAGE_DIR` 切换。
- `harness-server/src/` 保存路由、证据校验、提示词、有界工具编排与 HTTP/SSE；`shared/` 导出界面复用的公共协议。
- `web-ui/` 是 React 工作台。公开轨迹持久化在 `harness-server/logs/traces.jsonl`，可用 `HARNESS_TRACE_PATH` 切换。
- `eval/` 独立记录每题原始回答、来源、动作、耗时、评分理由、失败与状态回执。

```sh
./test.sh
# 需要已启动的服务及 Playwright Chromium
(cd web-ui && npx playwright install chromium)
./test.sh --browser
# 裸问、评测与闭环。使用独立知识库运行闭环，避免与正在演示的用户同时变更版本。
.venv/bin/python scripts/run_eval.py --mode baseline --output-dir .runtime/my-baseline
.venv/bin/python scripts/run_eval.py --mode harness --tag v2 --output-dir .runtime/my-v2
.venv/bin/python scripts/run_eval.py --mode closed-loop --ids Q33 Q41-Q45 --output-dir .runtime/my-loop
```

指定 `--ids Q01 Q11 Q35` 可做小批抽测，`--rules-only` 只采集运行结果和规则证据；正式质量分数来自额外的评审。评测需按相同语料、模型参数和知识状态对比。更新激活与回退会写入审计记录。

## 数据与依赖来源

语料包含 145 篇取自巨量引擎公开帮助与规则中心的规则快照，原始地址保存在元数据的 `source_url` 字段中。可用该字段核对发布方的原文和最新版本。其余 17 篇由项目为评测构造，包括 14 篇模拟会议、群聊、受限策略和案例，以及 3 篇模拟版本更新。模拟材料中的人名、审批条件和业务数字仅用于演练。[来源清单](data/suite/评测与配置/corpus_metadata.json) · [套件说明](data/suite/README.md)

问答运行时依赖 [pi-mono](https://github.com/badlogic/pi-mono)、[Hono](https://github.com/honojs/hono)；知识服务使用 [LlamaIndex](https://github.com/run-llama/llama_index) 的 Qdrant 过滤适配器、[FastAPI](https://github.com/fastapi/fastapi)、[Qdrant client](https://github.com/qdrant/qdrant-client)、[jieba](https://github.com/fxsjy/jieba) 与 SQLite；界面使用 React、Vite、Lucide、react-markdown。向量与重排协议参见[百炼 Embedding](https://help.aliyun.com/zh/model-studio/embedding-interfaces-compatible-with-openai) 和[百炼文本排序](https://help.aliyun.com/zh/model-studio/text-rerank-api)。

## Benchmark

2026 年 12 月 4 日留存的 `round07` 同题回归覆盖 45 题，通过 41 题（91.1%），均分 90.2。四道未通过题为 Q05、Q12、Q26、Q34。三个更新场景各检查一道目标题和一道相邻题，更新前、更新后和回退后的三个阶段均通过 6/6。复测时可对照逐题结果，并记录使用的服务、模型与数据版本。[逐题分数与场景记录](eval/reference-results.json) · [复验方法](eval/README.md)

整理后的语料清单使用套件相对路径。成绩摘要保留历史评测的题集、评分器、语料清单指纹，并列出可迁移清单的新指纹。使用历史评分器时，在独立工程副本根目录执行 `unzip -o eval/frozen/冻结评分器.zip` 后运行评测。

运行问答与评测可直接使用仓内套件。另行采集时，先在工程根目录安装采集依赖 `npm install --no-save --package-lock=false playwright turndown turndown-plugin-gfm`，再运行 `npx playwright install chromium`。两份采集脚本通过 `KB_MATERIALS_DIR` 选择目录，默认使用 `.runtime/collection/`。其中 `原始文档/` 存放自备种子，`全文文档/` 和 `纯文本知识库/` 存放采集输出。`node collect_oceanengine.cjs --help` 查看选项，`--plan` 离线检查已有种子。

本次实现使用 LlamaIndex 的 Qdrant 过滤适配器，其 IN 操作映射为 Qdrant 的 MatchAny。中文 BM25、加权倒数排名融合、表格保护和版本治理在工程内实现。问候和常见投放指标等通用问题直接回答。业务问题由网关选择工具，模型按本轮允许的证据生成。SSE 在处理期间发送业务进度，在权限与引用核验完成后分段发送答案，最后返回完整结果。

桌面工作台的提示输入和证据抽屉参考了 [beUI 交互组件](https://beui.dev/)；实际界面采用工程内的 React 组件和 CSS。
