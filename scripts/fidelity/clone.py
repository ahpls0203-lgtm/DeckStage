"""内置 APFS 原生隔离副本，不回退到硬链接或整件复制。"""
import ctypes as C
import fcntl
import hashlib
import json
import os
import pwd
import stat
import struct
import sys
from contextlib import contextmanager
from pathlib import Path

PROJECT = Path(pwd.getpwuid(os.getuid()).pw_dir)/'Documents/Codex/项目资料/DeckStage'
LIB = C.CDLL(None, use_errno=True)
READ = os.O_CLOEXEC | os.O_NOFOLLOW_ANY | os.O_NONBLOCK | os.O_RDONLY


def require(ok, message):
    if not ok:
        raise ValueError(message)


def measure(root):
    st = os.statvfs(root)
    return st.f_bavail * st.f_frsize


def digest(fd):
    if isinstance(fd,Path):
        with held(fd) as source:
            return digest(source)
    h, size = hashlib.sha256(), 0
    while chunk := os.pread(fd, 1 << 20, size):
        size += len(chunk)
        h.update(chunk)
    require(size == os.fstat(fd).st_size, '读取长度变化')
    return h.hexdigest()


def exact(fd, path):
    name = fcntl.fcntl(fd, fcntl.F_GETPATH, bytes(1024)).split(b'\0', 1)[0]
    s = os.fstat(fd)
    require(name == os.fsencode(path) and os.path.samestat(s, path.lstat()) and
            path.resolve(strict=True) == path, '路径重定向或文件身份已变')
    return s


def identity(s):
    return [str(v) for v in (s.st_dev, s.st_ino, s.st_mode, s.st_nlink, s.st_uid, s.st_gid,
                              s.st_size, s.st_mtime_ns, s.st_ctime_ns)]


@contextmanager
def held(p, directory=False, lock=False):
    fd = os.open(p, READ | (os.O_DIRECTORY if directory else 0) | (os.O_EXLOCK if lock else 0))
    try:
        s = exact(fd, p)
        require(stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink == 1,
                '非普通文件、硬链接或目录类型异常')
        yield fd
    finally:
        os.close(fd)


def allocation(fd):
    # APFS 独占字节、流号和引用数。缺位不按零处理。
    masks = (0x80000000, 0, 0, 0, 0x1108)
    buf = C.create_string_buffer(256)
    if LIB.fgetattrlist(fd, struct.pack('=HH5I', 5, 0, *masks), buf, len(buf), 0x20):
        raise OSError(C.get_errno(), '不能核实 APFS 分配')
    size, *actual = struct.unpack_from('=6I', buf)
    require(size >= 44 and tuple(actual) == masks, 'APFS 位图缺失')
    private, stream, refs = struct.unpack_from('=qQI', buf, 24)
    require(private >= 0 and stream and refs, 'APFS 引用不可核')
    return dict(private=private, stream=stream, refs=refs)


def inside(root, p):
    require(root.is_absolute() and p.is_relative_to(root) and p != root and '..' not in p.parts and
            p.parent.resolve(strict=True) == p.parent, '目的路径越界')
    return p


def live_root():
    root = Path(os.environ['DS_STORAGE_RUN'])
    require(root.name.startswith('ds-storage-') and root.name.endswith('.noindex') and
            root.is_relative_to(PROJECT) and
            root.resolve(strict=True)==root and not os.path.lexists(root/'result.json'), '需要本次活动批目录')
    with held(root/'owner.json') as fd:
        state = json.loads(os.pread(fd,16384,0))
    require(identity(root.lstat())[:2]==state['id'] and state['token']==os.environ['DS_STORAGE_TOKEN']
            and state['supervisor']>1,'监护凭据不符')
    os.kill(state['supervisor'],0)
    return root


def guard_output(output):
    if 'DS_STORAGE_RUN' not in os.environ:
        runner = Path(__file__).resolve().parents[1]/'storage/run.py'
        os.execv(sys.executable,[sys.executable,'-I','-B',str(runner),*sys.argv])
    require(output==live_root(), '只允许写入本轮新目录')


def clone(src, dst, expected=None, locked=None):
    root = live_root()
    allowed = [root]+[Path(os.environ[k]) for k in ('DS_VERIFY_INPUTS','DS_RESIZE_FIXTURE','DS_LEGACY_DIR')
                      if os.environ.get(k)]
    if locked is not None:
        # 独立只读视频的授权只认本件及其已经核实的身份，不能把供体父目录加到输入范围。
        require(src.name=='video.mp4' and str(src)==os.getenv('DS_STORAGE_VIDEO') and src.is_relative_to(PROJECT)
                and expected==locked['sha'] and '..' not in src.parts, '非核准单件视频')
    else:
        require(any(src.is_relative_to(p) for p in allowed) and '..' not in src.parts, '非核准输入')
    inside(root, dst)
    assert src.is_file() and not src.is_symlink() and dst.parent.is_dir()
    assert not dst.exists() and not dst.is_symlink()
    start = measure(root)
    with held(src) as source, held(dst.parent, directory=True) as parent:
        original = exact(source, src)
        if locked is not None:
            require(identity(original)==locked['id'] and identity(src.parent.lstat())==locked['parent'],
                    '保护基准已换号')
        require(original.st_dev == os.fstat(parent).st_dev == root.stat().st_dev and
                os.fstat(parent).st_uid == os.getuid(), '克隆卷或目录身份不符')
        before = allocation(source)
        if LIB.fclonefileat(source, parent, os.fsencode(dst.name), 0):
            raise OSError(C.get_errno(), '原生克隆失败，已阻断')
        os.fsync(parent)
        with held(dst) as copied:
            s, info = exact(copied, dst), allocation(copied)
            require(s.st_ino != original.st_ino and s.st_size == original.st_size and
                    info['private'] == 0 and info['stream'] == before['stream'] and
                    info['refs'] >= 2, '非同流独立克隆')
            sha = digest(copied)
            assert not src.samefile(dst) and dst.stat().st_nlink == 1
            assert src.stat().st_size == dst.stat().st_size
            assert sha == digest(src)
            if not __debug__:
                require(sha == digest(source), '克隆字节不符')
            require(expected is None or sha == expected, '与采集时字节不符')
            require(identity(exact(copied, dst)) == identity(s) and
                    identity(exact(source, src)) == identity(original), '克隆期间实体变化')
            return dict(src=str(src), dst=str(dst), original=original.st_ino, copy=s.st_ino,
                        bytes=s.st_size, sha=sha, before=start, after=measure(root), **info)


if __name__ == '__main__':
    if sys.argv[1:] == ['--samples']:
        root = Path(os.environ['DS_STORAGE_RUN'])
        for a, b, digest_hex in json.load(sys.stdin):
            clone(inside(root, Path(a)), inside(root, Path(b)), digest_hex)
    else:
        require(len(sys.argv) == 3, '需要输入与新目的路径')
        print(json.dumps(clone(*map(Path, sys.argv[1:])), ensure_ascii=False))
