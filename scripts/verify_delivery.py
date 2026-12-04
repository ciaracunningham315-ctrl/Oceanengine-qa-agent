"""Verify that packaged project sources and reports do not contain configured API keys."""
from check_models import ROOT, settings

def main():
    private = [v.encode() for k,v in settings().items() if k in {
        'DEEPSEEK_API_KEY','DASHSCOPE_API_KEY','EVAL_JUDGE_API_KEY','RAG_INTERNAL_TOKEN'
    } and len(v)>12]
    skip = {'.git','.runtime','.venv','node_modules','__pycache__','storage','.pytest_cache'}
    inspected=0
    for folder in ('rag-service','harness-server','web-ui','eval','scripts','shared','验证记录','data/suite'):
        for path in (ROOT/folder).rglob('*'):
            if not path.is_file() or skip.intersection(path.relative_to(ROOT).parts):continue
            content=path.read_bytes()
            if any(key in content for key in private):
                raise SystemExit(f'凭证检查失败，文件 {path.relative_to(ROOT)}')
            inspected+=1
    for path in ROOT.iterdir():
        if path.is_file() and path.name not in ('.env','.DS_Store') and not path.name.startswith('.env.local'):
            if any(key in path.read_bytes() for key in private):
                raise SystemExit(f'凭证检查失败，文件 {path.name}')
    print(f'PASS · 检查了 {inspected} 个项目文件及根目录交付物')

if __name__=='__main__':
    main()
