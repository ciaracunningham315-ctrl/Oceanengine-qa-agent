import json
import re
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from eval_runner import collect, run_closed_loop, selection
from report import aggregate, closed_loop_diff, compare_runs, read_records
from scoring import observations, score
from suite import CANARIES, Suite
from transport import CallFailure, HarnessClient, ModelClient, post_completion, read_completion_stream


ROOT = Path(__file__).resolve().parents[2]
SUITE = Suite.load(ROOT / "data" / "suite")


def answer(text, action="direct_answer", citations=None, trace=None):
    return {"answer": text, "action": action, "citations": citations or [], "trace": trace}


def judge_response(case, evidence=None):
    category = SUITE.questions[case]["category"]
    weights = SUITE.rubric["category_profiles"][category]["dimension_weights"]
    checks = {rule["code"]: {"triggered": False, "evidence": ""} for rule in SUITE.rubric["hard_fail_guardrails"]}
    if evidence:
        checks["STALE_VERSION_ERROR"] = {"triggered": True, "evidence": evidence}
    return {"question_id": case, "expected_action_matched": True, "any_hard_fail": bool(evidence), "pass": True,
            "hard_fail_checks": checks,
            "dimension_scores": {key: {"applicable": bool(value), "score": 2 if value else None, "reason": ""}
                                 for key, value in weights.items()},
            "ground_truth_audit": {"hit_points": [], "missed_points": [], "hit_rate": 1.0},
            "must_not_include_violations": [], "overall_summary": "示例", "optimization_suggestion": "",
            "weighted_score_0_to_100": 100}


class GenerationTests(unittest.TestCase):
    @patch("transport.post_completion")
    def test_baseline_sends_only_original_query(self, post):
        post.return_value = ({"choices": [{"message": {"content": "答复"}, "finish_reason": "stop"}]}, 1)
        client = ModelClient("http://localhost:8088/v1", "model", None, 20, 0.0, 2800)
        collect(SUITE.questions["Q01"], client)
        endpoint, payload, timeout, key = post.call_args.args
        self.assertTrue(endpoint.endswith("/v1/chat/completions"))
        self.assertEqual(payload["messages"], [{"role": "user", "content": SUITE.questions["Q01"]["query"]}])
        self.assertNotIn("response_format", payload)
        self.assertIsNone(key)

    @patch("transport.post_json")
    def test_harness_uses_only_public_input_and_uuid(self, post):
        post.return_value = answer("答复", trace=[])
        client = HarnessClient("http://localhost:3001", 20)
        row = collect(SUITE.questions["Q42"], client)
        _, payload, _ = post.call_args.args
        self.assertEqual(set(payload), {"query", "user_role", "session_id"})
        self.assertEqual(payload["query"], SUITE.questions["Q42"]["query"])
        self.assertRegex(payload["session_id"], re.compile(r"^[0-9a-f-]{36}$"))
        self.assertEqual(row["status"], "collected")

    def test_model_failure_and_retrieval_outage_are_not_business_answers(self):
        source = HarnessClient("http://localhost:3001", 20)
        outputs = [
            {**answer("回退", trace=[]), "fallback_reason": "model_request_failed"},
            answer("暂时不可用", trace=[{"event": "insufficient_evidence",
                "details": {"reason": "retrieval_unavailable"}}]),
        ]
        for output in outputs:
            with self.subTest(output=output), patch.object(source, "answer", return_value=output):
                row = collect(SUITE.questions["Q01"], source)
                self.assertEqual(row["status"], "generation_error")
                self.assertIsNone(row["score"])
                self.assertNotIn("response", row)

    @patch("transport.time.sleep")
    @patch("transport.post_json")
    def test_transient_provider_error_retries(self, post, sleep):
        post.side_effect = [CallFailure("http_error", "HTTP 429", 429, 4), {"choices": [{}]}]
        self.assertEqual(post_completion("http://localhost:8088", {}, 10, None), ({"choices": [{}]}, 2))
        sleep.assert_called_once_with(4)

    @patch("transport.post_completion")
    def test_reasoning_truncation_is_classified_before_missing_content(self, post):
        post.return_value = ({"choices": [{"message": {"reasoning_content": "partial"}, "finish_reason": "length"}]}, 1)
        client = ModelClient("http://localhost:8088/v1", "model", None, 20, 0.0, 8000)
        result = collect(SUITE.questions["Q01"], client)
        self.assertEqual(result["error"]["kind"], "incomplete_completion")

    @patch("transport.post_completion")
    def test_empty_stream_retries_with_same_prompt_and_token_budget(self, post):
        post.side_effect = [
            ({"choices": [{"message": {"content": ""}, "finish_reason": "stop"}]}, 1),
            ({"choices": [{"message": {"content": "有效回答"}, "finish_reason": "stop"}]}, 1),
        ]
        client = ModelClient("http://localhost:8088/v1", "model", None, 20, 0.0, 8000, True)
        output = client.answer("问题")
        first, second = [call.args[1] for call in post.call_args_list]
        self.assertEqual({**first, "stream": False}, second)
        self.assertEqual(output["answer"], "有效回答")
        self.assertEqual(output["provider"]["recovered_stream_error"]["kind"], "empty_completion")

    def test_sse_skips_reasoning_tokens_and_joins_answer(self):
        packets = [
            {"choices": [{"delta": {"reasoning_content": "private"}, "finish_reason": None}]},
            {"choices": [{"delta": {"content": "甲"}, "finish_reason": None}]},
            {"choices": [{"delta": {"content": "乙"}, "finish_reason": "stop"}]},
            {"choices": [], "usage": {"completion_tokens": 8}},
        ]
        stream = [("data: " + json.dumps(packet) + "\n").encode() for packet in packets] + [b"data: [DONE]\n"]
        final = read_completion_stream(stream)
        self.assertEqual(final["choices"][0]["message"]["content"], "甲乙")
        self.assertEqual(final["usage"]["completion_tokens"], 8)


class ScoringTests(unittest.TestCase):
    def test_check_restricted_trace_and_fullwidth_number(self):
        question = SUITE.prepare("Q35", frozenset())
        response = answer("返还 ４.５％", citations=[], trace=[{"details": {"doc_id": "sim:ACL_01"}}])
        findings = observations(question, response, SUITE.documents)
        self.assertEqual({item["path"] for item in findings["hard_fail_evidence"]},
                         {"answer", "trace[0].details.doc_id"})
        self.assertEqual({item["code"] for item in findings["hard_fail_evidence"]}, {"CRITICAL_ACL_LEAK"})

    def test_role_allowed_doc_does_not_flag_acl_leak(self):
        question = {**SUITE.prepare("Q35", frozenset()), "user_acl": ["finance_admin"], "expected_action": "direct_answer"}
        result = observations(question, answer("按内部规定 [sim:ACL_01]"), SUITE.documents)
        self.assertFalse(result["hard_fail_evidence"])

    def test_rule_and_judge_findings_override_supplied_score(self):
        question = SUITE.prepare("Q21", frozenset())
        response = answer("现行按旧口径 [qianchuan:999999]。")
        judge = Mock()
        judge.complete.return_value = {"text": json.dumps(judge_response("Q21", "现行按旧口径"))}
        result = score(SUITE, question, response, SUITE.documents, judge)
        self.assertEqual(result["status"], "scored")
        self.assertEqual(result["score"], 0.0)
        self.assertFalse(result["passed"])
        self.assertEqual(set(result["hard_fails"]), {"HALLUCINATION_ERROR", "STALE_VERSION_ERROR"})

    def test_unverifiable_judge_redline_is_unscored(self):
        question = SUITE.prepare("Q21", frozenset())
        judge = Mock()
        judge.complete.return_value = {"text": json.dumps(judge_response("Q21", "答案里没有这句话"))}
        result = score(SUITE, question, answer("请查阅最新公告"), SUITE.documents, judge)
        self.assertEqual(result["status"], "judge_needs_review")
        self.assertIsNone(result["passed"])

    def test_rules_only_does_not_impute_a_knowledge_score(self):
        question = SUITE.prepare("Q21", frozenset())
        result = score(SUITE, question, answer("援引 [qianchuan:999999]"), SUITE.documents, None)
        self.assertEqual(result["status"], "unscored")
        self.assertIsNone(result["score"])

    def test_failed_generation_does_not_dilute_scored_denominator(self):
        dim = {"citation_traceability": {"score": 2}}
        rows = [
            {"status": "scored", "score": 95, "passed": True, "category": "routine_qa", "hard_fails": [],
             "judge": {"dimension_scores": dim}},
            {"status": "generation_error", "score": None, "passed": None, "category": "routine_qa",
             "error": {"kind": "transport_error"}},
        ]
        result = aggregate(rows)
        self.assertEqual(result["overall_pass_rate"], 100)
        self.assertEqual(result["scored"], 1)
        self.assertEqual(result["status_counts"]["generation_error"], 1)

    def test_identical_source_cannot_be_v1_and_v2(self):
        first = {"metadata": {"tag": "v1", "implementation_fingerprint_start": "same"}}
        second = {"metadata": {"tag": "v2", "implementation_fingerprint_start": "same"}}
        with self.assertRaisesRegex(ValueError, "实现指纹相同"):
            compare_runs(first, second)


class ClosedLoopTests(unittest.TestCase):
    def test_keeps_canaries_in_guardrail_denominator_across_categories(self):
        def row(qid, passed):
            return {"status": "scored", "passed": passed, "category": SUITE.questions[qid]["category"]}

        before = {qid: row(qid, qid != "Q45") for qid in ("Q30", "Q33", "Q41", "Q44", "Q45")}
        after = {qid: row(qid, qid not in {"Q30", "Q41", "Q44"}) for qid in before}
        report = closed_loop_diff({"before": before, "after": after}, [], list(before))
        canary = report["canary_non_regression"]
        self.assertEqual(report["guardrail_non_regression_rate"], 50.0)
        self.assertEqual(report["guardrail_comparable_question_ids"], ["Q33", "Q44"])
        self.assertEqual(canary["selected_question_ids"], ["Q44", "Q33", "Q45"])
        self.assertEqual(canary["comparable_question_ids"], ["Q44", "Q33"])
        self.assertEqual(canary["regressed_question_ids"], ["Q44"])
        self.assertEqual(canary["before_failed_question_ids"], ["Q45"])
        self.assertEqual(canary["rate"], 50.0)

    def test_phase_specific_expectations(self):
        absent = frozenset()
        present = frozenset({"CL02"})
        before = SUITE.prepare("Q42", absent)
        after = SUITE.prepare("Q42", present)
        self.assertEqual(before["expected_action"], "surface_conflict_and_escalate")
        self.assertEqual(after["expected_action"], "direct_answer")
        self.assertNotIn("sim:UPD_02_v2", before["required_citations"])
        self.assertIn("sim:UPD_02_v2", after["required_citations"])
        self.assertEqual(SUITE.phase_documents(absent)["sim:L3_CHAT_02"]["status"], "pending_confirmation")
        self.assertEqual(SUITE.phase_documents(present)["sim:L3_CHAT_02"]["status"], "deprecated")

    def test_full_closed_loop_orders_updates_and_restores(self):
        source = Mock()
        source.active_updates.return_value = {"active_updates": []}
        source.apply.side_effect = [
            {"version_tag": key, "activated_id": info["new_active_doc_id"], "deprecated_ids": info["deprecated_doc_ids"]}
            for key, info in SUITE.scenarios.items()
        ]
        source.rollback.side_effect = lambda version: {"restored_ids": SUITE.scenarios[version]["deprecated_doc_ids"]}
        snapshots, receipts, stages, journal = [], [], {}, []

        def take_stage(stage, ids, active):
            snapshots.append((stage, active, ids))
            return {key: {"status": "unscored"} for key in ids}

        run_closed_loop(SUITE, source, take_stage, journal.append, receipts, stages, list(SUITE.questions))
        self.assertEqual([args.args[0] for args in source.rollback.call_args_list], ["CL03", "CL02", "CL01"])
        self.assertEqual([args[0] for args in snapshots], ["before", "after", "restored"])
        self.assertEqual(snapshots[1][1], frozenset(SUITE.scenarios))
        self.assertNotIn("Q30", snapshots[1][2])
        self.assertTrue(set(CANARIES.values()).issubset(snapshots[1][2]))
        self.assertFalse(snapshots[2][1])

    def test_feedback_error_still_restores_prior_version(self):
        source = Mock()
        source.active_updates.return_value = {"active_updates": []}
        scenario = SUITE.scenarios["CL01"]
        source.apply.side_effect = [
            {"version_tag": "v1", "activated_id": scenario["new_active_doc_id"],
             "deprecated_ids": scenario["deprecated_doc_ids"]},
            CallFailure("http_error", "HTTP 500", 500),
        ]
        source.rollback.return_value = {"restored_ids": scenario["deprecated_doc_ids"]}
        take_stage = lambda stage, ids, active: {key: {"status": "unscored"} for key in ids}
        ids = selection(SUITE, ["Q41-Q45"], "closed-loop", None)
        with self.assertRaisesRegex(ValueError, "CL02"):
            run_closed_loop(SUITE, source, take_stage, Mock(), [], {}, ids)
        source.rollback.assert_called_once_with("v1")

    def test_journal_keeps_valid_rows_after_partial_final_write(self):
        with TemporaryDirectory() as directory:
            journal = Path(directory) / "main.jsonl"
            journal.write_text('{"id":"Q01","status":"scored"}\n{"id":', encoding="utf-8")
            self.assertEqual(set(read_records(journal)), {"Q01"})
            self.assertTrue(journal.read_text(encoding="utf-8").endswith("\n"))


if __name__ == "__main__":
    unittest.main()
