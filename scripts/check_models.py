"""Smoke-test the three configured model endpoints without logging credentials."""
import concurrent.futures
import json
import os
import sys
import urllib.error
import urllib.request

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

def settings():
    values = {}
    if (ROOT / ".env").exists():
        for line in (ROOT / ".env").read_text().splitlines():
            if line.strip() and not line.lstrip().startswith("#") and "=" in line:
                name, value = line.split("=", 1)
                values[name.strip()] = value.strip().strip('"').strip("'")
    return {**values, **os.environ}

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

def probe(job):
    name, model, url, key, payload, check = job
    request = urllib.request.Request(url, data=json.dumps({"model":model, **payload}).encode(), headers={
        "Content-Type":"application/json", "Authorization":"Bearer "+key})
    try:
        with urllib.request.build_opener(NoRedirect).open(request,timeout=90) as res:
            ok = check(json.load(res))
            return {"service":name,"model":model,"http":res.status,"ok":bool(ok)}
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read())
            code = body.get("code") or body.get("error",{}).get("code")
        except (ValueError,AttributeError): code = None
        return {"service":name,"model":model,"http":e.code,"error":code,"ok":False}
    except Exception as e:
        return {"service":name,"model":model,"error":type(e).__name__,"ok":False}

def main():
    env = settings()
    jobs=[
        ("chat",env["DEEPSEEK_MODEL"],env["DEEPSEEK_BASE_URL"].rstrip("/")+"/chat/completions",env["DEEPSEEK_API_KEY"],
         {"messages":[{"role":"user","content":"请仅回复 OK"}],"max_tokens":120,"stream":False},lambda b:b["choices"][0]["message"]["content"]),
        ("embedding",env["RAG_DASHSCOPE_MODEL"],env["RAG_DASHSCOPE_BASE_URL"].rstrip("/")+"/embeddings",env["DASHSCOPE_API_KEY"],
         {"input":["项目规则"],"dimensions":1024},lambda b:len(b["data"][0]["embedding"])==1024),
        ("rerank",env["RAG_RERANK_MODEL"],env["RAG_DASHSCOPE_RERANK_URL"],env["DASHSCOPE_API_KEY"],
         {"input":{"query":"项目规则","documents":["项目规则文档","天气预报"]},"parameters":{"top_n":1}},lambda b:b["output"]["results"][0]["index"]==0)
    ]
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        rows=list(pool.map(probe,jobs))
    print(json.dumps(rows,ensure_ascii=False,indent=2))
    return int(any(not r["ok"] for r in rows))

if __name__=="__main__":
    sys.exit(main())
