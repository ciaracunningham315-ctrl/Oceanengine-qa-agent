# Golden Eval 评测与反馈闭环

评测工具只依赖 Python 3.9+ 标准库。默认读取项目中的 `data/suite/评测与配置`，可通过 `KB_SUITE_DIR` 或 `--suite` 指定套件。

## 配置与运行

从项目根目录运行。在项目的 `.env` 配置 `DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`DEEPSEEK_API_KEY`，加载后运行评测。

```bash
set -a
source ./.env
set +a
```

裸问和 Harness 的配置须使用同一真实问答模型。裸问只有用户原始问题，使用温度 0，并读取 `HARNESS_MODEL_MAX_TOKENS` 作为生成上限，默认 8,000 token。Harness 通过 `/api/chat` 接收问题、角色、新的会话 UUID。评测只把金标发送给独立的评审调用。使用 `EVAL_JUDGE_BASE_URL`、`EVAL_JUDGE_MODEL`、`EVAL_JUDGE_API_KEY` 可配置独立评审模型。未指定时，评审复用问答模型配置，通过独立的无状态请求执行。评审上限默认 12,000 token，可用 `EVAL_JUDGE_MAX_TOKENS` 调整。局部选题用 `--ids Q01,Q11,Q35` 或题号范围 `--ids Q41-Q45`，并发通过 `--workers` 控制，默认 3。

```bash
python3 eval/eval_runner.py --mode baseline --rules-only --output-dir eval/reports/baseline-raw
python3 eval/eval_runner.py --mode harness --tag v1 --ids Q01,Q11,Q35 --rules-only
python3 eval/eval_runner.py --mode harness --tag v1 --rules-only --output-dir eval/reports/v1-raw
python3 eval/eval_runner.py --mode harness --tag v2 --rules-only --output-dir eval/reports/v2-raw
python3 eval/eval_runner.py --mode closed-loop --rules-only --output-dir eval/reports/closed-raw
```

启动真实 v1 服务后采集 v1。根据 v1 实际缺陷修改并重启服务，再采集 v2。默认 v1 和 v2 都评测全部 45 题，若正在开展较短的修复验证可用相同的 `--ids` 复测，报告会列出共同题数。指定 `--revision` 可额外记录构建版本。比较读入运行前后记录的本地源文件指纹、题集和评分器指纹以及模型配置。

闭环默认采集全部题目的更新前、更新后与回退后回答。Q30 专测 CL02 直接关闭的待确认材料，更新后该题跳过且从未受影响题的分母中剔除。三条金丝雀是 CL01 的 Q44、CL02 的 Q33 与 CL03 的 Q45，缩短跑法时会和 Q41–Q43 一起纳入。场景执行依赖 `GET /api/feedback/status`、`POST /api/feedback/apply` 和 `POST /api/feedback/rollback/:ver`。运行前需活动更新为空，更新及回退回执和恢复状态记在 `feedback.jsonl`。闭环采集从初始态整轮重跑，已落盘的闭环结果可单独补评。

## 独立评分和对比

不带 `--rules-only` 的运行会立即评分。可以先采集真实回答和规则检查结果，之后复用回答单独进行语义评分。

```bash
python3 eval/eval_runner.py --mode score --input eval/reports/baseline-raw --output-dir eval/reports/baseline-scored
python3 eval/eval_runner.py --mode score --input eval/reports/v1-raw --output-dir eval/reports/v1-scored
python3 eval/eval_runner.py --mode score --input eval/reports/v2-raw --output-dir eval/reports/v2-scored
python3 eval/eval_runner.py --mode score --input eval/reports/closed-raw --output-dir eval/reports/closed-scored
python3 eval/eval_runner.py --mode compare --baseline eval/reports/baseline-scored --v1 eval/reports/v1-scored --v2 eval/reports/v2-scored
```

原采集和评分过程都按题追加写入 JSONL，可在中断或调用失败后用相同参数、同一 `--output-dir` 加 `--resume` 补齐。输出包括原始回答与轨迹、规则证据、评审原文和逐维评分。客户端从 7 个维度重新计算加权分，并核对语义评审报告的红线摘录出现在原始回答、引用或轨迹中。缺失回答、上游模型失败或评审失败会独立计数。指标也保留实际分母和覆盖率。对比文件逐题保留 v1/v2 两份实际回答、评分原因和规则证据。

报表汇总可从已有结果离线重算，逐题回答、评审结果和回执原样保留。

```bash
python3 eval/report.py eval/reports/closed-scored
```

```bash
PYTHONPATH=eval python3 -m unittest discover -s eval/tests -v
```
