#!/usr/bin/env python3
"""封装同一提交的 Windows 安装包与便携包、Mac 本机试用包。"""
import argparse
import hashlib
import json
import os
import plistlib
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
APP = REPO / 'apps/desktop'
RUNTIME = APP / 'node_modules/electron'
CHECK = Path(__file__).with_name('check.cjs').resolve()
GIB = 2**30


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def output(*args):
    return subprocess.check_output(args, cwd=REPO, text=True).strip()


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def manifest(folder):
    return {p.relative_to(folder).as_posix(): digest(p)
            for p in sorted(folder.rglob('*')) if p.is_file()}


def guard(commit, root):
    require(output('git', 'rev-parse', 'HEAD') == commit, '打包过程中提交已变更。')
    require(not output('git', 'status', '--porcelain', '--untracked-files=normal'), '需要干净的 Git 工作树。')
    require(shutil.disk_usage(root).free > 40 * GIB, '发行盘可用空间须超过 40 GiB。')
    require(shutil.disk_usage(REPO).free > 30 * GIB, '工作盘可用空间须超过 30 GiB。')


def check_windows(folder, setup, portable, nsis, seven, run):
    with (folder / 'DeckStage.exe').open('rb') as stream:
        stream.seek(60)
        stream.seek(struct.unpack('<I', stream.read(4))[0])
        require(stream.read(6) == b'PE\0\0d\x86', 'Windows 主程序并非 x64。')
    expected = manifest(folder)
    required = {'DeckStage.exe', 'ffmpeg.dll', 'resources/app.asar', 'resources/worker/import-worker.cjs'}
    require(len(expected) > 50 and required <= expected.keys(), 'Windows 运行时不完整。')
    # electron-builder 先写 ZIP，随后给安装器单独加入官方辅助程序。
    helper = 'resources/elevate.exe'
    require(expected.get(helper) == digest(nsis / 'elevate.exe'), 'NSIS 辅助程序与源文件不符。')
    with zipfile.ZipFile(portable) as package:
        names = [i.filename for i in package.infolist() if not i.is_dir()]
        require(set(names) == expected.keys() - {helper}, '便携包与安装器清单不一致。')
        require(len(names) == len({n.casefold() for n in names}), '便携包有同名冲突。')
        for name in names:
            with package.open(name) as stream:
                require(hashlib.file_digest(stream, 'sha256').hexdigest() == expected[name], f'便携包内容不符 {name}')
    # 依据 7z 流头截取安装器载荷，解码时检查 CRC，再核对全部文件。
    data = setup.read_bytes()
    start = data.find(b"7z\xbc\xaf\x27\x1c")
    require(start > 0, '安装器缺少 7z 流。')
    end = start + 32 + sum(struct.unpack_from('<QQ', data, start + 12))
    require(start < end <= len(data), '安装器载荷长度不符。')
    archive = folder.parent / 'payload.7z'
    archive.write_bytes(data[start:end])
    del data
    unpacked = folder.parent / 'payload'
    run('安装器回读', [seven, 'x', '-y', '-o' + str(unpacked), archive])
    require(manifest(unpacked) == expected, '安装器内容与 Windows 构建目录不一致。')
    return {'安装器': expected, '便携包': {name: expected[name] for name in names}}


def package(args):
    cache, root, evidence = [p.expanduser().resolve() for p in (args.cache, args.output, args.evidence)]
    for dest, protected in [(root, REPO), (root, cache), (evidence, REPO), (evidence, cache), (root, evidence), (cache, REPO)]:
        require(not dest.is_relative_to(protected) and not protected.is_relative_to(dest),
                '发行目录、证据目录、仓库和缓存须各自独立。')
    require(root.is_dir() and evidence.is_dir(), '请先创建独立的发行与证据目录。')
    sha = output('git', 'rev-parse', 'HEAD')
    short = output('git', 'rev-parse', '--short', 'HEAD')
    require(args.commit in (sha, short), '所选提交不是工作树当前提交。')
    guard(sha, root)
    for tool in ['node', 'codesign', 'lipo']:
        require(shutil.which(tool), f'缺少 {tool}')
    seven = output('node', CHECK, '--tools')
    ver = json.loads((APP / 'package.json').read_text())['version']
    electron = json.loads((RUNTIME / 'package.json').read_text())['version']
    win = f'electron-v{electron}-win32-x64.zip'
    checksums = json.loads((RUNTIME / 'checksums.json').read_text())
    require(digest(cache / 'electron' / win) == checksums[win], 'Windows Electron 缓存摘要错误。')
    require((RUNTIME / 'dist/version').read_text().strip() == electron, 'Mac 与 Windows 运行时版本不一致。')
    nsis = cache / 'electron-builder/nsis/nsis-3.0.4.1'
    assets = nsis.with_name('nsis-resources-3.4.1')
    require(os.access(nsis / 'mac/makensis', os.X_OK) and (nsis / 'elevate.exe').is_file()
            and (assets / 'plugins').is_dir(), '缺少完整的 NSIS 及资源缓存。')
    dest = root / f'DeckStage-{ver}-{short}'
    require(not os.path.lexists(dest), '发行目录已存在，请保留旧包。')
    print(f'工具与缓存核对通过，提交 {short}，DeckStage {ver}，Electron {electron}。')
    if args.check_tools:
        return
    dist = APP / 'dist'
    require(not dist.is_symlink() and not any(p.is_symlink() for p in dist.rglob('*')), '构建目录不得引用外部文件。')
    require(digest(APP / 'brand/after-pack.cjs') == digest(dist / 'brand/after-pack.cjs'), '构建中的资源工具已过期。')
    stamp = f'v{ver} · {short} · '.encode()
    require(any(stamp in p.read_bytes() for p in (dist / 'renderer/assets').glob('*.js')), '请先构建当前提交。')
    inputs = manifest(dist)
    require({'main/index.cjs', 'main/import-worker.cjs', 'preload/index.cjs', 'web/player-bundle.js',
             'renderer/index.html', 'brand/deckstage.ico', 'brand/deckstage.png'} <= inputs.keys(), '构建目录不完整。')
    if args.check:
        print('构建输入核对通过，未执行打包。')
        return
    os.umask(0o077)
    logdir = Path(tempfile.mkdtemp(prefix=short + '-', dir=evidence))
    print('证据目录', logdir)
    with tempfile.TemporaryDirectory(dir=root, prefix='stage-') as tmp:
        work = Path(tmp)
        stage, local, tools = work / 'input', work / 'runtime', work / 'tools'
        stage.mkdir()
        local.mkdir()
        (tools / 'nsis').mkdir(parents=True)
        (local / win).symlink_to(cache / 'electron' / win)
        for src in [nsis, assets]:
            (tools / 'nsis' / src.name).symlink_to(src)
        for name in ['package.json', 'electron-builder.yml']:
            shutil.copyfile(APP / name, stage / name)
        shutil.copytree(dist, stage / 'dist')
        require(manifest(stage / 'dist') == inputs, '复制时构建输入发生变化。')
        # 限定进程环境，避免继承发布凭据、代理、签名证书或全局工具覆盖项。
        env = {key: os.environ[key] for key in ['PATH', 'HOME', 'LANG', 'USER', 'LC_ALL'] if key in os.environ}
        env.update(TMPDIR=tmp, TMP=tmp, TEMP=tmp, CI='1', npm_config_offline='true', COREPACK_ENABLE_NETWORK='0',
                   CSC_IDENTITY_AUTO_DISCOVERY='false', ELECTRON_BUILDER_CACHE=str(tools), ELECTRON_CACHE=str(local),
                   ELECTRON_BUILDER_NSIS_DIR=str(nsis), ELECTRON_BUILDER_COMPRESSION_LEVEL='5',
                   NODE_PATH=str(APP / 'node_modules'), HTTP_PROXY='http://127.0.0.1:1',
                   HTTPS_PROXY='http://127.0.0.1:1', NO_PROXY='127.0.0.1,localhost')

        def run(title, command):
            log = logdir / (title + '.log')
            print(title, flush=True)
            with log.open('x') as stream:
                child = subprocess.Popen(command, cwd=stage, env=env, start_new_session=True,
                                         stdout=stream, stderr=subprocess.STDOUT)
                try:
                    status = child.wait(timeout=1200)
                except BaseException:
                    # 超时或中断时只停止自己的工具组，等待子进程退出再清理临时目录。
                    if child.poll() is None:
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait()
                    raise
            require(status == 0, f'{title}失败，请核对 {log}')

        def build(platform, targets, runtime):
            run(platform, ['node', APP / 'node_modules/electron-builder/cli.js', '--projectDir', stage,
                           *targets, '--config', 'electron-builder.yml', '--publish', 'never',
                           '--config.directories.output=' + str(work / platform),
                           '--config.electronDist=' + str(runtime), '--config.electronVersion=' + electron,
                           '--config.npmRebuild=false'])

        build('windows', ['--win', 'nsis', 'zip', '--x64'], local)
        build('mac', ['--mac', 'dir', '--arm64'], (RUNTIME / 'dist').resolve())
        mac, = (work / 'mac').glob('*/DeckStage.app')
        run('本机签名', ['codesign', '--force', '--deep', '--sign', '-', '--timestamp=none', mac])
        run('签名核对', ['codesign', '--verify', '--deep', '--strict', '--verbose=2', mac])
        require(output('lipo', '-archs', mac / 'Contents/MacOS/DeckStage') == 'arm64', 'Mac 架构不一致。')
        info = plistlib.loads((mac / 'Contents/Info.plist').read_bytes())
        require(info['CFBundleShortVersionString'] == ver and info['CFBundleIdentifier'] == 'com.deckstage.studio',
                'Mac 包标识或版本不符。')
        require((mac / 'Contents/Resources' / info['CFBundleIconFile']).is_file(), '缺少 Mac 图标。')
        windows = work / 'windows'
        setup = windows / f'DeckStage-{ver}-win-x64-Setup.exe'
        portable = windows / f'DeckStage-{ver}-win.zip'
        loose = windows / 'win-unpacked'
        report = check_windows(loose, setup, portable, nsis, seven, run)
        run('封包核对', ['node', CHECK, stage, loose, mac])
        release = work / 'out'
        release.mkdir()
        for item in [setup, portable, mac]:
            item.rename(release / item.name)
        sums = manifest(release)
        report.update(commit=sha, version=ver, Electron=electron, Mac=info['CFBundleIdentifier'])
        report['发行文件'] = sums
        (logdir / '实物清单.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
        (release / 'SHA256SUMS').write_text(''.join(f'{sums[item.name]}  {item.name}\n' for item in [setup, portable]))
        guard(sha, root)
        require(manifest(dist) == inputs and not os.path.lexists(dest), '构建已变化或已有同版输出。')
        release.rename(dest)
        print('发行目录', dest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('commit', help='当前完整提交或 git rev-parse --short HEAD 输出')
    for flag, name in [('cache', '只读二进制缓存根'), ('output', '发行目录'), ('evidence', '证据目录')]:
        parser.add_argument('--' + flag, required=True, type=Path, help=name)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check-tools', action='store_true', help='仅核对提交、环境、工具及缓存')
    mode.add_argument('--check', action='store_true', help='同时核对 dist，不生成发行包')
    signal.signal(signal.SIGTERM, lambda sig, _: sys.exit(128 + sig))
    try:
        package(parser.parse_args())
    except (OSError, subprocess.SubprocessError) as exc:
        sys.exit(f'发行未完成，{exc}')
