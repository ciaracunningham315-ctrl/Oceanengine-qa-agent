"""Create a local submission archive from a positive list of deliverables."""
import argparse
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

from check_models import ROOT, settings
from verify_delivery import main as verify_private_values

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('output',type=Path)
    parser.add_argument('--report-dir',action='append',default=[],help='评测目录名称，可传多次')
    args=parser.parse_args()
    verify_private_values()
    include=['README.md','.env.example','.gitignore','dev.sh','test.sh',
             'shared','scripts','data/suite','collect_oceanengine.cjs','build_pure_text_kb.cjs',
             'harness-server/.gitignore','harness-server/package.json','harness-server/package-lock.json','harness-server/tsconfig.json',
             'harness-server/src','harness-server/test','rag-service/tests','rag-service/requirements.txt',
             'web-ui/package.json','web-ui/package-lock.json','web-ui/tsconfig.json','web-ui/vite.config.ts',
             'web-ui/index.html','web-ui/public','web-ui/src','web-ui/tests','eval/tests','eval/README.md',
             'eval/reference-results.json','eval/frozen/冻结评分器.zip']
    include += [p.relative_to(ROOT) for name in ('rag-service','eval') for p in (ROOT/name).glob('*.py')]
    for name in args.report_dir:
        if Path(name).name!=name: raise ValueError('需要评测目录名')
        directory=ROOT/'eval/reports'/name
        if not (directory/'results.json').exists() and not (directory/'comparison.json').exists():
            raise ValueError(f'评测尚未完成 {name}')
        include.append(directory.relative_to(ROOT))
    paths=set()
    for name in include:
        item=ROOT/name
        if item.is_dir(): paths.update(item.rglob('*'))
        elif item.is_file(): paths.add(item)
    ignore={'__pycache__','.pytest_cache','node_modules','storage','.DS_Store'}
    output=args.output.resolve()
    output.parent.mkdir(parents=True,exist_ok=True)
    with ZipFile(output,'w',compression=ZIP_DEFLATED,compresslevel=6) as archive:
        for path in sorted(paths):
            relative=path.relative_to(ROOT)
            if path.is_file() and not path.is_symlink() and not ignore.intersection(relative.parts) and '.env' not in relative.parts and output!=path:
                archive.write(path,relative.as_posix())
    with ZipFile(output) as archive:
        assert archive.testzip() is None
        assert '.env' not in archive.namelist() and 'dev.sh' in archive.namelist()
        private = [v.encode() for k,v in settings().items()
                   if k in {'DEEPSEEK_API_KEY','DASHSCOPE_API_KEY','EVAL_JUDGE_API_KEY','RAG_INTERNAL_TOKEN'}
                   and len(v)>12]
        for name in archive.namelist():
            content = archive.read(name)
            if any(key in content for key in private):
                raise SystemExit(f'归档凭证检查失败，文件 {name}')
        print(f'{len(archive.namelist())} files, {output.stat().st_size:,} bytes')

if __name__=='__main__':
    main()
