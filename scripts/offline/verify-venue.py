"""在 Mac 验证工作站串行执行同一提交的会场回归，使用隔离样稿、隐藏窗口和独立证据目录。"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def digest():
    h = hashlib.sha256()
    for item in sorted(p for p in dist.rglob('*') if p.is_file()):
        h.update(item.relative_to(dist).as_posix().encode() + b'\0')
        with item.open('rb') as f:
            h.update(hashlib.file_digest(f, 'sha256').digest())
    return h.hexdigest()


def clean():
    if git('rev-parse', 'HEAD') != revision or git('status', '--porcelain'):
        raise SystemExit('工作区或版本发生变化，请用同一份干净提交重测。')


def run(name, cmd, *, hidden=False, minimum=0):
    clean()
    log = out / (name + '.log')
    child = env.copy()
    if hidden:
        child['NODE_OPTIONS'] = '--require=' + str(root / 'scripts/fidelity/hidden.cjs')
    print('正在核对', name, flush=True)
    start = time.monotonic()
    with log.open('xb') as stream:
        code = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT, env=child).returncode
    text = log.read_text(errors='replace')
    passed = re.search(r'^# pass (\d+)$', text, re.M)
    count = int(passed[1]) if passed else 0
    # 正常退出但零命中、跳过、取消或少跑既有用例，都不能算通过。
    complete = not minimum or (count >= minimum and all(
        re.search(rf'^# {key} 0$', text, re.M) for key in ('fail', 'skipped', 'cancelled', 'todo')))
    stamp = digest()
    ok = code == 0 and complete and (not frozen or frozen == stamp)
    with (out / '记录.jsonl').open('a', encoding='utf-8') as report:
        print(json.dumps(dict(head=revision, name=name, command=cmd, seconds=round(time.monotonic()-start, 2),
                              dist=stamp, status=code, passed=count if passed else None, accepted=ok,
                              log=log.name), ensure_ascii=False), file=report)
    clean()
    if not ok:
        raise SystemExit(f'{name} 未通过，保留现场日志 {log}')
    print(name, '通过', flush=True)


root = Path(__file__).resolve().parents[2]
os.chdir(root)
if sys.platform != 'darwin':
    raise SystemExit('本入口使用 macOS 隐藏窗口和 APFS 隔离。Windows 设备按实机核验单验收。')
revision = git('rev-parse', 'HEAD')
clean()
env = os.environ.copy()
for key in ('DECKSTAGE_EXECUTABLE', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'VITE_DEV_SERVER_URL'):
    env.pop(key, None)
for key in ('DS_VERIFY_DIR', 'DS_VERIFY_INPUTS', 'DS_VENUE_SAMPLE'):
    folder = Path(env.get(key, '')).resolve(strict=True)
    if not folder.is_dir() or folder.is_relative_to(root):
        raise SystemExit(f'请将 {key} 指向现有的仓外目录。')
    env[key] = str(folder)
inputs, sample = Path(env['DS_VERIFY_INPUTS']), Path(env['DS_VENUE_SAMPLE'])
for file in (inputs/'six.pptx', inputs/'nineteen.pptx', sample/'manifest.json', sample/'sources/会场试映.pptx'):
    if not file.is_file() or not file.stat().st_size:
        raise SystemExit(f'缺少指定样稿 {file.name}')
out = Path(tempfile.mkdtemp(prefix='venue-', dir=env['DS_VERIFY_DIR']))
print('当前提交', revision, '证据目录', out, flush=True)
dist = root / 'apps/desktop/dist'
env.update(DS_VERIFY_SOURCE=str(root), DS_VERIFY_DIR=str(out), DS_VERIFY_DIST=str(dist),
           DS_SIX_PPTX=str(inputs/'six.pptx'), COREPACK_ENABLE_NETWORK='0', npm_config_offline='true')
frozen = None
for label, task in [('总装','build'), ('类型','typecheck'), ('单元','test'), ('契约','test:contracts')]:
    run(label, ['pnpm', task])
    if task == 'build':
        frozen = digest()
for label, suite, cases in [('预检','launch',1), ('会场','venue',4), ('控制','presenter',3),
                            ('联测','venue-sample',1),
                            ('观众舞台','venue-screen',1), ('真稿开播','open',5), ('交付','delivery',15),
                            ('介质','media-integrity',8), ('网页','web',6)]:
    launch = ['node', '--test'] if suite == 'venue-screen' else ['node']
    run(label, [*launch, f'scripts/offline/{suite}.test.mjs'], hidden=suite != 'venue-screen', minimum=cases)
run('彩排', ['node', 'tests/rehearsal.electron.mjs'])
for label, task in [('端到端','packaged-e2e'), ('合成压力','stress-baseline'), ('真实压力','real-stress')]:
    run(label, ['node', f'scripts/e2e/run-{task}.mjs'], hidden=task != 'stress-baseline')
print('会场工程回归通过。实机、持续同播和独立验收须另附证据。', flush=True)
