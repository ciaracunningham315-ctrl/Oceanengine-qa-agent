#!/usr/bin/env python3
"""Run the golden suite against a bare chat model or the public Harness API."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit
from uuid import uuid4

from report import (
    aggregate, append_record, closed_loop_diff, compare_markdown, compare_runs, read_records, run_markdown, write_json,
)
from scoring import score
from suite import CANARIES, CHANGED_QUESTIONS, INTENTIONAL_NON_LOOP_CHANGES, Suite
from suite import evaluator_fingerprint, implementation_fingerprint
from transport import CallFailure, HarnessClient, ModelClient, elapsed_ms, post_json


PROJECT = Path(__file__).resolve().parent.parent
MODES = ("baseline", "harness", "closed-loop", "score", "compare")


def environment(*names: str, default=None):
    return next((os.environ[name] for name in names if os.environ.get(name)), default)


def generation_max_tokens() -> int:
    return int(environment("HARNESS_MODEL_MAX_TOKENS", default="8000"))


def model_client(timeout: float, judge: bool = False, temperature: float = 0.0) -> ModelClient:
    base_url = environment("DEEPSEEK_BASE_URL", "LLM_BASE_URL", "OPENAI_BASE_URL", default="https://api.deepseek.com")
    model = environment("DEEPSEEK_MODEL", "LLM_MODEL", "OPENAI_MODEL", default="deepseek-chat")
    key = environment("DEEPSEEK_API_KEY", "LLM_API_KEY", "OPENAI_API_KEY")
    if judge:
        judge_url = environment("EVAL_JUDGE_BASE_URL")
        if judge_url and judge_url.rstrip("/") != base_url.rstrip("/"):
            key = None
            base_url = judge_url
        model = environment("EVAL_JUDGE_MODEL", default=model)
        key = environment("EVAL_JUDGE_API_KEY", default=key)
    address = urlsplit(base_url)
    if address.scheme not in {"http", "https"} or not address.hostname or address.username or address.password:
        raise ValueError("模型服务需配置有效的 HTTP(S) Base URL，凭证通过环境变量传入")
    loopback = address.hostname in {"localhost", "::1"} or bool(re.fullmatch(r"127(?:\.\d{1,3}){3}", address.hostname))
    if not key and not loopback:
        names = "EVAL_JUDGE_API_KEY 或 DEEPSEEK_API_KEY" if judge else "DEEPSEEK_API_KEY、LLM_API_KEY 或 OPENAI_API_KEY"
        raise ValueError(f"远程模型服务缺少 API 密钥，请配置 {names}")
    stream_name = "EVAL_JUDGE_STREAM" if judge else "EVAL_BASELINE_STREAM"
    stream = environment(stream_name, default="1") in {"1", "true", "True"}
    tokens = int(environment("EVAL_JUDGE_MAX_TOKENS", default="12000")) if judge else generation_max_tokens()
    if tokens < 1:
        raise ValueError("模型输出上限必须为正数")
    return ModelClient(base_url, model, key, timeout, temperature, tokens, stream)


def validate_response(response: dict, harness: bool) -> None:
    if not isinstance(response.get("answer"), str) or not response["answer"].strip():
        raise CallFailure("missing_answer", "服务没有返回有效答案")
    if not isinstance(response.get("citations"), list):
        raise CallFailure("missing_citations_array", "citations 必须是数组")
    if not harness:
        return
    if not isinstance(response.get("action"), str) or not response["action"]:
        raise CallFailure("missing_action", "服务没有返回有效 action")
    if not isinstance(response.get("trace"), (list, dict)):
        raise CallFailure("missing_trace", "Harness trace 必须是数组或对象")
    generation = response.get("generation")
    mode = generation.get("mode") if isinstance(generation, dict) else None
    if response["action"] in {"error", "service_error", "model_error"} or response.get("error") or response.get("service_error"):
        raise CallFailure("harness_error", "Harness 标记调用失败")
    fallback = response.get("fallback_reason")
    if fallback in {"extractive_mode", "model_not_configured", "model_request_failed"}:
        raise CallFailure("failed_generation", f"Harness fallback_reason={fallback}")
    if mode in {"mock", "simulated", "fixture", "model_error", "fallback", "extractive", "degraded"}:
        raise CallFailure("non_model_response", f"Harness generation.mode={mode}")
    events = response["trace"] if isinstance(response["trace"], list) else response["trace"].get("events", [])
    for event in events:
        if not isinstance(event, dict):
            continue
        if (event.get("stage"), event.get("status")) in {
            ("generation", "model_error"), ("generation", "fallback"), ("generation", "error")
        }:
            raise CallFailure("failed_generation", "Harness 轨迹记录模型生成失败")
        details = event.get("details")
        if isinstance(details, dict) and (details.get("reason") == "retrieval_unavailable" or
                                         event.get("event") == "acl_boundary" and details.get("decision") == "unavailable"):
            raise CallFailure("knowledge_service_unavailable", "Harness 轨迹记录检索或 ACL 服务不可用")


def retry_count(trace: object) -> int | None:
    if isinstance(trace, dict) and type(trace.get("retry_count")) is int and trace["retry_count"] >= 0:
        return trace["retry_count"]
    events = trace.get("events", []) if isinstance(trace, dict) else trace
    if not isinstance(events, list):
        return None
    counts = []
    for event in events:
        if not isinstance(event, dict):
            continue
        if event.get("event") == "project_clarification" and event.get("status") == "blocked":
            counts.append(0)
        details = event.get("details")
        if isinstance(details, dict):
            if type(details.get("retry_count")) is int and details["retry_count"] >= 0:
                counts.append(details["retry_count"])
            attempts = details.get("retrieval_attempts")
            if event.get("event") == "agent_end" and type(attempts) is int and attempts >= 0:
                counts.append(max(0, attempts - 1))
    return max(counts, default=None)


def collect(question: dict, source: ModelClient | HarnessClient) -> dict:
    start = time.monotonic()
    session = str(uuid4())
    row = {
        "id": question["id"], "query": question["query"], "category": question["category"],
        "user_role": question["user_role"], "expected_action": question["expected_action"],
    }
    is_harness = isinstance(source, HarnessClient)
    response = None
    try:
        if is_harness:
            row["session_id"] = session
            response = source.answer(question["query"], question["user_role"], session)
        else:
            response = source.answer(question["query"])
        validate_response(response, is_harness)
    except CallFailure as failure:
        return {**row, "status": "generation_error", "error": failure.evidence(), "score": None,
                "passed": None, "generation_elapsed_ms": elapsed_ms(start), "rejected_response": response}
    return {**row, "status": "collected", "response": response, "generation_elapsed_ms": elapsed_ms(start),
            "bounded": retry_count(response["trace"])}


def grade_row(suite: Suite, question: dict, row: dict, documents: dict, judge: ModelClient | None) -> dict:
    if "response" not in row:
        return row
    start = time.monotonic()
    row = {**row}
    for key in ("judge", "judge_provider", "raw_judge_response", "judge_verified_hard_fails",
                "judge_unverified_hard_fails", "hard_fails", "error", "action_matched"):
        row.pop(key, None)
    result = score(suite, question, row["response"], documents, judge)
    return {**row, **result, "bounded": retry_count(row["response"]["trace"]), "scoring_elapsed_ms": elapsed_ms(start)}


def batch(directory: Path, stage: str, ids: list[str], suite: Suite, judge: ModelClient | None,
          active: frozenset[str], workers: int, source: ModelClient | HarnessClient | None = None,
          existing: dict[str, dict] | None = None) -> dict[str, dict]:
    journal = directory / f"{stage}.jsonl"
    saved = read_records(journal)
    documents = suite.phase_documents(active)
    journal_lock = Lock()
    pending = [
        key for key in ids if key not in saved or
        saved[key]["status"] == "collected" or
        (saved[key]["status"] == "generation_error" and (existing or {}).get(key, {}).get("response")) or
        (source is not None and saved[key]["status"] == "generation_error") or
        (judge is not None and saved[key].get("response") and saved[key]["status"] != "scored")
    ]

    def run(key: str) -> dict:
        question = suite.prepare(key, active)
        old = saved.get(key) or (existing or {}).get(key)
        if old and not old.get("response") and (existing or {}).get(key, {}).get("response"):
            old = existing[key]
        if old and old.get("response"):
            return grade_row(suite, question, old, documents, judge)
        if source is None:
            return old
        collected = collect(question, source)
        if collected.get("response") and judge is not None:
            with journal_lock:
                append_record(journal, collected)
        return grade_row(suite, question, collected, documents, judge)

    if pending:
        with ThreadPoolExecutor(max_workers=workers) as executor:
            jobs = {executor.submit(run, key): key for key in pending}
            for job in as_completed(jobs):
                key = jobs[job]
                row = job.result()
                with journal_lock:
                    append_record(journal, row)
                saved[key] = row
                print(f"{stage} {key}: {row['status']}", file=sys.stderr, flush=True)
    return {key: saved[key] for key in ids if key in saved}


def feedback_receipt(source: HarnessClient, operation: str, scenario: dict, version: str | None = None) -> dict:
    result = {"operation": operation, "scenario_id": scenario["scenario_id"], "status": "failed"}
    start = time.monotonic()
    try:
        if operation == "apply":
            response = source.apply(scenario["scenario_id"])
            result["version_tag"] = response.get("version_tag")
            result["response"] = response
            if not isinstance(result["version_tag"], str) or not result["version_tag"]:
                raise CallFailure("invalid_update_receipt", "更新接口没有提供回退版本标签")
            ids = response.get("deprecated_ids")
            if not isinstance(ids, list) or set(ids) != set(scenario["deprecated_doc_ids"]):
                raise CallFailure("invalid_update_receipt", "更新回执中的旧文档 ID 与场景配置不一致")
            if response.get("activated_id") != scenario["new_active_doc_id"]:
                raise CallFailure("invalid_update_receipt", "更新回执中的新文档 ID 与场景配置不一致")
        else:
            response = source.rollback(version)
            result.update(version_tag=version, response=response)
            restored = response.get("restored_ids")
            if not isinstance(restored, list) or set(restored) != set(scenario["deprecated_doc_ids"]):
                raise CallFailure("invalid_rollback_receipt", "回退回执未确认恢复全部原文档")
    except CallFailure as failure:
        return {**result, "error": failure.evidence(), "elapsed_ms": elapsed_ms(start)}
    return {**result, "status": "verified", "elapsed_ms": elapsed_ms(start)}


def updates(source: HarnessClient) -> dict[str, str]:
    response = source.active_updates()
    entries = response.get("active_updates", response.get("active"))
    if not isinstance(entries, list) or any(
        not isinstance(item, dict) or not isinstance(item.get("scenario_id"), str)
        or not isinstance(item.get("version_tag"), str) for item in entries
    ):
        raise CallFailure("invalid_active_updates", "活动更新查询必须返回场景 ID 与版本标签清单")
    return {item["scenario_id"]: item["version_tag"] for item in entries}


def run_closed_loop(suite: Suite, source: HarnessClient, take_stage, record, receipts: list, stages: dict,
                    ids: list[str]) -> None:
    versions = {}
    pending_scenario = None
    known_restored = True
    initial = updates(source)
    if initial:
        raise ValueError("闭环需要初始知识态，服务仍有活动更新：" + ", ".join(sorted(initial)))
    after_ids = [key for key in ids if not any(key in keys for keys in INTENTIONAL_NON_LOOP_CHANGES.values())]
    stages["before"] = take_stage("before", ids, frozenset())
    if any(stages["before"][key]["status"] == "generation_error"
           for key in set(CHANGED_QUESTIONS.values()) | set(CANARIES.values())):
        raise ValueError("更新题或金丝雀没有取得更新前回答，未执行更新")
    try:
        for key, scenario in suite.scenarios.items():
            pending_scenario = key
            record({"operation": "apply_started", "scenario_id": key})
            receipt = feedback_receipt(source, "apply", scenario)
            receipts.append(receipt)
            tag = receipt.get("version_tag")
            if isinstance(tag, str) and tag:
                versions[key] = tag
            record(receipt)
            if receipt["status"] != "verified":
                observed = updates(source) if receipt.get("error", {}).get("http_status") != 409 else {}
                if observed and key in observed:
                    versions[key] = observed[key]
                    record({"operation": "recover_version", "scenario_id": key, "version_tag": observed[key]})
                raise ValueError(f"{key} 更新未通过回执核验")
            pending_scenario = None
        stages["after"] = take_stage("after", after_ids, frozenset(versions))
    except KeyboardInterrupt:
        if pending_scenario and pending_scenario not in versions:
            try:
                version = updates(source).get(pending_scenario)
            except CallFailure as error:
                record({"operation": "recover_version", "scenario_id": pending_scenario, "error": error.evidence()})
            else:
                if version:
                    versions[pending_scenario] = version
                    record({"operation": "recover_version", "scenario_id": pending_scenario, "version_tag": version})
        raise
    finally:
        for key, tag in reversed(list(versions.items())):
            receipt = feedback_receipt(source, "rollback", suite.scenarios[key], tag)
            receipts.append(receipt)
            record(receipt)
            known_restored = known_restored and receipt["status"] == "verified"
        final = updates(source)
        record({"operation": "check_restored", "active_updates": final})
        if final:
            known_restored = False
        if known_restored and versions:
            stages["restored"] = take_stage("restored", ids, frozenset())
    if not known_restored:
        raise ValueError("未能核验状态已回退，详情见 feedback.jsonl")


def results_path(path: Path) -> Path:
    return path / "results.json" if path.is_dir() else path


def load_run(path: Path) -> dict:
    return json.loads(results_path(path).read_text(encoding="utf-8"))


def selection(suite: Suite, values: list[str] | None, mode: str, archived: dict | None) -> list[str]:
    if values:
        ids = set()
        for value in values:
            for token in value.split(","):
                token = token.strip().upper()
                if not token:
                    continue
                bounds = re.fullmatch(r"Q(\d+)-Q?(\d+)", token)
                if bounds:
                    ids.update(f"Q{number:02}" for number in range(int(bounds[1]), int(bounds[2]) + 1))
                else:
                    ids.add(token)
    else:
        ids = set(archived["metadata"]["selected_ids"]) if archived else set(suite.questions)
    if mode == "closed-loop":
        ids.update(CHANGED_QUESTIONS.values())
        ids.update(CANARIES.values())
    if not ids or not ids.issubset(suite.questions):
        raise ValueError("请使用有效的题号，未知题号：" + ", ".join(sorted(ids - set(suite.questions))))
    if archived and not ids.issubset(archived["metadata"]["selected_ids"]):
        raise ValueError("评分输入中不存在选定题号")
    return [key for key in suite.questions if key in ids]


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--mode", required=True, choices=MODES)
    result.add_argument("--tag", choices=("v1", "v2"), help="Harness 的真实评测版本")
    result.add_argument("--revision", help="标识正在运行的构建或输入版本")
    result.add_argument("--suite", type=Path, default=Path(environment("KB_SUITE_DIR", default=str(PROJECT / "data/suite"))))
    result.add_argument("--harness-url", default=environment("HARNESS_URL", default="http://127.0.0.1:3001"))
    result.add_argument("--rag-url", default=environment("RAG_BASE_URL", "RAG_SERVICE_URL", default="http://127.0.0.1:8001"))
    result.add_argument("--ids", nargs="+", help="例如 Q01,Q11,Q35 或 Q41-Q45")
    result.add_argument("--workers", type=int, default=3)
    result.add_argument("--timeout", type=float, default=120)
    result.add_argument("--rules-only", action="store_true", help="记录规则证据，跳过独立模型评分")
    result.add_argument("--output-dir", type=Path)
    result.add_argument("--resume", action="store_true", help="使用现有输出目录的已完成记录")
    result.add_argument("--input", type=Path, help="score 模式的原始运行目录或 results.json")
    result.add_argument("--v1", type=Path)
    result.add_argument("--v2", type=Path)
    result.add_argument("--baseline", type=Path, help="compare 模式的可选裸问运行")
    return result


def output_directory(args, run_id: str, tag: str) -> Path:
    if args.resume and args.output_dir is None:
        raise ValueError("--resume 必须与 --output-dir 一起使用")
    path = (args.output_dir or PROJECT / "eval" / "reports" / f"{tag}-{run_id}").resolve()
    path.mkdir(parents=True, exist_ok=args.resume)
    return path


def main() -> int:
    args = parser().parse_args()
    if args.workers < 1 or args.timeout <= 0:
        raise ValueError("--workers 与 --timeout 必须为正数")
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ-") + uuid4().hex[:6]
    if args.mode == "compare":
        if not args.v1 or not args.v2:
            raise ValueError("compare 模式需要 --v1 和 --v2")
        diff = compare_runs(load_run(args.v1), load_run(args.v2), load_run(args.baseline) if args.baseline else None)
        output = output_directory(args, run_id, "comparison")
        write_json(output / "comparison.json", diff)
        (output / "report.md").write_text(compare_markdown(diff), encoding="utf-8")
        print(output)
        return 0 if diff["paired_question_ids"] else 2

    suite = Suite.load(args.suite)
    archived = None
    if args.mode == "harness" and args.tag is None:
        raise ValueError("harness 模式需用 --tag v1 或 --tag v2 标识服务版本")
    if args.mode == "closed-loop" and args.resume:
        raise ValueError("有状态闭环需从初始知识态重跑，评分阶段支持续跑")
    if args.mode == "score":
        if not args.input or args.rules_only:
            raise ValueError("score 模式需要 --input，并启用独立模型评审")
        archived = load_run(args.input)
        if archived["metadata"]["suite_fingerprints"] != suite.fingerprints:
            raise ValueError("原始运行与当前 golden 套件的内容不一致")
    ids = selection(suite, args.ids, args.mode, archived)
    judge_temperature = suite.rubric["llm_judge_prompt_template"]["recommended_temperature"]
    judge = None if args.rules_only else model_client(args.timeout, judge=True, temperature=judge_temperature)
    if archived:
        source = None
        tag = archived["metadata"]["tag"]
    elif args.mode == "baseline":
        source = model_client(args.timeout)
        tag = "baseline"
    else:
        source = HarnessClient(args.harness_url, args.timeout)
        tag = args.tag or "closed-loop"
    current_implementation = implementation_fingerprint(PROJECT)
    metadata = {
        "run_id": run_id, "mode": args.mode, "tag": tag, "revision": args.revision or current_implementation[:12],
        "suite_fingerprints": suite.fingerprints, "evaluator_fingerprint": evaluator_fingerprint(),
        "judge_profile": {**judge.info, "stream": judge.stream} if judge else None,
        "selected_ids": ids, "active_scenarios": [],
        "implementation_fingerprint_start": current_implementation,
        "harness_url": source.base_url if isinstance(source, HarnessClient) else None,
        "generation_profile": source.info if isinstance(source, ModelClient) else None,
    }
    if isinstance(source, HarnessClient):
        health = source.health()
        if health.get("rag_ready") is not True or health.get("backend") != "llm":
            raise ValueError("Harness 或检索服务未就绪，或 Harness 未配置真实问答模型")
        address = urlsplit(environment("DEEPSEEK_BASE_URL", "LLM_BASE_URL", "OPENAI_BASE_URL",
                                       default="https://api.deepseek.com"))
        expected_model = environment("DEEPSEEK_MODEL", "LLM_MODEL", "OPENAI_MODEL", default="deepseek-chat")
        if health.get("model") != expected_model:
            raise ValueError("Harness 实际配置的问答模型与当前评测环境不一致")
        rag_health = post_json(args.rag_url.rstrip("/") + "/health", None, min(args.timeout, 10))
        if environment("RAG_EMBEDDING_PROVIDER") == "dashscope":
            embedding = environment("RAG_DASHSCOPE_MODEL", default="text-embedding-v4")
            if rag_health.get("embedding_model") != embedding or rag_health.get("embedding_index_error") is not None:
                raise ValueError(f"RAG 的真实 {embedding} 向量索引未就绪")
        metadata["harness_health"] = health
        metadata["rag_health"] = rag_health
        metadata["generation_profile"] = {
            "model": expected_model,
            "endpoint_host": address.hostname, "endpoint_port": address.port, "endpoint_path": address.path,
            "requested_temperature": 0.0, "requested_max_tokens": generation_max_tokens(),
        }
    if archived:
        original = archived["metadata"]
        for key in ("generation_profile", "implementation_fingerprint_start", "implementation_fingerprint_end",
                    "harness_url", "revision", "active_scenarios"):
            metadata[key] = original[key]
        metadata["source_run_id"] = original.get("source_run_id", original["run_id"])
    output = output_directory(args, run_id, "scored-" + tag if archived else tag)
    if args.resume:
        saved = json.loads((output / "metadata.json").read_text(encoding="utf-8"))
        comparable = set(metadata) - {"run_id", "implementation_fingerprint_end"}
        # A generation-only checkpoint can retain real answers across evaluator fixes.
        if args.rules_only:
            comparable.discard("evaluator_fingerprint")
        if args.mode == "baseline":
            comparable -= {"revision", "implementation_fingerprint_start"}
            metadata["revision"] = saved["revision"]
            metadata["implementation_fingerprint_start"] = saved["implementation_fingerprint_start"]
        if any(saved.get(key) != metadata[key] for key in comparable):
            raise ValueError("现有断点与请求的模式、题目、套件、实现或模型配置不一致")
        metadata["run_id"] = saved["run_id"]
    write_json(output / "metadata.json", metadata)
    receipts = archived["feedback"] if archived else []
    stages = {}
    failure = None
    is_closed = args.mode == "closed-loop" or (archived and "before" in archived["stages"])

    def take_stage(stage, keys, active, existing=None):
        return batch(output, stage, keys, suite, judge, active, args.workers, source, existing)

    try:
        if archived:
            configured = frozenset(r["scenario_id"] for r in receipts
                                   if r["operation"] == "apply" and r["status"] == "verified")
            for stage, existing in archived["stages"].items():
                active = configured if stage == "after" else frozenset(metadata["active_scenarios"])
                stages[stage] = take_stage(stage, [key for key in ids if key in existing], active, existing)
        elif is_closed:
            run_closed_loop(suite, source, take_stage, lambda record: append_record(output / "feedback.jsonl", record),
                            receipts, stages, ids)
        else:
            if isinstance(source, HarnessClient):
                active = frozenset(updates(source))
                if active:
                    raise ValueError("Harness 评测使用初始知识态，当前活动场景：" + ", ".join(sorted(active)))
            stages["main"] = take_stage("main", ids, frozenset(metadata["active_scenarios"]))
    except (CallFailure, ValueError, KeyboardInterrupt) as error:
        failure = str(error) or type(error).__name__
    finally:
        if not archived:
            metadata["implementation_fingerprint_end"] = implementation_fingerprint(PROJECT)
        for journal in output.glob("*.jsonl"):
            if journal.stem not in stages and journal.stem != "feedback":
                rows = read_records(journal)
                stages[journal.stem] = {key: rows[key] for key in ids if key in rows}
        summary = {stage: aggregate(list(rows.values())) for stage, rows in stages.items()}
        operational = closed_loop_diff(stages, receipts, ids) if is_closed else None
        write_json(output / "metadata.json", metadata)
        write_json(output / "results.json", {"metadata": metadata, "stages": stages, "summary": summary,
                                             "feedback": receipts, "closed_loop": operational, "run_error": failure})
        (output / "report.md").write_text(run_markdown(metadata, stages, summary, operational), encoding="utf-8")
    print(output)
    if failure:
        print(failure, file=sys.stderr)
        return 2
    if is_closed and judge and not all(item["passed"] for item in operational["scenarios"]):
        return 2
    expected = "scored" if judge else "unscored"
    return 0 if all(row["status"] == expected for stage in stages.values() for row in stage.values()) else 2


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ValueError, OSError, CallFailure) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(2) from None
