"""D05 实例专项。使用全新资料目录和同一份隔离构建，不在原件上运行。"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def require(value, message):
    if not value:
        raise ValueError(message)


def digest(file):
    with file.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def save(path, record):
    with path.open('x') as out:
        json.dump(record, out, ensure_ascii=False, indent=2)


def inspect(dist, legacy):
    paths = [legacy/'project.deckstage', legacy/'sound.pptx', legacy/'voice.mp4']
    for directory in [dist, HERE, ROOT/'scripts/fidelity', ROOT/'scripts/p0', ROOT/'scripts/source-update']:
        paths.extend(sorted(p for p in directory.rglob('*') if p.is_file()))
    return {str(p): digest(p) for p in paths}


def run(args):
    os.umask(0o077)
    dist, legacy, output = (p.resolve(strict=True) for p in [args.dist, args.legacy, args.out])
    require(all(p.is_dir() and not p.is_relative_to(ROOT) for p in (dist, legacy, output)), '只允许仓外隔离目录')
    require(not output.is_relative_to(dist) and not output.is_relative_to(legacy), '构建与旧对照只读')
    require(all(shutil.which(tool) for tool in ('ffmpeg', 'node', 'python3')), '缺本地执行程序')
    require((dist/'main/index.cjs').is_file() and (dist/'main/import-worker.cjs').is_file(), '隔离构建不完整')
    before = inspect(dist, legacy)
    shell = ROOT/'scripts/fidelity/hidden.cjs'
    require(not any(x.isspace() for x in str(shell)), '隐藏外壳路径不能有空白符')
    base = Path(tempfile.mkdtemp(prefix='instances-', dir=output))
    print('证据目录', base, flush=True)
    save(base/'inputs.json', dict(files=before, head=subprocess.check_output(
        ['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()))
    results = {}
    env = {k: v for k, v in os.environ.items() if not k.startswith('DS_') and
           k not in ('NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL')}
    env.update({k:v for k,v in os.environ.items() if k.startswith('DS_STORAGE_')})
    env.update(NODE_OPTIONS='--require='+str(shell), DS_VERIFY_DIST=str(dist), DS_LEGACY_DIR=str(legacy))

    def execute(name, script):
        folder = base/name
        folder.mkdir()
        local = dict(env, DS_VERIFY_DIR=str(folder), TMPDIR=str(folder))
        policy = ['--require-group-stop'] if script == 'legacy' and args.require_group_stop else []
        with (folder/'run.tap').open('xb') as log:
            code = subprocess.run(['node', str(HERE/(script+'.mjs')), *policy], cwd=ROOT, env=local,
                                  stdout=log, stderr=subprocess.STDOUT).returncode
        (folder/'run.exit').write_text(str(code)+'\n')
        print(name, code, flush=True)
        results[name] = code
        require(code == 0, name+' 采集或断言失败')
        events = [json.loads(line) for line in (folder/'run.tap').read_text().splitlines()]
        require(not any(e['event'] == '界面异常' for e in events), '界面异常')
        starts = [e for e in events if e['event'] == '隔离启动']
        ends = [e for e in events if e['event'] == '进程退出']
        expected = {'capture': 16, 'editing': 5, 'legacy': 4, 'identity': 0}[script]
        require(len(starts) == len(ends) == expected, '进程覆盖不完整')
        for a, b in zip(starts, ends):
            require(a['entry'] == before[str(dist/'main/index.cjs')] and a['pid'] == b['pid'] and
                    b['code'] == 0 and not b['signal'], '构建或进程退出不符')
            case = Path(a['real']).parent
            require(case.is_relative_to(folder), '隔离目录越界')
            rows = [json.loads(r) for r in (case/f"windows-{a['pid']}.jsonl").read_text().splitlines()]
            created = [r['id'] for r in rows if r['event'] == 'creating']
            require(created and all(sorted(r['id'] for r in rows if r['event'] == kind) == sorted(created)
                                    for kind in ['create', 'loaded', 'closed']), '窗口缺证')
            require(all(r['event'] == 'closed' or (not r['visible'] and not r['focused'] and r['muted'])
                        for r in rows), '窗口隔离异常')
        return folder

    try:
        execute('identity', 'identity')
        execute('legacy', 'legacy')
        reference = None
        for n in [1, 2, 3]:
            name = f'meter-{n}'
            folder = execute(name, 'capture')
            with (folder/'report.json').open('xb') as out:
                code = subprocess.run([sys.executable, '-I', '-B', str(HERE/'check.py'), str(folder)], cwd=ROOT,
                                      stdout=out).returncode
            record = json.loads((folder/'report.json').read_bytes())
            results[name+'-check'] = code
            print(name, '实际声轨', record.get('status'), record.get('flags'), record.get('preTriggerGaps'), flush=True)
            require(code == 0 and record['status'] == 'pass' and len(record['rows']) == 30 and
                    len(record['controls']) == 11 and not record['preTriggerGaps'], name+' 不通过或时钟缺测')
            if reference is None:
                reference = record['reference']
            require(record['reference'] == reference, '独立直显对照跨轮变化')
            raw, = folder.glob('ds-p0-*/voice.mp4')
            require(digest(raw) == before[str(legacy/'voice.mp4')], '与修前原声载体不一致')
        edit = execute('editing', 'editing')
        with (edit/'layers.log').open('xb') as log:
            results['layers'] = subprocess.run([sys.executable, '-I', '-B', str(HERE/'layers.py'),
                str(edit), str(base/'meter-1')], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT).returncode
        require(results['layers'] == 0, '多处独立输出不符')
        require(inspect(dist, legacy) == before, '旧对照、构建或脚本发生变化')
    except (OSError, ValueError, TypeError, KeyError) as e:
        save(base/'result.json', dict(status='blocked', results=results, error=str(e)))
        raise
    save(base/'result.json', dict(status='pass', results=results))


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--require-group-stop', action='store_true', help='按会场定稿要求拒播后整组保护，缺省仍核旧版独立播放')
    for name in ('out', 'dist', 'legacy'):
        cli.add_argument('--'+name, type=Path, required=True)
    args = cli.parse_args()
    if sys.platform=='darwin':
        sys.path.insert(0,str(ROOT/'scripts/fidelity'))
        from clone import guard_output
        guard_output(args.out)
    run(args)
