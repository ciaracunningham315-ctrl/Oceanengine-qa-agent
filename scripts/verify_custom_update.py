"""Black-box test of an unseen, project-private note in a disposable demo database."""
import argparse
import json
import re
import secrets
import urllib.error
import urllib.request
from pathlib import Path
from uuid import uuid4
from datetime import datetime, timezone


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url",required=True,help="一次性数据库对应的 Harness 地址")
    parser.add_argument("--out",required=True,type=Path)
    args=parser.parse_args()
    base=args.url.rstrip("/")
    def call(route,payload):
        request=urllib.request.Request(base+route,data=json.dumps(payload).encode(),headers={"Content-Type":"application/json"})
        with urllib.request.urlopen(request,timeout=150) as response:
            return json.load(response)
    label="青檀复核单"+uuid4().hex[:5]
    initial=13+secrets.randbelow(6)
    updated=22+secrets.randbelow(6)
    project="local_ads"
    role="local_ads_ops"
    question=f"本地推团队的《{label}签收时限》规定，运营收到该复核单后，最迟应在几个小时内签收？"
    sample={"run_at":datetime.now(timezone.utc).isoformat(),"label":label,"question":question,"initial_hours":initial,"updated_hours":updated,"phases":{}}
    def step(key,expected,id):
        attempts=[]
        for _ in range(2):
            result=call("/api/chat",{"query":question,"user_role":role,"session_id":str(uuid4())})
            attempts.append(result)
            if result.get("backend")=="llm" or not result.get("fallback_reason"):
                break
        sample.setdefault("attempts",{})[key]=attempts
        sample["phases"][key]=result
        assert result.get("backend")=="llm",f"{key}: {result.get('fallback_reason') or result.get('backend')}"
        assert re.search(rf"(?<!\d){expected}\s*(?:个)?\s*小时",result["answer"]),f"{key}: 签收时限不符"
        assert id in {e["doc_id"] for e in result["citations"]},f"{key}: 缺少本次录入的来源"
    tag=None
    try:
        ingested=call("/api/knowledge/ingest",{"title":label+"签收时限","raw_text":f"会议正式确认：本地推运营收到{label}后，最迟应在{initial}小时内签收。此条为团队内部规则。","project_id":project,"user_role":role})
        sample["ingest"]=ingested
        old=ingested["doc_id"]
        assert ingested["status"]=="active"
        step("before",initial,old)
        new="ingested:"+uuid4().hex
        payload={"deprecated_doc_ids":[old],"new_document":{"doc_id":new,"title":label+"签收时限修订通知","text":f"自通知发布起，本地推团队将{label}的签收时限修订为{updated}小时。运营收到该单后最迟应在{updated}小时内签收。","project_id":project}}
        try:
            call("/api/feedback/apply",{"user_role":"qianchuan_ops","custom_update":payload})
        except urllib.error.HTTPError as e:
            sample["unrelated_role_http"]=e.code
            assert e.code in (403,404)
        else:
            raise AssertionError("其他项目角色不应能发布本项目私有更新")
        applied=call("/api/feedback/apply",{"user_role":role,"custom_update":payload})
        tag=applied["version_tag"]
        sample["apply"]=applied
        step("updated",updated,applied["activated_id"])
    finally:
        if tag:
            sample["rollback"]=call("/api/feedback/rollback/"+tag,{"user_role":role})
        args.out.parent.mkdir(parents=True,exist_ok=True)
        args.out.write_text(json.dumps(sample,ensure_ascii=False,indent=2))
    step("restored",initial,old)
    args.out.write_text(json.dumps(sample,ensure_ascii=False,indent=2))
    print(f"PASS · 自定义摄入、跨角色写入隔离、{initial} → {updated} → {initial} 小时、三次真实模型引用")

if __name__=="__main__":
    main()
