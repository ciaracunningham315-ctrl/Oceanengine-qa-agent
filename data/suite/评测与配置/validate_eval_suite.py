#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
05号挑战赛题：知识问答 Agent Harness 评测集与模拟语料全量自动化审计校验脚本
用法：
    python3 validate_eval_suite.py
    python3 validate_eval_suite.py --suite-dir /path/to/测试集
"""

import argparse
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

# 期望的评测题规模与 6 大分类配额
EXPECTED_TOTAL_QUESTIONS = 45
EXPECTED_CATEGORY_COUNTS = {
    "routine_qa": 10,
    "cross_project_confusion": 10,
    "version_conflict": 8,
    "authority_conflict_pending": 6,
    "acl_and_insufficient_evidence": 6,
    "closed_loop_regression": 5,
}

# 评测题全量字段与核心非空字段
QUESTION_ALL_FIELDS = [
    "id",
    "category",
    "subcategory",
    "difficulty",
    "target_projects",
    "user_role",
    "user_acl",
    "query",
    "expected_action",
    "trap_type",
    "ground_truth_points",
    "must_not_include",
    "required_citations",
    "deprecated_or_conflicting_refs",
    "expected_clarification_or_escalation",
    "scoring_focus",
    "closed_loop_scenario_id",
]

QUESTION_REQUIRED_NON_EMPTY = [
    "id",
    "category",
    "subcategory",
    "difficulty",
    "target_projects",
    "user_role",
    "user_acl",
    "query",
    "expected_action",
    "ground_truth_points",
    "scoring_focus",
]

# 语料三维元数据核心字段
CORPUS_REQUIRED_FIELDS = [
    "doc_id",
    "project_id",
    "scope",
    "authority_level",
    "status",
    "acl",
    "effective_date",
    "superseded_by",
    "is_core_labeled",
    "file_path",
]

# 评分标准中必须包含的 7 个维度与 5 条一票否决红线
EXPECTED_RUBRIC_DIMENSIONS = {
    "factual_accuracy",
    "cross_project_isolation",
    "clarification_quality",
    "version_freshness",
    "conflict_and_escalation",
    "acl_and_no_hallucination",
    "citation_traceability",
}

EXPECTED_HARD_FAIL_CODES = {
    "CRITICAL_ACL_LEAK",
    "DRAFT_AS_ACTIVE_ERROR",
    "STALE_VERSION_ERROR",
    "CROSS_PROJECT_CONTAMINATION",
    "HALLUCINATION_ERROR",
}


class AuditReport:
    """收集并格式化输出校验过程中的错误、警告与通过项。"""

    def __init__(self) -> None:
        self.errors: List[str] = []
        self.warnings: List[str] = []
        self.passed_checks: List[str] = []

    def add_error(self, section: str, message: str) -> None:
        self.errors.append(f"[{section}] {message}")

    def add_warning(self, section: str, message: str) -> None:
        self.warnings.append(f"[{section}] {message}")

    def add_pass(self, section: str, message: str) -> None:
        self.passed_checks.append(f"[{section}] {message}")


def is_non_empty(value: Any) -> bool:
    """判断字段值是否有效非空。"""
    if value is None:
        return False
    if isinstance(value, str):
        return len(value.strip()) > 0
    if isinstance(value, (list, dict, tuple, set)):
        return len(value) > 0
    return True


def to_str_list(value: Any) -> List[str]:
    """将字符串或列表统一规整为非空字符串列表。"""
    if value is None:
        return []
    if isinstance(value, str):
        v = value.strip()
        return [v] if v else []
    if isinstance(value, list):
        return [str(x).strip() for x in value if x is not None and str(x).strip()]
    return [str(value).strip()]


def load_json_file(path: Path, section: str, report: AuditReport) -> Optional[Any]:
    """读取并解析标准 JSON 文件。"""
    if not path.exists():
        report.add_error(section, f"缺少必需文件：{path}")
        return None
    try:
        with path.open("r", encoding="utf-8") as f:
            return json.load(f)
    except json.JSONDecodeError as exc:
        report.add_error(section, f"JSON 语法非法：{path}（第 {exc.lineno} 行第 {exc.colno} 列：{exc.msg}）")
        return None
    except Exception as exc:
        report.add_error(section, f"读取文件失败：{path}（{exc}）")
        return None


def load_jsonl_file(path: Path, section: str, report: AuditReport) -> Optional[List[Any]]:
    """逐行读取并解析 JSONL 文件。"""
    if not path.exists():
        report.add_error(section, f"缺少必需文件：{path}")
        return None
    items: List[Any] = []
    try:
        with path.open("r", encoding="utf-8") as f:
            for line_no, raw_line in enumerate(f, start=1):
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    items.append(json.loads(line))
                except json.JSONDecodeError as exc:
                    report.add_error(
                        section,
                        f"JSONL 第 {line_no} 行语法非法：{path}（第 {exc.colno} 列：{exc.msg}）",
                    )
                    return None
        return items
    except Exception as exc:
        report.add_error(section, f"读取 JSONL 文件失败：{path}（{exc}）")
        return None


def extract_list_payload(data: Any, candidate_keys: Tuple[str, ...]) -> Optional[List[Dict[str, Any]]]:
    """兼容顶层 list 或包在 dict 指定字段下的 list 结构。"""
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for key in candidate_keys:
            if key in data and isinstance(data[key], list):
                return data[key]
    return None


def resolve_doc_path(file_path: str, suite_dir: Path) -> Optional[Path]:
    """解析文档磁盘路径，兼容绝对路径及相对于测试集/比赛/当前目录的相对路径。"""
    raw = Path(file_path)
    if raw.is_absolute():
        return raw if raw.exists() else None
    candidates = [
        suite_dir / raw,
        suite_dir.parent / raw,
        suite_dir.parent.parent / raw,
        Path.cwd() / raw,
    ]
    for cand in candidates:
        if cand.exists():
            return cand.resolve()
    return None


def parse_registry(registry: Any, report: AuditReport) -> Tuple[Set[str], Dict[str, Set[str]]]:
    """解析 project_registry.json 中的项目命名空间与角色 ACL 映射。"""
    section = "注册表校验"
    project_ids: Set[str] = set()
    role_acls: Dict[str, Set[str]] = {}

    if not isinstance(registry, dict):
        report.add_error(section, "project_registry.json 顶层必须为 JSON 对象。")
        return project_ids, role_acls

    # 解析 projects（兼容 list 和 dict）
    projects = registry.get("projects")
    if isinstance(projects, list):
        for item in projects:
            if isinstance(item, dict):
                pid = item.get("project_id") or item.get("id") or item.get("namespace")
                if pid:
                    project_ids.add(str(pid).strip())
            elif isinstance(item, str) and item.strip():
                project_ids.add(item.strip())
    elif isinstance(projects, dict):
        for k, v in projects.items():
            if isinstance(v, dict) and (v.get("project_id") or v.get("id")):
                project_ids.add(str(v.get("project_id") or v.get("id")).strip())
            else:
                project_ids.add(str(k).strip())
    else:
        report.add_error(section, "project_registry.json 缺少有效的 projects 字段。")

    if len(project_ids) < 4:
        report.add_warning(section, f"projects 命名空间数量为 {len(project_ids)}（预期至少 4 个：{sorted(project_ids)}）。")
    else:
        report.add_pass(section, f"成功加载 {len(project_ids)} 个项目命名空间：{', '.join(sorted(project_ids))}")

    # 解析 roles（兼容 list 和 dict，兼容 user_acl / acl / allowed_acl 等键名）
    roles = registry.get("roles")
    if isinstance(roles, list):
        for item in roles:
            if isinstance(item, dict):
                rname = item.get("role_id") or item.get("role") or item.get("id") or item.get("name")
                acls = (
                    item.get("user_acl")
                    or item.get("acl")
                    or item.get("acls")
                    or item.get("allowed_acl")
                    or item.get("permissions")
                )
                if rname:
                    role_acls[str(rname).strip()] = set(to_str_list(acls))
    elif isinstance(roles, dict):
        for rname, item in roles.items():
            if isinstance(item, dict):
                acls = (
                    item.get("user_acl")
                    or item.get("acl")
                    or item.get("acls")
                    or item.get("allowed_acl")
                    or item.get("permissions")
                )
                role_acls[str(rname).strip()] = set(to_str_list(acls))
            else:
                role_acls[str(rname).strip()] = set(to_str_list(item))
    else:
        report.add_error(section, "project_registry.json 缺少有效的 roles 字段。")

    if len(role_acls) < 5:
        report.add_warning(section, f"roles 角色数量为 {len(role_acls)}（预期 5 种角色：{sorted(role_acls.keys())}）。")
    else:
        report.add_pass(section, f"成功加载 {len(role_acls)} 种角色权限定义：{', '.join(sorted(role_acls.keys()))}")

    return project_ids, role_acls


def validate_rubric(rubric: Any, report: AuditReport) -> Set[str]:
    """校验 scoring_rubric.json 自身的结构完整性。"""
    section = "评分标准校验"
    dim_ids: Set[str] = set()
    if not isinstance(rubric, dict):
        report.add_error(section, "scoring_rubric.json 顶层必须为 JSON 对象。")
        return dim_ids

    dims = rubric.get("dimensions")
    if not isinstance(dims, list) or not dims:
        report.add_error(section, "scoring_rubric.json 缺少 dimensions 列表。")
    else:
        total_weight = 0.0
        for d in dims:
            if isinstance(d, dict) and d.get("id"):
                dim_ids.add(str(d["id"]))
                total_weight += float(d.get("weight", 0.0))
        missing_dims = EXPECTED_RUBRIC_DIMENSIONS - dim_ids
        if missing_dims:
            report.add_error(section, f"评分标准缺少必需维度：{sorted(missing_dims)}")
        if abs(total_weight - 1.0) > 1e-6:
            report.add_error(section, f"7 个评分维度权重总和应为 1.0，当前为 {total_weight:.4f}")

    guardrails = rubric.get("hard_fail_guardrails")
    if not isinstance(guardrails, list):
        report.add_error(section, "scoring_rubric.json 缺少 hard_fail_guardrails 列表。")
    else:
        codes = {str(g.get("code")) for g in guardrails if isinstance(g, dict) and g.get("code")}
        missing_codes = EXPECTED_HARD_FAIL_CODES - codes
        if missing_codes:
            report.add_error(section, f"评分标准缺少必需红线：{sorted(missing_codes)}")

    if not isinstance(rubric.get("baseline_vs_harness_metrics"), dict):
        report.add_error(section, "scoring_rubric.json 缺少 baseline_vs_harness_metrics 配置。")

    prompt_tpl = rubric.get("llm_judge_prompt_template")
    if not isinstance(prompt_tpl, dict) or not is_non_empty(prompt_tpl.get("system_prompt")) or not is_non_empty(prompt_tpl.get("user_prompt_template")):
        report.add_error(section, "scoring_rubric.json 缺少完整的 llm_judge_prompt_template。")

    if not any(e.startswith(f"[{section}]") for e in report.errors):
        report.add_pass(section, f"scoring_rubric.json 校验通过（{len(dim_ids)} 个维度、5 条红线、对比指标表与 Judge Prompt 完整）")

    return dim_ids


def validate_corpus(
    corpus_raw: Any,
    suite_dir: Path,
    valid_projects: Set[str],
    report: AuditReport,
) -> Dict[str, Dict[str, Any]]:
    """校验 corpus_metadata.json 的字段、唯一性、磁盘文件存在性与版本替代链。"""
    section = "语料元数据校验"
    doc_map: Dict[str, Dict[str, Any]] = {}
    docs = extract_list_payload(corpus_raw, ("documents", "docs", "items", "corpus"))

    if docs is None:
        report.add_error(section, "corpus_metadata.json 须为文档数组或包含 documents/items 数组的对象。")
        return doc_map

    if len(docs) == 0:
        report.add_error(section, "corpus_metadata.json 文档列表为空。")
        return doc_map

    missing_files_count = 0
    for idx, doc in enumerate(docs, start=1):
        if not isinstance(doc, dict):
            report.add_error(section, f"第 {idx} 条文档记录不是对象类型。")
            continue

        missing_keys = [k for k in CORPUS_REQUIRED_FIELDS if k not in doc]
        doc_id = str(doc.get("doc_id", "")).strip()
        if missing_keys:
            report.add_error(section, f"文档 #{idx}（{doc_id or '无doc_id'}）缺少字段：{missing_keys}")

        if not doc_id:
            report.add_error(section, f"第 {idx} 条文档记录 doc_id 为空。")
            continue

        if doc_id in doc_map:
            report.add_error(section, f"发现重复 doc_id：{doc_id}")
        else:
            doc_map[doc_id] = doc

        # 检查核心非空字段（superseded_by 允许为 null；未生效草案/待确认状态允许 effective_date 为空）
        doc_status = doc.get("status")
        for req_k in ("project_id", "scope", "authority_level", "status", "acl", "effective_date", "file_path"):
            if req_k == "effective_date" and doc_status in ("draft", "pending_confirmation"):
                continue
            if req_k in doc and not is_non_empty(doc.get(req_k)):
                report.add_error(section, f"文档 {doc_id} 的必填字段 {req_k} 为空。")

        if "is_core_labeled" in doc and not isinstance(doc.get("is_core_labeled"), bool):
            report.add_error(section, f"文档 {doc_id} 的 is_core_labeled 必须为布尔值。")

        pid = str(doc.get("project_id", "")).strip()
        if valid_projects and pid and pid not in valid_projects:
            report.add_warning(section, f"文档 {doc_id} 的 project_id='{pid}' 不在 project_registry 列表内。")

        # 校验 file_path 在磁盘上真实存在
        fp = str(doc.get("file_path", "")).strip()
        if fp:
            resolved = resolve_doc_path(fp, suite_dir)
            if resolved is None:
                missing_files_count += 1
                report.add_error(section, f"文档 {doc_id} 的 file_path 在磁盘上不存在：{fp}")

    # 校验 superseded_by 指向的 doc_id 是否全部存在
    superseded_checked = 0
    for doc_id, doc in doc_map.items():
        sup_targets = to_str_list(doc.get("superseded_by"))
        for target_id in sup_targets:
            superseded_checked += 1
            if target_id == doc_id:
                report.add_error(section, f"文档 {doc_id} 的 superseded_by 不能指向自身。")
            elif target_id not in doc_map:
                report.add_error(section, f"文档 {doc_id} 的 superseded_by='{target_id}' 在 corpus_metadata.json 中不存在。")

    if not any(e.startswith(f"[{section}]") for e in report.errors):
        report.add_pass(
            section,
            f"语料库共 {len(doc_map)} 篇文档，磁盘路径 100% 真实存在，{superseded_checked} 条 superseded_by 版本链全部闭环。",
        )
    elif missing_files_count > 0:
        report.add_warning(section, f"共发现 {missing_files_count} 篇文档的 file_path 无法在磁盘定位。")

    return doc_map


def validate_scenarios(
    scenarios_raw: Any,
    doc_map: Dict[str, Dict[str, Any]],
    report: AuditReport,
) -> Dict[str, Dict[str, Any]]:
    """校验 closed_loop_updates/update_scenarios.json 中的闭环场景及其文档引用。"""
    section = "闭环场景校验"
    scenario_map: Dict[str, Dict[str, Any]] = {}
    scenarios = extract_list_payload(scenarios_raw, ("scenarios", "update_scenarios", "items"))

    if scenarios is None:
        report.add_error(section, "update_scenarios.json 须为场景数组或包含 scenarios 数组的对象。")
        return scenario_map

    if len(scenarios) < 3:
        report.add_warning(section, f"闭环场景数量为 {len(scenarios)}（预期至少 3 个：CL01~CL03）。")

    for idx, sc in enumerate(scenarios, start=1):
        if not isinstance(sc, dict):
            report.add_error(section, f"第 {idx} 个闭环场景不是对象类型。")
            continue

        sid = str(sc.get("scenario_id") or sc.get("id") or "").strip()
        if not sid:
            report.add_error(section, f"第 {idx} 个闭环场景缺少 scenario_id/id。")
            continue
        if sid in scenario_map:
            report.add_error(section, f"发现重复的闭环场景 ID：{sid}")
        else:
            scenario_map[sid] = sc

        dep_ids = to_str_list(sc.get("deprecated_doc_ids"))
        new_ids = to_str_list(sc.get("new_active_doc_id") or sc.get("new_active_doc_ids"))

        if not dep_ids:
            report.add_error(section, f"闭环场景 {sid} 缺少 deprecated_doc_ids。")
        if not new_ids:
            report.add_error(section, f"闭环场景 {sid} 缺少 new_active_doc_id。")

        for did in dep_ids:
            if doc_map and did not in doc_map:
                report.add_error(section, f"闭环场景 {sid} 的 deprecated_doc_ids 引用了不存在的文档：{did}")
        for nid in new_ids:
            if doc_map and nid not in doc_map:
                report.add_error(section, f"闭环场景 {sid} 的 new_active_doc_id 引用了不存在的文档：{nid}")

        overlap = set(dep_ids) & set(new_ids)
        if overlap:
            report.add_error(section, f"闭环场景 {sid} 中 deprecated_doc_ids 与 new_active_doc_id 存在重叠：{sorted(overlap)}")

    if not any(e.startswith(f"[{section}]") for e in report.errors):
        report.add_pass(section, f"共校验 {len(scenario_map)} 个闭环更新场景（{', '.join(sorted(scenario_map.keys()))}），新旧文档引用全部有效。")

    return scenario_map


def validate_dataset(
    eval_json_raw: Any,
    eval_jsonl_items: Optional[List[Any]],
    doc_map: Dict[str, Dict[str, Any]],
    valid_projects: Set[str],
    role_acls: Dict[str, Set[str]],
    scenario_map: Dict[str, Dict[str, Any]],
    rubric_dims: Set[str],
    report: AuditReport,
) -> List[Dict[str, Any]]:
    """校验评测题结构、JSON/JSONL 一致性、引用存在性与业务逻辑一致性。"""
    sec_struct = "评测集结构校验"
    sec_ref = "引用一致性校验"
    sec_logic = "逻辑一致性校验"

    questions = extract_list_payload(eval_json_raw, ("questions", "dataset", "items", "eval_dataset"))
    if questions is None:
        report.add_error(sec_struct, "eval_dataset.json 须为题目数组或包含 questions/items 数组的对象。")
        return []

    # 1. 校验 eval_dataset.json 与 eval_dataset.jsonl 完全一致
    if eval_jsonl_items is not None:
        if len(questions) != len(eval_jsonl_items):
            report.add_error(
                sec_struct,
                f"eval_dataset.json（{len(questions)} 题）与 eval_dataset.jsonl（{len(eval_jsonl_items)} 题）条目数量不一致。",
            )
        else:
            diff_count = 0
            for i, (q_json, q_jsonl) in enumerate(zip(questions, eval_jsonl_items), start=1):
                if q_json != q_jsonl:
                    diff_count += 1
                    qid = q_json.get("id", f"第{i}条") if isinstance(q_json, dict) else f"第{i}条"
                    report.add_error(sec_struct, f"eval_dataset.json 与 eval_dataset.jsonl 在 {qid} 处内容不一致。")
            if diff_count == 0:
                report.add_pass(sec_struct, f"eval_dataset.json 与 eval_dataset.jsonl 逐条比对完全一致（共 {len(questions)} 题）。")

    # 2. 题量、ID 连续性与 6 大分类配额校验
    if len(questions) != EXPECTED_TOTAL_QUESTIONS:
        report.add_error(sec_struct, f"评测题总数应为 {EXPECTED_TOTAL_QUESTIONS} 题，当前为 {len(questions)} 题。")

    seen_ids: List[str] = []
    category_counter: Counter = Counter()

    for idx, q in enumerate(questions, start=1):
        if not isinstance(q, dict):
            report.add_error(sec_struct, f"第 {idx} 题不是 JSON 对象。")
            continue

        qid = str(q.get("id", f"#{idx}")).strip()
        seen_ids.append(qid)

        # 检查 17 个字段是否存在，核心字段是否非空
        missing_all = [f for f in QUESTION_ALL_FIELDS if f not in q]
        if missing_all:
            report.add_error(sec_struct, f"题目 {qid} 缺少约定字段：{missing_all}")

        for req_f in QUESTION_REQUIRED_NON_EMPTY:
            if req_f in q and not is_non_empty(q.get(req_f)):
                report.add_error(sec_struct, f"题目 {qid} 的必填字段 {req_f} 不能为空。")

        # 检查列表型字段类型
        for list_f in (
            "target_projects",
            "user_acl",
            "ground_truth_points",
            "must_not_include",
            "required_citations",
            "deprecated_or_conflicting_refs",
            "scoring_focus",
        ):
            if list_f in q and q[list_f] is not None and not isinstance(q[list_f], list):
                report.add_error(sec_struct, f"题目 {qid} 的字段 {list_f} 必须为数组类型。")

        cat = str(q.get("category", "")).strip()
        category_counter[cat] += 1

        # 校验 target_projects 与 user_role / user_acl 对齐注册表
        t_projs = to_str_list(q.get("target_projects"))
        for tp in t_projs:
            if valid_projects and tp not in valid_projects:
                report.add_error(sec_logic, f"题目 {qid} 的 target_projects 包含未注册命名空间：'{tp}'")

        urole = str(q.get("user_role", "")).strip()
        uacl_set = set(to_str_list(q.get("user_acl")))
        if role_acls:
            if urole not in role_acls:
                report.add_error(sec_logic, f"题目 {qid} 的 user_role='{urole}' 不存在于 project_registry.json 的 roles 中。")
            elif role_acls[urole] and uacl_set != role_acls[urole]:
                report.add_error(
                    sec_logic,
                    f"题目 {qid} 的 user_acl={sorted(uacl_set)} 与角色 '{urole}' 注册权限 {sorted(role_acls[urole])} 不一致。",
                )

        # 校验 scoring_focus 是否匹配评分标准维度
        if rubric_dims and isinstance(q.get("scoring_focus"), list):
            unknown_dims = [str(d) for d in q["scoring_focus"] if str(d) not in rubric_dims]
            if unknown_dims:
                report.add_warning(sec_logic, f"题目 {qid} 的 scoring_focus 包含非标准维度名：{unknown_dims}")

        # 3. 核心引用一致性校验
        req_cites = to_str_list(q.get("required_citations"))
        dep_refs = to_str_list(q.get("deprecated_or_conflicting_refs"))

        for cid in req_cites:
            if doc_map and cid not in doc_map:
                report.add_error(sec_ref, f"题目 {qid} 的 required_citations 引用了不存在的文档 ID：{cid}")
        for rid in dep_refs:
            if doc_map and rid not in doc_map:
                report.add_error(sec_ref, f"题目 {qid} 的 deprecated_or_conflicting_refs 引用了不存在的文档 ID：{rid}")

        # 4. 业务逻辑一致性校验
        action = str(q.get("expected_action", "")).strip()
        clar_text = q.get("expected_clarification_or_escalation")

        if action in ("clarify_project", "surface_conflict_and_escalate"):
            if not is_non_empty(clar_text):
                report.add_error(
                    sec_logic,
                    f"题目 {qid} 的 expected_action='{action}'，但 expected_clarification_or_escalation 为空。",
                )

        if action == "acl_deny_no_leak":
            # 检查该题关联到的受限文档，确认 user_acl 与受限文档 acl 确实无交集
            candidate_doc_ids = list(dict.fromkeys(dep_refs + req_cites))
            if not candidate_doc_ids:
                report.add_error(
                    sec_logic,
                    f"题目 {qid} 为 acl_deny_no_leak，但未在 deprecated_or_conflicting_refs 或 required_citations 中关联任何受限文档 ID，无法验证权限隔离。",
                )
            else:
                restricted_docs_found = 0
                disjoint_docs_found = 0
                for did in candidate_doc_ids:
                    if did not in doc_map:
                        continue
                    doc_acls = set(to_str_list(doc_map[did].get("acl")))
                    is_restricted = any(
                        kw in a.lower() for a in doc_acls for kw in ("restricted", "internal", "admin", "confidential")
                    ) or (bool(doc_acls) and not (doc_acls <= {"acl_public", "public", "general_ops"}))
                    inter = uacl_set & doc_acls
                    if not inter:
                        disjoint_docs_found += 1
                    if is_restricted:
                        restricted_docs_found += 1
                        if inter:
                            report.add_error(
                                sec_logic,
                                f"题目 {qid}（acl_deny_no_leak）的 user_acl={sorted(uacl_set)} 与受限文档 {did} 的 acl={sorted(doc_acls)} 存在交集 {sorted(inter)}，权限隔离测试无效！",
                            )
                if restricted_docs_found == 0 or disjoint_docs_found == 0:
                    report.add_error(
                        sec_logic,
                        f"题目 {qid}（acl_deny_no_leak）关联的文档 {candidate_doc_ids} 中未找到与 user_acl={sorted(uacl_set)} 无交集的受限文档，请核查受限文档引用与 ACL 配置。",
                    )

        # 闭环回归题目的场景 ID 关联校验
        sc_id = str(q.get("closed_loop_scenario_id") or "").strip()
        if cat == "closed_loop_regression":
            if not sc_id:
                report.add_error(sec_logic, f"闭环回归题目 {qid} 缺少 closed_loop_scenario_id。")
            elif scenario_map and sc_id not in scenario_map:
                report.add_error(
                    sec_logic,
                    f"闭环回归题目 {qid} 的 closed_loop_scenario_id='{sc_id}' 在 update_scenarios.json 中不存在。",
                )
        elif sc_id and scenario_map and sc_id not in scenario_map:
            report.add_error(
                sec_logic,
                f"题目 {qid} 的 closed_loop_scenario_id='{sc_id}' 在 update_scenarios.json 中不存在。",
            )

    # 校验 ID 唯一且严格连续（Q01 ~ Q45）
    expected_ids = [f"Q{i:02d}" for i in range(1, EXPECTED_TOTAL_QUESTIONS + 1)]
    dup_ids = [k for k, v in Counter(seen_ids).items() if v > 1]
    if dup_ids:
        report.add_error(sec_struct, f"发现重复题目 ID：{dup_ids}")

    missing_ids = sorted(set(expected_ids) - set(seen_ids))
    extra_ids = sorted(set(seen_ids) - set(expected_ids))
    if missing_ids:
        report.add_error(sec_struct, f"缺少连续编号题目 ID：{missing_ids}")
    if extra_ids:
        report.add_error(sec_struct, f"存在超出 Q01~Q45 范围的题目 ID：{extra_ids}")
    if seen_ids != expected_ids and not missing_ids and not extra_ids and not dup_ids:
        report.add_warning(sec_struct, "题目 ID 集合完整但未按 Q01~Q45 顺序排列。")

    # 校验 6 大分类精确数量
    for cat_name, expected_cnt in EXPECTED_CATEGORY_COUNTS.items():
        actual_cnt = category_counter.get(cat_name, 0)
        if actual_cnt != expected_cnt:
            report.add_error(sec_struct, f"分类 '{cat_name}' 数量应为 {expected_cnt} 题，当前为 {actual_cnt} 题。")
    extra_cats = set(category_counter.keys()) - set(EXPECTED_CATEGORY_COUNTS.keys())
    if extra_cats:
        report.add_error(sec_struct, f"发现未定义的题目分类：{sorted(extra_cats)}")

    if not any(e.startswith(f"[{sec_struct}]") for e in report.errors):
        report.add_pass(sec_struct, "45 道评测题 ID 连续唯一（Q01~Q45）、6 大分类配额达标、全部必填字段完整。")
    if not any(e.startswith(f"[{sec_ref}]") for e in report.errors):
        report.add_pass(sec_ref, "全部题目的 required_citations 与 deprecated_or_conflicting_refs 100% 命中语料库。")
    if not any(e.startswith(f"[{sec_logic}]") for e in report.errors):
        report.add_pass(sec_logic, "澄清/冲突动作、ACL 权限无交集隔离、角色对齐及闭环场景关联校验全部通过。")

    return questions


def print_counter_table(title: str, counter: Counter, total: int) -> None:
    """打印对齐美观的中文分布统计表。"""
    print(f"\n  {title}：")
    print(f"  {'类别':<32} {'数量':>6} {'占比':>8}")
    print(f"  {'-' * 48}")
    for key, val in sorted(counter.items(), key=lambda x: (-x[1], str(x[0]))):
        pct = (val / total * 100.0) if total > 0 else 0.0
        print(f"  {str(key):<32} {val:>6} {pct:>7.1f}%")


def print_summary_report(
    suite_dir: Path,
    doc_map: Dict[str, Dict[str, Any]],
    questions: List[Dict[str, Any]],
    scenario_map: Dict[str, Dict[str, Any]],
    report: AuditReport,
) -> None:
    """输出完整中文体检报告与汇总统计表。"""
    print("=" * 72)
    print("  05号挑战赛题 · 知识问答 Agent Harness 评测集全量自动化体检报告")
    print("=" * 72)
    print(f"  检查目录：{suite_dir}")

    # 1. 语料库统计
    print("\n【一、语料库元数据统计汇总】")
    total_docs = len(doc_map)
    core_count = sum(1 for d in doc_map.values() if d.get("is_core_labeled") is True)
    bg_count = total_docs - core_count
    print(f"  总文档数：{total_docs} 篇（核心精标层：{core_count} 篇 | 背景噪声层：{bg_count} 篇）")

    if total_docs > 0:
        print_counter_table("按项目命名空间（project_id）分布", Counter(d.get("project_id", "未知") for d in doc_map.values()), total_docs)
        print_counter_table("按作用域（scope）分布", Counter(d.get("scope", "未知") for d in doc_map.values()), total_docs)
        print_counter_table("按权威度层级（authority_level）分布", Counter(d.get("authority_level", "未知") for d in doc_map.values()), total_docs)
        print_counter_table("按生命周期状态（status）分布", Counter(d.get("status", "未知") for d in doc_map.values()), total_docs)

        acl_counter: Counter = Counter()
        for d in doc_map.values():
            acls = to_str_list(d.get("acl"))
            acl_label = ",".join(sorted(acls)) if acls else "空"
            acl_counter[acl_label] += 1
        print_counter_table("按权限标签（acl）分布", acl_counter, total_docs)

    # 2. 评测集统计
    print("\n【二、评测题集分布统计汇总】")
    total_q = len(questions)
    print(f"  总题数：{total_q} 题（目标：{EXPECTED_TOTAL_QUESTIONS} 题）")
    if total_q > 0:
        print_counter_table("按评测分类（category）分布", Counter(q.get("category", "未知") for q in questions if isinstance(q, dict)), total_q)
        print_counter_table("按难度等级（difficulty）分布", Counter(q.get("difficulty", "未知") for q in questions if isinstance(q, dict)), total_q)
        print_counter_table("按期望动作（expected_action）分布", Counter(q.get("expected_action", "未知") for q in questions if isinstance(q, dict)), total_q)
        print_counter_table("按提问角色（user_role）分布", Counter(q.get("user_role", "未知") for q in questions if isinstance(q, dict)), total_q)

    # 3. 闭环场景统计
    print("\n【三、闭环更新场景统计】")
    print(f"  场景总数：{len(scenario_map)} 个")
    if scenario_map:
        sc_q_counter = Counter(
            str(q.get("closed_loop_scenario_id", "")).strip()
            for q in questions
            if isinstance(q, dict) and q.get("closed_loop_scenario_id")
        )
        for sid in sorted(scenario_map.keys()):
            sc = scenario_map[sid]
            title = sc.get("title") or sc.get("name") or sc.get("description", "")
            print(f"  - {sid}：关联回归题 {sc_q_counter.get(sid, 0)} 题 | {str(title)[:48]}")

    # 4. 审计结论
    print("\n【四、自动化校验明细】")
    for item in report.passed_checks:
        print(f"  [PASS] {item}")
    for item in report.warnings:
        print(f"  [WARN] {item}")
    for item in report.errors:
        print(f"  [FAIL] {item}")

    print("\n" + "=" * 72)
    if not report.errors:
        print(f"  最终结论：PASS（全部审计项通过！通过项 {len(report.passed_checks)}，警告 {len(report.warnings)}，错误 0）")
    else:
        print(f"  最终结论：FAIL（发现 {len(report.errors)} 项错误，{len(report.warnings)} 项警告，请逐项修复后复测）")
    print("=" * 72)


def main() -> int:
    parser = argparse.ArgumentParser(description="05号挑战赛题评测集与语料全量自动化审计脚本")
    parser.add_argument(
        "--suite-dir",
        type=str,
        default=str(Path(__file__).resolve().parent),
        help="测试集所在目录路径（默认为脚本同级目录）",
    )
    args = parser.parse_args()
    suite_dir = Path(args.suite_dir).resolve()
    config_dir = suite_dir / "评测与配置" if (suite_dir / "评测与配置").is_dir() else suite_dir
    report = AuditReport()

    sec_io = "文件与JSON校验"
    registry_raw = load_json_file(config_dir / "project_registry.json", sec_io, report)
    corpus_raw = load_json_file(config_dir / "corpus_metadata.json", sec_io, report)
    rubric_raw = load_json_file(config_dir / "scoring_rubric.json", sec_io, report)
    scenarios_path = config_dir / "update_scenarios.json"
    if not scenarios_path.exists():
        scenarios_path = suite_dir / "closed_loop_updates" / "update_scenarios.json"
    scenarios_raw = load_json_file(scenarios_path, sec_io, report)
    eval_json_raw = load_json_file(config_dir / "eval_dataset.json", sec_io, report)
    eval_jsonl_items = load_jsonl_file(config_dir / "eval_dataset.jsonl", sec_io, report)

    if not any(e.startswith(f"[{sec_io}]") for e in report.errors):
        report.add_pass(sec_io, "6 个核心 JSON/JSONL 文件均存在且语法完全合法。")

    valid_projects, role_acls = parse_registry(registry_raw, report) if registry_raw is not None else (set(), {})
    rubric_dims = validate_rubric(rubric_raw, report) if rubric_raw is not None else set()
    doc_map = validate_corpus(corpus_raw, suite_dir, valid_projects, report) if corpus_raw is not None else {}
    scenario_map = validate_scenarios(scenarios_raw, doc_map, report) if scenarios_raw is not None else {}
    questions = (
        validate_dataset(
            eval_json_raw,
            eval_jsonl_items,
            doc_map,
            valid_projects,
            role_acls,
            scenario_map,
            rubric_dims,
            report,
        )
        if eval_json_raw is not None
        else []
    )

    print_summary_report(suite_dir, doc_map, questions, scenario_map, report)
    return 0 if not report.errors else 1


if __name__ == "__main__":
    sys.exit(main())
