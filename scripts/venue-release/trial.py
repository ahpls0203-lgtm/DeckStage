#!/usr/bin/env python3
"""为 Windows 便携包加入已核准的会场试映样张，静态回读后另存。"""
import argparse
import hashlib
import json
import os
import re
import shutil
import signal
import stat
import sys
import tempfile
import zipfile
from pathlib import Path

RUNTIME = set("""DeckStage.exe LICENSE.electron.txt LICENSES.chromium.html
chrome_100_percent.pak chrome_200_percent.pak d3dcompiler_47.dll ffmpeg.dll icudtl.dat
libEGL.dll libGLESv2.dll resources.pak resources/app.asar resources/worker/import-worker.cjs
snapshot_blob.bin v8_context_snapshot.bin vk_swiftshader.dll vk_swiftshader_icd.json vulkan-1.dll""".split())

GUIDE = """DeckStage 会场试映 ｜ Windows 11 x64 ｜ 纯合成样张

请先将整个 ZIP 解压到一个新文件夹。双屏请在 Windows 中选“扩展”，再双击 DeckStage.exe。
程序会读取同级 show 文件夹。请保留所有文件，无需安装，也无需另行导入 PPTX。
本试用包未签名。如系统拦截，请联系提供方核验。

试映
用 PageDown 翻到第 15 页“返场就座”，再翻到第 16 页“入场指引”。
观察视频秒数并听每秒的轻音。点击“查看入场指引”，左下先出现“门厅签到”，约两秒后右下出现“会场入座”。
按 F 定格并静音。按 B 黑屏，再按 B 撤黑，此时应仍然定格。按 F 继续。

双屏操作窗
可在“空间总览”直接跳到第 15 页。第 16 页也可点操作窗的“入场指引”打开双窗。
双窗出现后，在“空间总览”点“临时查看”，再选第 6 页“分组研讨”。此时大屏应仍显示第 16 页。
点“送到大屏”，再用 PageDown 翻至第 7、8 页。点“返回原现场”，核对第 16 页双窗和声画位置。

退出时在操作窗点“结束放映”，单屏按 Ctrl+Shift+Q，然后确认结束。Esc 只收起当前一层。
""".replace('\n', '\r\n').encode('utf-8-sig')


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def digest(stream):
    return hashlib.file_digest(stream, 'sha256').hexdigest()


def samples(show):
    approval = Path(__file__).with_name('试用说明.md').read_text(encoding='utf-8')
    records = re.findall(r'^([a-f0-9]{64})  (show/.+)$', approval, re.M)
    expected = {name: sha for sha, name in records}
    source = 'show/sources/会场试映.pptx'
    require(len(records) == 2 and expected.keys() == {'show/manifest.json', source}, '合成样张核准清单不完整。')
    paths = list(show.rglob('*'))
    require(not show.is_symlink() and all(not p.is_symlink() for p in paths)
            and {'show/' + p.relative_to(show).as_posix() for p in paths} == expected.keys() | {'show/sources'},
            '样张目录缺件、夹带其他内容或含软链接。')
    data = {}
    for name, sha in expected.items():
        path = show / name.removeprefix('show/')
        require(path.is_file(), '样张必须为普通文件。')
        data[name] = path.read_bytes()
        require(hashlib.sha256(data[name]).hexdigest() == sha, f'样张与核准版本不符 {name}')
    binding = json.loads(data['show/manifest.json'])['sources']['meeting']
    require(binding['originalPath'] == source and binding['packageHash'] == expected[source]
            and binding['fileSize'] == len(data[source]), '样张与内含 PPTX 绑定错误。')
    return data


def inventory(path, extras):
    files = {}
    seen = set()
    with zipfile.ZipFile(path) as archive:
        for item in archive.infolist():
            name = item.filename
            key = name.rstrip('/').casefold()
            require(key not in seen and item.orig_filename == name and not stat.S_ISLNK(item.external_attr >> 16),
                    f'无效或重复的 ZIP 路径 {name}')
            seen.add(key)
            if item.is_dir():
                require(name in {'locales/', 'resources/', 'resources/worker/'}, f'出现额外目录 {name}')
                continue
            require(name in extras or name in RUNTIME or re.fullmatch(r'locales/[a-zA-Z0-9-]+\.pak', name),
                    f'出现额外文件 {name}')
            with archive.open(item) as stream:
                files[name] = digest(stream)
    require(len(files) > 50 and RUNTIME <= files.keys(), 'Windows 便携包不完整。')
    return files


def build(portable, show, output):
    require(re.fullmatch(r'DeckStage-[a-zA-Z0-9.-]+-win\.zip', portable.name), '请使用原名的 Windows 便携包。')
    root = output.resolve()
    for protected in (Path(__file__).resolve().parents[2], portable.resolve().parent, show.resolve()):
        require(not root.is_relative_to(protected), '输出目录须独立于仓库及输入。')
    sums = portable.with_name('SHA256SUMS').read_text(encoding='utf-8').splitlines()
    extra = samples(show)
    extra['先读我.txt'] = GUIDE
    root.mkdir(parents=True, exist_ok=True)
    target = root / (portable.stem + '-trial.zip')
    report = target.with_suffix('.json')
    require(not os.path.lexists(target) and not os.path.lexists(report), '已有同名产物，请换一个输出目录。')
    with tempfile.TemporaryDirectory(dir=root) as work:
        staged = Path(work) / target.name
        shutil.copyfile(portable, staged)
        with staged.open('rb') as stream:
            original = digest(stream)
        require(f'{original}  {portable.name}' in sums, '便携包与发行摘要不符。')
        files = inventory(staged, {})
        count = len(files)
        # 原有成员不重压。新增项固定时间与顺序，避免引入本机路径和运行时间。
        with zipfile.ZipFile(staged, 'a') as archive:
            for name, data in sorted(extra.items()):
                archive.writestr(zipfile.ZipInfo(name), data, compress_type=zipfile.ZIP_DEFLATED)
                files[name] = hashlib.sha256(data).hexdigest()
        require(inventory(staged, extra) == files, '回读清单、数量或文件内容与输入不一致。')
        with staged.open('rb') as stream:
            result = digest(stream)
        proof = Path(work) / report.name
        proof.write_text(json.dumps({'便携包': portable.name, '原包SHA256': original, '原文件数': count,
                                     '试用包': target.name, '试用包SHA256': result, '试用文件数': len(files),
                                     '逐项SHA256': files}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        # 同卷硬链接保证发布时也拒绝覆盖。若 ZIP 未能发布，撤回本次清单。
        os.link(proof, report)
        try:
            os.link(staged, target)
        except BaseException:
            report.unlink()
            raise
        print(f'静态回读通过，原有 {count} 个文件，试用包 {len(files)} 个文件。{target.name}  {result}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--portable', type=Path, required=True, help='已核验的便携 ZIP，同级保留 SHA256SUMS')
    parser.add_argument('--show', type=Path, required=True, help='核准的合成样张 show 目录')
    parser.add_argument('--output', type=Path, required=True, help='独立的试用输出目录')
    signal.signal(signal.SIGTERM, lambda sig, _: sys.exit(128 + sig))
    try:
        build(**vars(parser.parse_args()))
    except (OSError, zipfile.BadZipFile) as exc:
        sys.exit(f'试用包生成失败，{exc}')
