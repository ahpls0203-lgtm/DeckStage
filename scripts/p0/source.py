"""用标准库流式解压原件，不依赖产品的资源索引或解码逻辑。"""
from hashlib import sha256
import json
import sys
from zipfile import ZipFile
from contextlib import nullcontext
from pathlib import Path

# 专项通过同一个原流读取过程留下实际提取件，普通门禁仍只返回原清单。
material = None
if len(sys.argv) > 2:
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'fidelity'))
    from clone import live_root
    root = live_root()
    if sys.argv[2:] != ['--material'] or root.resolve(strict=True) != root or Path(sys.argv[1]).parent != root/'input':
        raise ValueError('提取入口越界')
    material = root/'input'

with ZipFile(sys.argv[1]) as archive:
    records = {}
    for entry in archive.infolist():
        if not entry.filename.startswith('ppt/media/') or entry.is_dir():
            continue
        if entry.filename in records:
            raise ValueError('压缩包中有同名媒体')
        checksum = sha256()
        name = Path(entry.filename).name
        output = material and (name == 'image3.png' or name.endswith('.mp4'))
        with archive.open(entry) as stream, ((material/name).open('xb') if output else nullcontext()) as target:
            while chunk := stream.read(1024 * 1024):
                checksum.update(chunk)
                if target:
                    target.write(chunk)
        records[entry.filename] = [entry.file_size, checksum.hexdigest()]
    print(json.dumps(records))
