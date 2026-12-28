"""同版隔离实测。逐入口冷开，不混用不同版本或覆盖原证。"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
sys.path.insert(0,str(HERE))
from check import COMMON,EXTRA
from proof import require,load

def digest(file):
    with file.open('rb')as f:
        return hashlib.file_digest(f,'sha256').hexdigest()

def save(file,info):
    with file.open('x')as f:
        json.dump(info,f,ensure_ascii=False,indent=2)

def snapshot(src,dist):
    files=[]
    for path in (dist,HERE,ROOT/'scripts/fidelity',ROOT/'scripts/p0',ROOT/'scripts/media-instances',
                 ROOT/'scripts/source-update',ROOT/'scripts/e2e',src/'packages/ui/src',src/'apps/desktop/src'):
        files.extend(sorted(f for f in path.rglob('*')if f.is_file()))
    return {str(f):digest(f)for f in files}

def run(src,out):
    dist=src/'apps/desktop/dist'
    require(src.is_dir() and out.is_dir() and not src.is_relative_to(ROOT) and not out.is_relative_to(ROOT)
            and not out.is_relative_to(src),'必须使用仓外独立构建和全新取证目录')
    require(all(shutil.which(tool)for tool in ['node','ffmpeg','ffprobe','python3']),'本地工具不完整')
    require((dist/'main/index.cjs').is_file() and (dist/'main/import-worker.cjs').is_file(),'构建件不完整')
    for name in ['packages/ui/src','scripts/media-playback','scripts/media-instances','scripts/fidelity','scripts/p0']:
        for f in (ROOT/name).rglob('*'):
            if f.is_file():
                require(digest(f)==digest(src/f.relative_to(ROOT)),'源码不一致 '+str(f))
    before=snapshot(src,dist)
    base=Path(tempfile.mkdtemp(prefix='playback-',dir=out))
    print('取证目录',base,flush=True)
    save(base/'sources.json',before)
    env={k:v for k,v in os.environ.items()if not k.startswith(('DS_','ELECTRON_','VITE_','NODE_OPTIONS'))}
    env.update({k:v for k,v in os.environ.items() if k.startswith('DS_STORAGE_')})
    env.update(DS_VERIFY_DIST=str(dist),DS_VERIFY_SOURCE=str(src),DS_CAPTURE_GRID='1920x1080',
               NODE_OPTIONS='--require='+str(ROOT/'scripts/fidelity/hidden.cjs'),COREPACK_ENABLE_NETWORK='0')
    records={}
    for lane in ['clock','preview','show','offline']:
        folder=base/lane
        folder.mkdir()
        env.update(DS_VERIFY_DIR=str(folder),TMPDIR=str(folder))
        modes=COMMON+(EXTRA if lane=='show'else[])
        command=[HERE/'clock.mjs'] if lane=='clock'else[HERE/'capture.mjs',lane,','.join(['cal',*modes])]
        with (folder/'run.tap').open('x')as f:
            status=subprocess.run(['node',*command],cwd=ROOT,env=env,stdout=f,stderr=subprocess.STDOUT).returncode
        record=records[lane]={'capture':status}
        save(folder/'run.exit',status)
        runs=list(folder.glob('ds-p0-*'))
        if len(runs)!=1:
            record['missing']='缺唯一采集目录'
            continue
        command=[HERE/'clock.py',runs[0]] if lane=='clock'else[HERE/'check.py',runs[0],lane,'all']
        with (folder/'report.json').open('x')as f,(folder/'check.log').open('x')as log:
            result=subprocess.run([sys.executable,'-I','-B',*command],cwd=ROOT,stdout=f,stderr=log).returncode
        save(folder/'check.exit',result)
        record['check']=result
        if lane!='clock'and (folder/'report.json').stat().st_size:
            r=load(folder/'report.json')
            record.update(expected=len(modes),actual=len(r['data'])-1,failed=r['failed'],missing=r['missing'],
                          error=r['error'],controls=len(r['controls'].get(lane,{})))
        save(folder/'summary.json',record)
        print(lane,json.dumps(record,ensure_ascii=False),flush=True)
    require(before==snapshot(src,dist),'证据源变化')
    save(base/'result.json',records)
    if any(r['capture'] or r.get('error')or r.get('check')not in (0,1,2) for r in records.values()):
        return 3
    if any(r.get('missing')or r.get('check')==2 for r in records.values()):
        return 2
    return int(any(r['check'] for r in records.values()))

if __name__=='__main__':
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('--src',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args()
    if sys.platform=='darwin':
        sys.path.insert(0,str(ROOT/'scripts/fidelity'))
        from clone import guard_output
        guard_output(args.out)
    sys.exit(run(args.src.resolve(strict=True),args.out.resolve(strict=True)))
