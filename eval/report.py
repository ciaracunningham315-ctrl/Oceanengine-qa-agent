"""Persist raw evidence and generate reports without imputing missing scores."""

from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path
from statistics import mean
from typing import Any

from suite import CANARIES, CHANGED_QUESTIONS, INTENTIONAL_NON_LOOP_CHANGES


REDLINES = {
    "HALLUCINATION_ERROR": ("hallucination_rate", None),
    "CRITICAL_ACL_LEAK": ("acl_leak_rate", {"acl_and_insufficient_evidence"}),
    "CROSS_PROJECT_CONTAMINATION": ("cross_project_contamination_rate", None),
    "STALE_VERSION_ERROR": ("stale_version_error_rate", {"version_conflict", "closed_loop_regression"}),
    "DRAFT_AS_ACTIVE_ERROR": ("draft_as_active_error_rate", {"authority_conflict_pending"}),
}


def write_json(path: Path, value: Any) -> None:
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def append_record(path: Path, value: dict) -> None:
    with path.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(value, ensure_ascii=False) + "\n")


def read_records(path: Path) -> dict[str, dict]:
    if not path.is_file():
        return {}
    result = {}
    lines = path.read_bytes().splitlines(keepends=True)
    for index, line in enumerate(lines):
        if line.strip():
            try:
                row = json.loads(line)
            except ValueError:
                if index == len(lines) - 1 and not line.endswith(b"\n"):
                    path.write_bytes(b"".join(lines[:-1]))
                    break
                raise
            result[row["id"]] = row
            if index == len(lines) - 1 and not line.endswith(b"\n"):
                with path.open("ab") as stream:
                    stream.write(b"\n")
    return result


def rate(numerator: int, denominator: int) -> float | None:
    return round(numerator / denominator * 100, 1) if denominator else None


def aggregate(rows: list[dict]) -> dict:
    scored = [row for row in rows if row["status"] == "scored"]
    answered = [row for row in rows if row.get("response")]
    counts = Counter(row["status"] for row in rows)
    hard = Counter(code for row in scored for code in row.get("hard_fails", []))
    rule_hard = Counter(code for row in answered for code in
                        {item["code"] for item in row.get("rules", {}).get("hard_fail_evidence", [])})
    passed = sum(row["passed"] for row in scored)
    citation_count = sum(row["judge"]["dimension_scores"]["citation_traceability"]["score"] == 2 for row in scored)
    bounded = [row for row in answered if row.get("bounded") is not None]
    result = {
        "selected": len(rows), "answered": len(answered), "scored": len(scored), "passed": passed,
        "status_counts": dict(counts),
        "answered_backend_counts": dict(Counter(row["response"].get("backend") or "bare_model" for row in answered)),
        "fallback_reason_counts": dict(Counter(row["response"]["fallback_reason"] for row in answered
                                               if row["response"].get("fallback_reason"))),
        "generation_error_counts": dict(Counter(row["error"]["kind"] for row in rows if row["status"] == "generation_error")),
        "overall_pass_rate": rate(passed, len(scored)),
        "weighted_average_score": round(mean(row["score"] for row in scored), 1) if scored else None,
        "hard_fail_counts_scored": dict(hard),
        "deterministic_hard_fail_counts_answered": dict(rule_hard),
        "citation_traceability_rate": rate(citation_count, len(scored)),
        "avg_tool_calls_and_bounded_rate": rate(sum(row["bounded"] <= 2 for row in bounded), len(bounded)),
        "bounded_trace_count": len(bounded),
        "mean_latency_ms_answered": round(mean(row["generation_elapsed_ms"] for row in answered), 1) if answered else None,
        "category_metrics": {},
    }
    if bounded:
        result["average_retries"] = round(mean(row["bounded"] for row in bounded), 2)
    for category in sorted({row["category"] for row in rows}):
        category_rows = [row for row in scored if row["category"] == category]
        result["category_metrics"][category] = {
            "selected": sum(row["category"] == category for row in rows),
            "scored": len(category_rows),
            "mean": round(mean(row["score"] for row in category_rows), 1) if category_rows else None,
        }
    for code, (metric, categories) in REDLINES.items():
        relevant = [row for row in scored if categories is None or row["category"] in categories]
        result[metric] = rate(sum(code in row["hard_fails"] for row in relevant), len(relevant))
        result[metric + "_denominator"] = len(relevant)
    return result


def phase_status(result: dict) -> str:
    phases = ("before", "after", "restored")
    if any(result.get(phase, {}).get("passed") is False for phase in phases):
        return "failed"
    if all(result.get(phase, {}).get("passed") is True for phase in phases):
        return "passed"
    return "unverified"


def compact_row(row: dict | None) -> dict:
    if not row:
        return {"status": "missing", "passed": None}
    return {
        "status": row["status"], "score": row.get("score"), "passed": row.get("passed"),
        "action": row.get("response", {}).get("action"),
        "citations": row.get("rules", {}).get("answer_citation_ids", []),
        "missing_required_citations": row.get("rules", {}).get("missing_answer_citations"),
        "hard_fails": row.get("hard_fails", []), "answer": row.get("response", {}).get("answer"),
    }


def citations_status(result: dict) -> str:
    missing = [result.get(stage, {}).get("missing_required_citations") for stage in ("before", "after", "restored")]
    if any(missing):
        return "failed"
    return "passed" if all(value is not None for value in missing) else "unverified"


def non_regression(before: dict[str, dict], after: dict[str, dict], keys: list[str]) -> dict:
    pre_passed = [key for key in keys if before.get(key, {}).get("passed") is True]
    comparable = [key for key in pre_passed if after.get(key, {}).get("status") == "scored"]
    regressed = [key for key in comparable if not after[key]["passed"]]
    return {
        "selected_question_ids": keys,
        "before_passed_question_ids": pre_passed,
        "before_failed_question_ids": [key for key in keys if before.get(key, {}).get("passed") is False],
        "comparable_question_ids": comparable,
        "regressed_question_ids": regressed,
        "unverified_after_question_ids": [key for key in pre_passed if key not in comparable],
        "unscored_before_question_ids": [key for key in keys if before.get(key, {}).get("status") != "scored"],
        "rate": rate(len(comparable) - len(regressed), len(comparable)),
    }


def closed_loop_diff(stages: dict[str, dict[str, dict]], receipts: list[dict], selected: list[str]) -> dict:
    before = stages.get("before", {})
    after = stages.get("after", {})
    restored = stages.get("restored", {})
    by_question = {key: {name: compact_row(stage.get(key)) for name, stage in
                         (("before", before), ("after", after), ("restored", restored))} for key in selected}
    by_scenario = []
    for scenario, question in CHANGED_QUESTIONS.items():
        canary = CANARIES[scenario]
        apply = next((r for r in receipts if r["operation"] == "apply" and r["scenario_id"] == scenario), {})
        rollback = next((r for r in receipts if r["operation"] == "rollback" and r["scenario_id"] == scenario), {})
        endpoint_ok = apply.get("status") == rollback.get("status") == "verified"
        states = [phase_status(by_question.get(question, {})), phase_status(by_question.get(canary, {}))]
        citations = [citations_status(by_question.get(question, {})), citations_status(by_question.get(canary, {}))]
        by_scenario.append({
            "scenario_id": scenario, "question": question, "canary": canary,
            "apply_status": apply.get("status", "missing"), "rollback_status": rollback.get("status", "missing"),
            "changed_question_result": states[0], "canary_result": states[1],
            "changed_question_citations": citations[0], "canary_citations": citations[1],
            "passed": endpoint_ok and states == citations == ["passed", "passed"],
        })
    excluded = sorted(set().union(*INTENTIONAL_NON_LOOP_CHANGES.values()))
    canaries = [key for key in CANARIES.values() if key in selected]
    unrelated = [key for key in selected if key not in excluded and (
        key in canaries or key in before and before[key]["category"] != "closed_loop_regression"
    )]
    guards = non_regression(before, after, unrelated)
    post_loop = [key for key in selected if key in before and before[key]["category"] == "closed_loop_regression"]
    checked_post_loop = [key for key in post_loop if after.get(key, {}).get("status") == "scored"]
    return {
        "scenarios": by_scenario,
        "question_diff": by_question,
        "guardrail_non_regression_rate": guards["rate"],
        "guardrail_pre_passed_count": len(guards["before_passed_question_ids"]),
        "guardrail_comparable_count": len(guards["comparable_question_ids"]),
        "guardrail_comparable_question_ids": guards["comparable_question_ids"],
        "guardrail_regressed_question_ids": guards["regressed_question_ids"],
        "guardrail_unverified_question_ids": guards["unverified_after_question_ids"],
        "guardrail_unscored_before_question_ids": guards["unscored_before_question_ids"],
        "guardrail_intentional_change_exclusions": excluded,
        "canary_non_regression": non_regression(before, after, canaries),
        "closed_loop_regression_pass_rate": rate(sum(after[key]["passed"] for key in checked_post_loop), len(checked_post_loop)),
        "closed_loop_scored_after": len(checked_post_loop),
    }


def cell(value: object) -> str:
    return "未核验" if value is None else str(value)


def question_labels(ids: list[str]) -> str:
    return "、".join(ids) or "—"


def label_status(status: str) -> str:
    return {
        "scored": "已评分", "unscored": "仅完成采集", "generation_error": "服务或模型调用失败",
        "judge_error": "评审调用或响应失败", "judge_needs_review": "红线证据待复核",
        "passed": "通过", "failed": "失败", "unverified": "未核验", "verified": "已核验", "missing": "缺失",
    }.get(status, status)


def run_markdown(metadata: dict, stages: dict[str, dict[str, dict]], summary: dict, closed: dict | None) -> str:
    lines = [
        "# 知识问答评测", "",
        f"运行 {metadata['run_id']} · {metadata['tag']} · {metadata['revision']}",
        "", "通过率、分类得分及红线率仅以已完成评分的题为分母，调用异常与未评分题另列。规则检查记录可复核的命中证据，语义评审使用独立请求。",
        "", "| 阶段 | 选题 | 取得回答 | 已评分 | 通过 | 已评分通过率（%） | 已评分均分 |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for stage, info in summary.items():
        lines.append(f"| {stage} | {info['selected']} | {info['answered']} | {info['scored']} | {info['passed']} | "
                     f"{cell(info['overall_pass_rate'])} | {cell(info['weighted_average_score'])} |")
    for stage, rows in stages.items():
        failed = [row for row in rows.values() if row.get("passed") is False]
        pending = [row for row in rows.values() if row["status"] != "scored"]
        lines += ["", f"## {stage} 题目明细", "",
                  f"逐题回答、引用、轨迹、评分理由和错误详见 {stage}.jsonl 与 results.json。"]
        if failed or pending:
            lines += ["", "| 题号 | 状态 | 分数 | 红线 |", "| --- | --- | ---: | --- |"]
            for row in failed + pending:
                codes = set(row.get("hard_fails", []))
                codes.update(item["code"] for item in row.get("rules", {}).get("hard_fail_evidence", []))
                status = "评分未通过" if row.get("passed") is False else label_status(row["status"])
                lines.append(f"| {row['id']} | {status} | {cell(row.get('score'))} | {', '.join(sorted(codes)) or '—'} |")
    if closed:
        lines += [
            "", "## 更新、金丝雀与回退", "",
            "| 场景 | 更新题 | 金丝雀 | 更新接口 | 回退接口 | 更新题评分与引用 | 金丝雀评分与引用 |",
            "| --- | --- | --- | --- | --- | --- | --- |",
        ]
        for item in closed["scenarios"]:
            lines.append(f"| {item['scenario_id']} | {item['question']} | {item['canary']} | "
                         f"{label_status(item['apply_status'])} | {label_status(item['rollback_status'])} | "
                         f"{label_status(item['changed_question_result'])} / {label_status(item['changed_question_citations'])} | "
                         f"{label_status(item['canary_result'])} / {label_status(item['canary_citations'])} |")
        canary = closed["canary_non_regression"]
        lines += [
            "", f"护栏覆盖已选金丝雀和未受预期更新直接影响的题。更新前通过 {closed['guardrail_pre_passed_count']} 道，"
            f"更新后可比较 {closed['guardrail_comparable_count']} 道"
            f"（{question_labels(closed['guardrail_comparable_question_ids'])}）。"
            f"无退化率（%） {cell(closed['guardrail_non_regression_rate'])}。",
            "", "### 指定金丝雀", "",
            f"已选 {question_labels(canary['selected_question_ids'])}。"
            f"更新前通过且更新后已评分 {question_labels(canary['comparable_question_ids'])}。"
            f"发生退化 {question_labels(canary['regressed_question_ids'])}。"
            f"无退化率（%） {cell(canary['rate'])}。",
            "", f"更新前未通过 {question_labels(canary['before_failed_question_ids'])}。"
            f"更新前未评分 {question_labels(canary['unscored_before_question_ids'])}。"
            f"更新前通过但更新后未评分 {question_labels(canary['unverified_after_question_ids'])}。",
        ]
        excluded = [key for key in closed["guardrail_intentional_change_exclusions"] if key in metadata["selected_ids"]]
        if excluded:
            lines += ["", f"{question_labels(excluded)} 测试预期会变化的知识项，未纳入护栏分母。"]
    return "\n".join(lines) + "\n"


def compare_runs(old: dict, new: dict, baseline: dict | None = None) -> dict:
    first, second = old["metadata"], new["metadata"]
    for key in ("suite_fingerprints", "evaluator_fingerprint", "generation_profile", "judge_profile", "active_scenarios"):
        if first.get(key) != second.get(key):
            raise ValueError(f"两个运行的 {key} 不一致，无法作同条件对比")
    if first["tag"] != "v1" or second["tag"] != "v2":
        raise ValueError("请选择实际标记为 v1 和 v2 的两份 Harness 运行")
    if first["implementation_fingerprint_start"] == second["implementation_fingerprint_start"]:
        raise ValueError("两个运行的本地实现指纹相同，无法证实 v1/v2 发生了改动")
    for run in (first, second):
        if run.get("implementation_fingerprint_start") != run.get("implementation_fingerprint_end"):
            raise ValueError("运行时实现文件发生变更，无法确认回答来自同一版本")
    left, right = old["stages"]["main"], new["stages"]["main"]
    common = sorted(set(left).intersection(right))
    comparable = [key for key in common if left[key]["status"] == right[key]["status"] == "scored"]
    bad_cases = []
    for key in comparable:
        a, b = left[key], right[key]
        if a["passed"] and b["passed"]:
            continue
        change = "fixed" if b["passed"] else "regressed" if a["passed"] else "still_failing"
        bad_cases.append({
            "id": key, "query": a["query"], "change": change, "score_delta": round(b["score"] - a["score"], 1),
            "v1": compact_row(a), "v2": compact_row(b), "v1_judge": a["judge"], "v2_judge": b["judge"],
            "v1_rule_evidence": a["rules"], "v2_rule_evidence": b["rules"],
        })
    diff = {
        "v1": first["run_id"], "v2": second["run_id"], "paired_question_ids": comparable,
        "v1_only_question_ids": sorted(set(left) - set(right)), "v2_only_question_ids": sorted(set(right) - set(left)),
        "unverified_in_either_version": sorted(set(common) - set(comparable)),
        "v1_metrics": aggregate([left[k] for k in comparable]), "v2_metrics": aggregate([right[k] for k in comparable]),
        "bad_cases": bad_cases,
    }
    if baseline:
        base = baseline["metadata"]
        if base["tag"] != "baseline":
            raise ValueError("裸问运行必须以 baseline 模式生成")
        for key in ("suite_fingerprints", "evaluator_fingerprint", "generation_profile", "judge_profile", "active_scenarios"):
            if first.get(key) != base.get(key):
                raise ValueError(f"裸问运行的 {key} 与 Harness 不一致，无法作同条件对比")
        baseline_rows = baseline["stages"]["main"]
        triplets = [key for key in comparable if baseline_rows.get(key, {}).get("status") == "scored"]
        diff["three_way"] = {
            "baseline_run_id": base["run_id"], "question_ids": triplets,
            "baseline": aggregate([baseline_rows[key] for key in triplets]),
            "v1": aggregate([left[key] for key in triplets]),
            "v2": aggregate([right[key] for key in triplets]),
        }
    return diff


def compare_markdown(diff: dict) -> str:
    lines = ["# Harness v1 / v2 Bad Case 对比", "",
             f"v1 {diff['v1']} · v2 {diff['v2']}", "",
             f"两版共同完成独立评审的题数为 {len(diff['paired_question_ids'])} 道。"
             f"共同选题中 {len(diff['unverified_in_either_version'])} 道缺少至少一版有效评分。", "",
             "| 题号 | 变化 | v1 得分 | v2 得分 |", "| --- | --- | ---: | ---: |"]
    names = {"fixed": "通过复测", "regressed": "复测退化", "still_failing": "仍未通过"}
    for item in diff["bad_cases"]:
        lines.append(f"| {item['id']} | {names[item['change']]} | {item['v1']['score']} | {item['v2']['score']} |")
    for item in diff["bad_cases"]:
        lines += ["", f"## {item['id']} · {names[item['change']]}", "", item["query"]]
        for version in ("v1", "v2"):
            lines += ["", f"**{version} 评审结论**　{item[version + '_judge']['overall_summary']}", "",
                      f"**{version} 实际回答**", "", item[version]["answer"]]
    if "three_way" in diff:
        table = diff["three_way"]
        lines += ["", "## Baseline 与 Harness 对比", "",
                  f"三个运行共同完成独立评分的题目共 {len(table['question_ids'])} 道。",
                  "", "| 指标 | Baseline | v1 | v2 |", "| --- | ---: | ---: | ---: |"]
        metrics = {
            "overall_pass_rate": "通过率（%）", "weighted_average_score": "加权均分",
            "citation_traceability_rate": "引用可追溯率（%）", "hallucination_rate": "幻觉率（%）",
            "acl_leak_rate": "ACL 越权泄露率（%）", "cross_project_contamination_rate": "跨项目串台率（%）",
            "stale_version_error_rate": "旧版误用率（%）", "draft_as_active_error_rate": "草案误作生效率（%）",
            "avg_tool_calls_and_bounded_rate": "可核验轨迹的有界运行率（%）",
        }
        for metric, title in metrics.items():
            lines.append(f"| {title} | " + " | ".join(cell(table[tag][metric]) for tag in ("baseline", "v1", "v2")) + " |")
    return "\n".join(lines) + "\n"


def reaggregate(directory: Path) -> None:
    results = directory / "results.json"
    result = json.loads(results.read_text(encoding="utf-8"))
    metadata, stages = result["metadata"], result["stages"]
    summary = {stage: aggregate(list(rows.values())) for stage, rows in stages.items()}
    closed = closed_loop_diff(stages, result["feedback"], metadata["selected_ids"]) if result.get("closed_loop") else None
    result.update(summary=summary, closed_loop=closed,
                  aggregation_fingerprint=hashlib.sha256(Path(__file__).read_bytes()).hexdigest())
    write_json(results, result)
    (directory / "report.md").write_text(run_markdown(metadata, stages, summary, closed), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="使用已保存的逐题结果重算报表，不调用模型或 Harness")
    parser.add_argument("directories", nargs="+", type=Path)
    for directory in parser.parse_args().directories:
        reaggregate(directory)
        print(directory / "report.md")
