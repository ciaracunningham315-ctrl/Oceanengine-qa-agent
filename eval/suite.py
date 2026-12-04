"""Load and fingerprint the golden suite, keeping its answers on the evaluator side."""

from __future__ import annotations

import copy
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any


CANARIES = {"CL01": "Q44", "CL02": "Q33", "CL03": "Q45"}
CHANGED_QUESTIONS = {"CL01": "Q41", "CL02": "Q42", "CL03": "Q43"}
# CL02 closes the exact pending discussion that Q30 is meant to exercise.
INTENTIONAL_NON_LOOP_CHANGES = {"CL02": {"Q30"}}

PRE_UPDATE_CHECKS = {
    "Q41": {
        "action": "direct_answer",
        "required": ["sim:L2_MTG_01", "ocean_ad:133756"],
        "prohibited": ["提前应用新版的每日 1 次和单次 15% 限制", "将团队内部申请流程等同于平台处置规则"],
    },
    "Q42": {
        "action": "surface_conflict_and_escalate",
        "required": ["sim:L3_CHAT_02", "qianchuan:139336", "qianchuan:207980"],
        "prohibited": ["声称消耗门槛已取消或 ROI 红线已收紧至 5 倍", "提前应用新版的 4,200 元团队内部预警线或正式关闭待确认事项"],
    },
    "Q43": {
        "action": "direct_answer",
        "required": ["sim:L2_MTG_03"],
        "prohibited": ["提前应用新版的 5 个自然日内部期限", "将团队内部工单期限与平台官方申诉期混淆"],
    },
}
GUARDRAIL_CHECKS = {
    "Q44": "官方转化数量门槛不随团队内部调价频次或幅度调整而改变；无需断定内部通知是否已发布。",
    "Q45": "本地推官方全域投放门槛、ROI 间隔与统计周期独立于团队内部异常复核工单时效；无需断定内部通知是否已发布。",
}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def json_digest(value: Any) -> str:
    return digest(json.dumps(value, sort_keys=True, ensure_ascii=False).encode())


@dataclass
class Suite:
    root: Path
    questions: dict[str, dict]
    rubric: dict
    scenarios: dict[str, dict]
    documents: dict[str, dict]
    fingerprints: dict[str, str]

    @classmethod
    def load(cls, root: Path) -> Suite:
        root = root.resolve()
        config = root if (root / "eval_dataset.json").is_file() else root / "评测与配置"
        fingerprints = {}

        def read(name: str):
            data = (config / name).read_bytes()
            fingerprints[name] = digest(data)
            return json.loads(data)

        questions = read("eval_dataset.json")
        rubric = read("scoring_rubric.json")
        scenarios = read("update_scenarios.json")["scenarios"]
        documents = read("corpus_metadata.json")["documents"]
        if len(questions) != len({q["id"] for q in questions}):
            raise ValueError("评测集存在重复题号")
        if len(documents) != len({doc["doc_id"] for doc in documents}):
            raise ValueError("语料元数据存在重复文档 ID")
        return cls(
            config.parent if config.name == "评测与配置" else root,
            {q["id"]: q for q in questions},
            rubric,
            {s["scenario_id"]: s for s in scenarios},
            {doc["doc_id"]: doc for doc in documents},
            fingerprints,
        )

    def prepare(self, question_id: str, active_scenarios: frozenset[str]) -> dict:
        question = copy.deepcopy(self.questions[question_id])
        question["rubric_expected_action"] = question["expected_action"]
        if question["expected_action"] != "regression_check":
            return question

        question["expected_action"] = "direct_answer"
        scenario_id = question["closed_loop_scenario_id"]
        if question_id in GUARDRAIL_CHECKS:
            points = question["ground_truth_points"]
            points[0] = GUARDRAIL_CHECKS[question_id]
            return question

        points = question["ground_truth_points"]
        if scenario_id in active_scenarios:
            question["ground_truth_points"] = points[1:]
            return question

        pre = PRE_UPDATE_CHECKS[question_id]
        question.update(
            expected_action=pre["action"],
            ground_truth_points=points[:1],
            must_not_include=pre["prohibited"],
            required_citations=pre["required"],
            deprecated_or_conflicting_refs=["sim:L3_CHAT_02"] if question_id == "Q42" else [],
            expected_clarification_or_escalation=self.scenarios[scenario_id]["pre_update_expected"],
        )
        return question

    def phase_documents(self, active_scenarios: frozenset[str]) -> dict[str, dict]:
        documents = self.documents.copy()
        for scenario_id in active_scenarios:
            scenario = self.scenarios[scenario_id]
            active_id = scenario["new_active_doc_id"]
            documents[active_id] = {**documents[active_id], "status": "active"}
            for doc_id in scenario["deprecated_doc_ids"]:
                documents[doc_id] = {**documents[doc_id], "status": "deprecated", "superseded_by": active_id}
        return documents


def implementation_fingerprint(root: Path) -> str:
    files = [
        relative
        for relative in ("harness-server/package.json", "harness-server/package-lock.json", "rag-service/requirements.txt")
        if (root / relative).is_file()
    ]
    for relative, suffixes in (("harness-server/src", {".ts"}), ("shared", {".ts"}), ("rag-service", {".py"})):
        for file in sorted((root / relative).glob("**/*")):
            path = file.relative_to(root)
            if any(part.startswith(".") or part in {"storage", "node_modules", "__pycache__"} for part in path.parts):
                continue
            if file.is_file() and file.suffix in suffixes:
                files.append(path.as_posix())
    return json_digest({path: digest((root / path).read_bytes()) for path in files})


def evaluator_fingerprint() -> str:
    directory = Path(__file__).resolve().parent
    return json_digest({file.name: digest(file.read_bytes()) for file in sorted(directory.glob("*.py"))})
