"""Start the local QA demo; stop only children of this supervisor."""
import argparse
import os
import secrets
import signal
import socket
import subprocess
import sys
import time
import urllib.request

from check_models import ROOT, settings


def wait_ready(url, child, seconds):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if child.poll() is not None:
            raise RuntimeError(f"服务提前退出，退出码 {child.returncode}")
        try:
            with urllib.request.urlopen(url, timeout=3) as response:
                if response.status == 200:
                    return
        except OSError:
            pass
        time.sleep(.5)
    raise TimeoutError(f"服务启动超时 {url}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--rag-port", type=int, default=8001)
    parser.add_argument("--harness-port", type=int, default=3001)
    parser.add_argument("--web-port", type=int, default=5173)
    args = parser.parse_args()
    ports = (args.rag_port,args.harness_port,args.web_port)
    if len(set(ports)) != 3:
        raise ValueError("三个服务需要不同的端口")
    for port in ports:
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try: sock.bind(("127.0.0.1", port))
            except OSError as exc: raise RuntimeError(f"本地端口 {port} 已被占用") from exc
    env = settings()
    env.setdefault("KB_SUITE_DIR", str(ROOT/"data/suite"))
    env["RAG_INTERNAL_TOKEN"] = env.get("RAG_INTERNAL_TOKEN") or secrets.token_urlsafe(32)
    env["HARNESS_PORT"] = str(args.harness_port)
    rag_url = f"http://127.0.0.1:{args.rag_port}"
    harness_url = f"http://127.0.0.1:{args.harness_port}"
    web_url = f"http://127.0.0.1:{args.web_port}"
    env["RAG_BASE_URL"] = rag_url
    # Vite never receives model keys or the service-to-service credential.
    ui_env = {key: os.environ[key] for key in ("PATH","HOME","TMPDIR","LANG","LC_ALL") if key in os.environ}
    ui_env["HARNESS_URL"] = harness_url
    ui_env["UI_CACHE_DIR"] = str(ROOT / ".runtime" / f"vite-{args.web_port}")
    jobs = [
        ("rag-service",[sys.executable,"-m","uvicorn","app:app","--host","127.0.0.1","--port",str(args.rag_port)],rag_url+"/health",env),
        ("harness-server",["node","--import","tsx","src/index.ts"],harness_url+"/health",env),
        ("web-ui",["./node_modules/.bin/vite","--host","127.0.0.1","--port",str(args.web_port),"--strictPort"],web_url,ui_env)
    ]
    children = []
    def stop(_sig, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, stop)
    try:
        for folder,cmd,url,child_env in jobs:
            proc = subprocess.Popen(cmd,cwd=ROOT/folder,env=child_env,start_new_session=True)
            children.append(proc)
            wait_ready(url,proc,600 if folder=="rag-service" else 35)
        print(f"工作台已就绪  {web_url}   Ctrl+C 关闭三个服务",flush=True)
        while all(p.poll() is None for p in children): time.sleep(.7)
        raise RuntimeError("服务进程提前退出，请检查上方日志")
    except KeyboardInterrupt:
        return
    finally:
        for child in reversed(children):
            if child.poll() is None:
                os.killpg(child.pid,signal.SIGTERM)
        for child in children:
            try: child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid,signal.SIGKILL)
                child.wait()


if __name__=="__main__":
    try: main()
    except (RuntimeError, OSError, ValueError) as exc:
        sys.exit(str(exc))
