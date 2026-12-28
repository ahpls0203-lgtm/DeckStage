"""D08 隐窗采集。复用现有 Electron 隔离入口，每次写入新的目录，同一次采集共用无损位图池。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SCRIPTS = ROOT / 'scripts'
OLD_MAIN = 'f8512d8b00a6d6a73527715cbd2a86783bebb6a6dadbf07ef263e8733ec0b8da'
OLD_RENDERER = 'c47579ff207601ad5c21ee1b587bf1b91e3bf88c5f358cd4e84b217ee3711ea7'
IMAGE = 'bb6dac4035287a0d624505319a3ec5b2e35e5352aee12bbab025f13df0b3913f'
SOURCE = '96995a4d35ddc0fc719e8e19b71458542e2561735b32b724dac1834d040a3cd6'
MANIFEST = 'f033c278deb5f590819b2b2399570fe04c92ebedbbc097caf5f1a821d18e4a90'


def require(value, message):
    if not value:
        raise ValueError(message)


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def dist_files(dist):
    return {str(p.relative_to(dist)): digest(p) for p in sorted(dist.rglob('*')) if p.is_file()}


def invoke_checker(target):
    """前置检查和最终校验共用同一解释器与隔离参数。仅接受退出码和状态相符的非空 JSON。"""
    preflight = target == '--preflight'
    statuses = {0: 'ready'} if preflight else {0: 'pass', 1: 'blocked', 2: 'invalid'}
    statuses[3] = 'tool_error'
    try:
        result = subprocess.run([sys.executable, '-I', '-B', str(HERE / 'check.py'), str(target)],
                                cwd=ROOT, capture_output=True)
        if result.stderr:
            sys.stderr.buffer.write(result.stderr)
        report = json.loads(result.stdout)
        require(isinstance(report, dict) and result.returncode in statuses and
                report.get('status') == statuses[result.returncode], '校验器退出码与报告不符')
        if preflight and result.returncode == 0:
            require(report.get('interpreter') == sys.executable and report.get('pillow'), '校验器环境不符')
        if not preflight and result.returncode in (0, 1):
            require(report.get('records') == digest(Path(target) / 'records.json') and
                    report.get('checker') == digest(HERE / 'check.py'), '检查结果与原证或校验器版本不符')
            require(report.get('controls') and report.get('counts') and report.get('comparisons') and
                    isinstance(report.get('flags'), dict) and bool(report['flags']) == bool(result.returncode),
                    '缺少门禁结果或最终判定矛盾')
        return result.returncode, report
    except (OSError, ValueError) as error:
        return 3, dict(status='tool_error', error=f'{type(error).__name__}: {error}')


def inspect(args):
    manifest = args.fixture / 'publish/show/manifest.json'
    require(digest(manifest) == MANIFEST, '需要封存六页稿的离线清单')
    model = json.loads(manifest.read_text())
    source, = model['sources'].values()
    pptx = args.fixture / 'publish' / source['originalPath']
    image = args.fixture / 'source/source.png'
    require(digest(pptx) == SOURCE and digest(image) == IMAGE, '原稿或图片变化')
    with ZipFile(pptx) as archive:
        require(archive.read('ppt/media/image3.png') == image.read_bytes(), '独立参照与源图字节不符')
    old = dist_files(args.old)
    current = dist_files(args.current)
    require(old['main/index.cjs'] == OLD_MAIN and OLD_RENDERER in old.values(), '旧版载荷不符')
    require('main/index.cjs' in current and (args.current / 'renderer/index.html').is_file(), '缺少当前构建')
    # 原门禁及其依赖只读。为同一构建的重复取证保留首次和末次文件校验。
    scripts = [HERE / name for name in ('capture.mjs', 'reference.mjs', 'run.py', 'check.py')]
    for folder in ('fidelity', 'p0'):
        scripts.extend(p for p in (SCRIPTS / folder).iterdir() if p.is_file())
    return dict(old=old, current=current, source=SOURCE, image=IMAGE, manifest=MANIFEST,
                scripts={str(p.relative_to(ROOT)): digest(p) for p in sorted(scripts)})


def collect(args):
    os.umask(0o077)
    for name in ('current', 'old', 'fixture', 'out'):
        folder = getattr(args, name).resolve(strict=True)
        require(folder.is_dir() and not folder.is_relative_to(ROOT), '只允许使用仓外隔离目录')
        setattr(args, name, folder)
    for p in (args.current, args.old, args.fixture):
        require(not args.out.is_relative_to(p), '原证和构建目录只读')
    before = inspect(args)
    out = Path(tempfile.mkdtemp(prefix='resize-', dir=args.out))
    print('取证目录', out, flush=True)
    (out / 'bitmap').mkdir()
    with (out / 'inputs.json').open('x') as f:
        json.dump(dict(files=before, paths=vars(args), head=subprocess.check_output(
            ['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()), f, default=str, ensure_ascii=False)
    groups = [(v, a, b) for a, b in [(1920, 2560), (2560, 1920), (2560, 2240)] for v in ('current', 'old')]
    for version, width, other in [*groups, ('reference', 0, 0)]:
        independent = version == 'reference'
        label = version if independent else f'{version}-{width}-{other}'
        folder = out / label
        folder.mkdir()
        env = dict(os.environ)
        for key in list(env):
            if key.startswith('DS_') or key in ('NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL'):
                del env[key]
        env.update({k:v for k,v in os.environ.items() if k.startswith('DS_STORAGE_')})
        env.update(DS_VERIFY_DIR=str(folder), DS_RESIZE_FIXTURE=str(args.fixture), TMPDIR=str(folder),
                   DS_VERIFY_DIST=str(args.old if version == 'old' else args.current),
                   NODE_OPTIONS='--require=' + str(SCRIPTS / 'fidelity/hidden.cjs'))
        if width == 1920:
            env['DS_CAPTURE_GRID'] = '1920x1080'
        command = ['reference.mjs'] if independent else ['capture.mjs', version, str(width), str(other)]
        with (folder / 'run.tap').open('xb') as log:
            code = subprocess.run(['node', str(HERE / command[0]), *command[1:]], env=env, cwd=ROOT,
                                  stdout=log, stderr=subprocess.STDOUT).returncode
        (folder / 'run.exit').write_text(str(code) + '\n')
        print(label, code, flush=True)
        require(code == 0, f'采集不完整，保留在 {folder}')
    require(inspect(args) == before, '采集期间脚本、构建或原件变化')
    # 不对测试配置和临时缓存做清单。原帧另按实际 BGRA 校验，原始元数据只写一次。
    names = ['inputs.json', '*/run.tap', '*/run.exit', '*/*/*/timing.json', '*/*/*/windows-*.jsonl']
    with (out / 'records.json').open('x') as f:
        json.dump({str(p.relative_to(out)): digest(p) for name in names for p in sorted(out.glob(name))}, f)
    return out


def main(arguments):
    code, ready = invoke_checker('--preflight')
    print(json.dumps(ready, ensure_ascii=False), flush=True)
    if code:
        return code
    try:
        output = collect(arguments)
    except (KeyError, ValueError, FileNotFoundError) as error:
        print(json.dumps(dict(status='invalid', error=f'{type(error).__name__}: {error}'), ensure_ascii=False))
        return 2
    except (OSError, subprocess.SubprocessError) as error:
        print(json.dumps(dict(status='tool_error', error=f'{type(error).__name__}: {error}'), ensure_ascii=False))
        return 3
    code, report = invoke_checker(output)
    with (output / 'report.json').open('x') as stream:
        json.dump(report, stream, ensure_ascii=False, separators=(',', ':'))
        stream.write('\n')
    print('检查结果', output / 'report.json', report['status'], code)
    return code


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    for option in ('current', 'old', 'fixture', 'out'):
        cli.add_argument('--' + option, type=Path, required=True)
    args = cli.parse_args()
    if sys.platform=='darwin':
        sys.path.insert(0,str(ROOT/'scripts/fidelity'))
        from clone import guard_output
        guard_output(args.out)
    sys.exit(main(args))
