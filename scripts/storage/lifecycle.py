"""只结算本次新目录内主动登记的临时件。无历史目录清理接口。"""
import hashlib
import struct
import zipfile
import json
import os
import re
import stat
import sys
from pathlib import Path
from contextlib import nullcontext

HERE = Path(__file__).resolve().parent
sys.path.append(str(HERE.parent/'fidelity'))
from clone import C, LIB, PROJECT, allocation, clone, digest, exact, held, identity, inside, measure, require

MEDIA = 'asset-cache/media/'
VIDEO = 'da4d24316b8629374f5d0f7cb7dca35515351e64adfe4879cb0942c047d96a9a'
DECK = '96995a4d35ddc0fc719e8e19b71458542e2561735b32b724dac1834d040a3cd6'
GRAPHICS = {'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Code Cache'}
CACHE = re.compile(r'(?:(?:GPUCache|DawnGraphiteCache|DawnWebGPUCache)/(?:index|data_[0-3])|'
                   r'Code Cache/(?:js|wasm)/(?:index|index-dir/the-real-index))')
STREAM = re.compile(r'asset-cache/media/([a-f0-9]{64})-(\d+)\.[a-z0-9]+(\.\d+\.\d+\.tmp)?', re.I)
UNLINK = 0x4000 | 0x8000 | 0x0800  # 忙件、多链接、符号链接一律阻断


def unique(pairs):
    data = dict(pairs)
    require(len(data) == len(pairs), '重复键')
    return data


def save(file, data):
    with file.open('x') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        f.flush()
        os.fsync(f.fileno())


PROVENANCE = 'com.apple.provenance'
INHERITED = frozenset((PROVENANCE,'com.apple.macl','com.apple.quarantine'))
DECK_BYTES = 617547542


def read_attributes(fd, allowed):
    # 只读系统原始字节。先检查 ACL 和完整名称表，不接受截断、重名或未知属性。
    size = C.create_string_buffer(16384)
    LIB.flistxattr.restype = LIB.fgetxattr.restype = C.c_ssize_t
    args = struct.pack('=HH5I',5,0,0x00400000,0,0,0,0)
    require(LIB.fgetattrlist(fd,args,size,len(size),0)==0 and
            struct.unpack_from('=3I',size)==(12,8,0), 'ACL 或访问控制不明')
    n = LIB.flistxattr(fd,size,len(size),0x20)
    require(0<=n<=len(size) and (not n or size.raw[n-1]==0),'属性清单读取失败')
    names = size.raw[:n-1].split(b'\0') if n else []
    require(len(names)==len(set(names)) and set(names)<={k.encode() for k in allowed},'非批准属性')
    values = {}
    for name in names:
        n = LIB.fgetxattr(fd,name,size,len(size),0,0x20)
        require(0<n<=len(size),'属性读取失败')
        values[name.decode('ascii')] = size.raw[:n]
    return values


def attributes(fd):
    # 其他文件仍只允许空或单项来源属性。
    return read_attributes(fd,{PROVENANCE}).get(PROVENANCE,b'')


def inherited_lock(source, copied, expected=None):
    require(type(source) is dict and type(copied) is dict,'缺少六页双端属性')
    require(set(source) in (set(),{PROVENANCE},INHERITED) and source.keys()==copied.keys(),'六页属性名称不符')
    require(all(type(v) is bytes and v and type(copied[k]) is bytes and v==copied[k]
                for k,v in source.items()),'六页属性值不符')
    mapping = {k:hashlib.sha256(v).hexdigest() for k,v in source.items()}
    seal = hashlib.sha256(json.dumps(mapping,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
    require(expected is None or seal==expected,'六页属性锁不符')
    return seal


def alone(fd, file):
    exact(fd, file)
    pids = (C.c_int * 512)()
    n = LIB.proc_listpidspath(1, 0, os.fsencode(file), 0, pids, C.sizeof(pids))
    seen = set(pids[:n//4]) if n>0 and n%4==0 else set()
    require(0 < n < C.sizeof(pids) and seen == {os.getpid()},
            f'占用拒绝 ino={os.fstat(fd).st_ino} 返回={n} 自身={os.getpid() in seen} 外部={len(seen-{os.getpid()})}')


def deck_file(file, fd, sha):
    s = exact(fd,file)
    require(stat.S_ISREG(s.st_mode) and stat.S_IMODE(s.st_mode)==0o400 and s.st_uid==os.getuid()
            and not s.st_flags and s.st_nlink==1 and (sha!=DECK or s.st_size==DECK_BYTES)
            and digest(fd)==sha, '只读输入实物不符')
    if sha==DECK:
        values = read_attributes(fd,INHERITED)
    else:
        # 工程小样也验证登记、许可和退出链，但只接受原先的空或单项来源属性。
        root = Path(os.environ['DS_STORAGE_RUN'])
        require(file in (root/'simulation/six.pptx',root/'input/six.pptx'),'非核准输入')
        values = read_attributes(fd,{PROVENANCE})
    info = allocation(fd)
    alone(fd,file)
    require(identity(exact(fd,file))==identity(s),'六页读取期间身份变化')
    return identity(s),info,values


def deck_origin(source, fd, sha):
    require(source==Path(os.environ['DS_VERIFY_INPUTS'])/'six.pptx' and source.is_relative_to(PROJECT)
            and '..' not in source.parts,'六页来源越界')
    with held(source.parent,directory=True) as d:
        parent = exact(d,source.parent)
        require(not parent.st_mode & 0o222 and parent.st_uid==os.getuid() and not parent.st_flags,
                '六页基准目录未锁')
        sid,info,values = deck_file(source,fd,sha)
        require(identity(exact(d,source.parent))==identity(parent),'基准目录变化')
        return dict(id=sid,parent=identity(parent),stream=info['stream'],refs=info['refs']),values


def deck_pair(source, src, file, fd, expected, sha):
    origin,original = deck_origin(source,src,sha)
    with held(file.parent,directory=True) as d:
        parent = exact(d,file.parent)
        require(file.name=='six.pptx' and file.is_relative_to(PROJECT) and '..' not in file.parts
                and parent.st_uid==os.getuid() and not parent.st_flags and not parent.st_mode & 0o022,
                '六页副本目录不符')
        fid,info,copied = deck_file(file,fd,sha)
        require(fid[0]==origin['id'][0]==str(parent.st_dev) and fid[1]!=origin['id'][1]
                and fid[2:7]==origin['id'][2:7] and info['private']==0
                and info['stream']==origin['stream'] and info['refs']==origin['refs']>=2,
                '六页副本非独立原生同流')
        seal = inherited_lock(original,copied,expected)
        require(identity(exact(src,source))==origin['id'] and identity(exact(fd,file))==fid
                and identity(exact(d,file.parent))[:3]==identity(parent)[:3],'六页对照时换件')
        # 输入目录随后还要加入抽取件，仅固定目录身份、权限和所有者。
        return dict(origin=origin,id=fid,parent=identity(parent)[:3]+identity(parent)[4:6],attrs=seal,sha=sha)


def _read_pair(source,file,expected,sha):
    require('DS_VERIFY_INPUTS' in os.environ,'缺少六页来源绑定')
    require(source==Path(os.environ['DS_VERIFY_INPUTS'])/'six.pptx' and source.is_relative_to(PROJECT)
            and file.is_relative_to(PROJECT) and file.name=='six.pptx'
            and '..' not in source.parts and '..' not in file.parts and source!=file,'六页预检路径不符')
    with held(source) as src, held(file,lock=True) as fd:
        return deck_pair(source,src,file,fd,expected,sha)


def verify_deck_clone(source, file, expected=None):
    """只读实物预检。调用者须指定受信任的 DS_VERIFY_INPUTS，不登记、不授权退出。"""
    return _read_pair(Path(source),Path(file),expected,DECK)


def missing(d, name):
    try:
        os.stat(name, dir_fd=d, follow_symlinks=False)
    except FileNotFoundError:
        return
    raise ValueError('旧目录项仍在')


def gone(pid):
    require(type(pid) is int and pid > 1, '非法进程号')
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return
    raise ValueError('进程未退出或进程号已复用')


def terminal(raw, details, pids):
    rows = [json.loads(line,object_pairs_hook=unique) for line in raw.splitlines()]
    actual = [r for r in rows if r.pop('event')=='逐进程解压流结算']
    require(actual==details and [r['pid'] for r in actual]==pids,'缺少逐进程实物终态或错号')
    return actual


class Ledger:
    def __init__(self, root, entry, check, scenario=''):
        self.root, self.entry, self.check = root, entry, check
        self.birth = identity(root.lstat())[:2]
        self.profiles, self.launches, self.donors = {}, {}, {}
        self.areas, self.inputs = {}, {}
        self.returned, self.total = 0, 0
        self.stopped, self.fresh, self.authorized, self.removed = set(),set(),{},{}
        self.registered, self.media_totals = [], {}
        self.scenario, self.pinned = scenario, []
        self.deck = None
        self.settlements = []
        self.journal = (root/'storage.jsonl').open('x+b')
        self.events = (root/'sessions.jsonl').open('x+b')
        (root/'samples.jsonl').touch(exist_ok=False)
        (root/'proof').mkdir()

    def note(self, event, **record):
        b = json.dumps(dict(event=event, **record), ensure_ascii=False, separators=(',', ':')).encode()+b'\n'
        exact(self.journal.fileno(), self.root/'storage.jsonl')
        require(self.journal.write(b) == len(b), '回执短写')
        self.journal.flush()

    def active(self):
        self.check()
        require(identity(self.root.lstat())[:2] == self.birth and self.root.resolve(strict=True) == self.root,
                '批目录被替换')
        for marker in ('FROZEN', 'ACCEPTANCE', 'PROTECT', 'INTERRUPTED', 'FAILED'):
            require(not os.path.lexists(self.root/marker), '受保护现场')

    def events_ready(self):
        exact(self.events.fileno(), self.root/'sessions.jsonl')
        while line := self.events.readline():
            if not line.endswith(b'\n'):
                self.events.seek(-len(line), 1)
                return
            rec = json.loads(line, object_pairs_hook=unique)
            kind = rec['event']
            if kind == 'temporary':
                base = inside(self.root,Path(rec['dir']))
                require(base.name == 'input' and base not in self.areas and base.resolve(strict=True) == base
                        and identity(base.lstat())[:2] == rec['id'], '临时区不符')
                self.areas[base] = rec['id']
                continue
            if kind == 'input':
                file = inside(self.root,Path(rec['file']))
                require(file.parent in self.areas and rec['parent'] == self.areas[file.parent] and file not in self.inputs
                        and file.suffix in ('.pptx','.mp4','.png') and re.fullmatch(r'[a-zA-Z0-9_.-]+',file.name),
                        '未登记或非临时输入')
                if self.entry=='storage/probe.mjs' and file==self.root/'input/six.pptx':
                    source = Path(os.environ['DS_VERIFY_INPUTS'])/'six.pptx'
                    sample = source.parent==self.root/'simulation'
                    sha = rec['source']['sha'] if sample else DECK
                    require((sha!=DECK if sample else not source.is_relative_to(self.root))
                            and rec['source']==dict(file=str(source),sha=sha) and rec.get('token')
                            and self.deck is None,'六页来源或登记不符')
                    seal = None if sample else os.getenv('DS_STORAGE_DECK_ATTR_SHA256')
                    pin = _read_pair(source,file,seal,sha)
                    require(pin['id']==rec['id'] and pin['parent'][:2]==rec['parent']
                            and pin['origin']['id']==rec['origin'] and pin['id'][0]==self.birth[0],
                            '六页登记身份不符')
                    self.deck = pin
                    self.inputs[file] = dict(rec,sha=sha)
                    self.note('六页原生克隆登记',**pin)
                    self.acknowledge(rec,rec,1)
                    continue
                with held(file) as fd:
                    require(identity(exact(fd,file)) == rec['id'], '登记时换件')
                    self.inputs[file] = dict(rec,sha=digest(fd))
                continue
            if kind == 'keep':
                self.profiles[Path(rec['profile'])].update(protected=True,concurrent=True)
                continue
            if kind == 'seal':
                self.compact(rec)
                continue
            require(kind!='recover','拒绝提前处置请求')
            if kind == 'inventory':
                self.inventory(rec)
                continue
            key = rec['launch']
            if kind == 'open':
                profile = inside(self.root, Path(rec['profile']))
                require(key not in self.launches and profile.name == 'profile' and set(rec['clean']) <= GRAPHICS
                        and identity(profile.lstat())[:2] == rec['id'] and profile.resolve(strict=True) == profile,
                        '运行目录或编号不符')
                previous = self.profiles.get(profile)
                require(not previous or (previous['session'] == rec['session'] and 'items' in previous),
                        '并发或跨批配置')
                rec['protected'] = bool(previous and previous['protected'])
                rec['concurrent'] = bool(previous and previous['concurrent'])
                self.profiles[profile] = self.launches[key] = rec
            elif kind == 'inject':
                row = self.launches[key]
                require(rec['pid']==row['pid'] and 'items' not in row and not row.get('requested'), '注入进程不符')
                row['requested'] = True
            elif kind == 'start':
                row = self.launches[key]
                require('pid' not in row, '进程重复登记')
                row['pid'] = rec['pid']
            else:
                row = self.launches[key]
                require(kind == 'exit' and 'items' not in row and row['pid'] == rec['pid'], '退出缺启动或重复')
                gone(rec['pid'])
                normal = rec['code'] == 0 and rec['signal'] is None and rec['planned'] is False
                planned = rec['code'] is None and rec['signal'] == 'SIGKILL' and rec['planned'] is True
                require((normal or planned) and bool(row.get('requested')) == planned, '非计划异常退出')
                row.update(items=rec['items'], planned=planned, protected=row['protected'] or planned)
                if planned:
                    profile = Path(row['profile'])
                    self.stopped.add(profile)
                    if row['route'] in ('quality.test.mjs','update.test.mjs'):
                        # 共用配置的下一次冷开可能紧随其后。首停即锁定所有已知解压流及残片。
                        for item in row['items']:
                            if item['name'].startswith(MEDIA):
                                file = inside(self.root,profile/item['name'])
                                with held(file) as fd:
                                    require(identity(exact(fd,file))==item['id'],'断点清单换件')
                                    sha = digest(fd)
                                    require(identity(exact(fd,file))==item['id'],'断点读取中变化')
                                self.pinned.append((row,item,sha))
                                self.note('强停解压流原位锁定',pid=row['pid'],file=str(file.relative_to(self.root)),
                                          id=item['id'],sha=sha)

    def inspect(self, row, item, repair=False):
        profile = Path(row['profile'])
        name = item['name']
        match = STREAM.fullmatch(name)
        require((match and row['empty'] is True) or
                (CACHE.fullmatch(name) and name.split('/')[0] in row['clean']), '未知缓存类别')
        file = inside(self.root, profile/name)
        require(identity(profile.lstat())[:2] == row['id'] and profile.resolve(strict=True) == profile,
                '配置身份改变')
        with held(file.parent, directory=True) as d, held(file, lock=True) as fd:
            parent = identity(exact(d, file.parent))[:2]
            s = exact(fd, file)
            require(parent == item['parent'] and identity(s) == item['id'] and str(s.st_dev) == self.birth[0]
                    and s.st_uid == os.getuid() and not s.st_flags and not s.st_mode & 0o022, '缓存身份、目录或保护异常')
            attributes(fd)
            alone(fd, file)
            value, info = digest(fd), allocation(fd)
            require(identity(exact(fd, file)) == item['id'], '回读时变化')
            record = dict(file=str(file.relative_to(self.root)), parent=parent, id=item['id'], sha=value,
                          pid=row['pid'], planned=row['planned'], witness=True, **info)
            if match:
                partial = bool(match[3])
                require((repair and partial) or (not partial and value == match[1] and s.st_size == int(match[2])),
                        '解压流与文件名校验不符')
                record.update(partial=partial, source_hash=match[1])
            return record

    def permit(self, rec):
        file = inside(self.root,self.root/rec['file'])
        require(not rec.get('partial') and not rec.get('planned') and
                (not any(file.is_relative_to(p) for p in self.stopped) or
                 (file,tuple(rec['id'])) in self.fresh), '强停现场及残片禁止处置')
        require(file not in self.authorized,'重复许可')
        if self.deck and file==self.root/'input/six.pptx':
            source = Path(os.environ['DS_VERIFY_INPUTS'])/'six.pptx'
            sha = self.deck['sha']
            require(rec['id']==self.deck['id'] and rec['sha']==sha and rec['source']==dict(file=str(source),sha=sha)
                    and _read_pair(source,file,self.deck['attrs'],sha)==self.deck,'六页许可前换件')
            self.note('六页许可前复核',**self.deck)
        self.authorized[file] = rec['id']

    def retire(self, rec):
        file = inside(self.root, self.root/rec['file'])
        require(self.authorized.pop(file,None)==rec['id'],'缺少本件退出许可')
        self.active()
        pinned = self.deck and file==self.root/'input/six.pptx'
        if pinned:
            source = Path(os.environ['DS_VERIFY_INPUTS'])/'six.pptx'
        with held(file.parent,directory=True) as d, (held(source) if pinned else nullcontext()) as src:
            require(identity(exact(d, file.parent))[:2] == rec['parent'], '父目录更换')
            with held(file, lock=True) as fd:
                if pinned:
                    require(deck_pair(source,src,file,fd,self.deck['attrs'],self.deck['sha'])==self.deck,'六页退出前换件')
                else:
                    require(identity(exact(fd, file)) == rec['id'] and digest(fd) == rec['sha'], '退出前换件')
                alone(fd, file)
                rec.update(allocation(fd))  # 最后一份退出前，独占量可能已从共享转回。
                self.note('退出前', **rec)
                os.fsync(self.journal.fileno())
            self.active()
            exact(d, file.parent)
            if pinned:
                alone(src,source)
                info = allocation(src)
                require(identity(exact(src,source))==self.deck['origin']['id']
                        and identity(source.parent.lstat())==self.deck['origin']['parent']
                        and all(info[k]==self.deck['origin'][k] for k in ('stream','refs')), '六页退出前来源变化')
            s = os.stat(file.name, dir_fd=d, follow_symlinks=False)
            require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and identity(s) == rec['id'], '释放句柄后换件')
            if LIB.unlinkat(d, os.fsencode(file.name), UNLINK):
                raise OSError(C.get_errno(), '忙件或拒绝退出')
            os.fsync(d)
            missing(d, file.name)
            self.removed[(rec['file'],tuple(rec['id'][:2]))] = rec['private']
            self.note('已退出', file=rec['file'], old=rec['id'][:2], absent=True, closed=True, pid=rec.get('pid'))
            self.returned += 1
            self.total += rec['private']
            if pinned:
                current, values = deck_origin(source,src,self.deck['sha'])
                before = self.deck['origin']
                require(current==dict(before,refs=before['refs']-1),'六页退出后来源或引用异常')
                seal = inherited_lock(values,values,self.deck['attrs'])
                self.note('六页退出后源端复核',origin=current,attrs=seal,sha=self.deck['sha'])

    def origin(self, file, sha, size):
        # 从已核准视频或本次生成的同案稿中验证再生来源，绝不以文件名当作证明。
        if self.entry=='storage/probe.mjs':
            donor = Path(os.environ['DS_VERIFY_INPUTS'])/'video.mp4'
            with held(donor) as f:
                s = exact(f,donor)
                require(digest(f) == sha and s.st_size == size and str(s.st_dev) == self.birth[0], '受保护视频不符')
                return dict(name=donor.name,id=identity(s),sha=sha)
        case = file.parents[3]
        sources = [p for p in self.inputs if p.suffix=='.pptx']
        locations = [case,case/'show/sources',case.parent/'source',case.parent/'publish/show/sources']
        if self.entry.startswith('source-update/'):
            locations += [case.with_name(case.name+'-reset'),case/'old',case/'edit']
        for parent in locations:
            if parent.is_relative_to(self.root) and parent.is_dir() and parent.resolve(strict=True)==parent:
                sources += [p for p in parent.iterdir() if p.name.endswith(('.pptx','.pptx.unavailable','.pptx.missing'))]
        for ppt in sources:
            with held(ppt) as f, os.fdopen(os.dup(f),'rb') as stream, zipfile.ZipFile(stream) as z:
                for entry in z.infolist():
                    if entry.file_size != size or not entry.filename.startswith('ppt/media/'):
                        continue
                    with z.open(entry) as media:
                        if hashlib.file_digest(media,'sha256').hexdigest() == sha:
                            return dict(name=str(ppt.relative_to(self.root)),part=entry.filename,sha=sha,
                                        source=self.inputs.get(ppt,{}).get('source'))
        raise ValueError('未证明解压流可再生，保留现场')

    def disposable_inputs(self):
        records = []
        for file, row in self.inputs.items():
            source = row['source']
            if self.deck and file==self.root/'input/six.pptx':
                # 许可和退出分别执行双端完整校验，不把专属属性规则传递给图片或其他输入。
                require(row['id']==self.deck['id'] and row['parent']==self.deck['parent'][:2],'六页登记不符')
                records.append(dict(file=str(file.relative_to(self.root)),id=row['id'],parent=row['parent'],
                                    sha=row['sha'],source=source,witness=True,attrs=self.deck['attrs']))
                continue
            with held(file,lock=True) as fd:
                s = exact(fd,file)
                require(identity(s) == row['id'] and identity(file.parent.lstat())[:2] == row['parent']
                        and s.st_uid==os.getuid() and not s.st_flags and digest(fd)==row['sha'],'临时输入换件')
                attributes(fd)
                alone(fd,file)
                if source.get('recipe'):
                    label = source['recipe']
                    require(self.entry in ('e2e/run-real-stress.mjs','e2e/run-stress-baseline.mjs') and
                            (label=='fixtures' and file.name in {'primary-24.pptx','secondary-24.pptx',
                             'primary-50-zip64.pptx','secondary-50-zip64.pptx','cover-source.pptx','video-deck.pptx'}
                             or label=='zip64' and file.name=='over-4gib-50x100mib.pptx'
                             or label=='1080p' and file.name in {'synthetic-1080p-6s.mp4','triple-1080p.pptx'}),
                            '未知再生方式')
                else:
                    baseline = Path(source['file'])
                    require(baseline.parent==Path(os.environ['DS_VERIFY_INPUTS']), '非授权再生基准')
                    with held(baseline) as src:
                        actual = digest(src)
                        require(source['sha']==actual and baseline.parent==Path(os.environ['DS_VERIFY_INPUTS'])
                                and os.fstat(src).st_ino!=s.st_ino,'输入不可再生')
                        if 'part' in source:
                            require(source['part']=='ppt/media/image3.png', '未知来源部件')
                            with os.fdopen(os.dup(src),'rb') as stream, zipfile.ZipFile(stream) as z, z.open(source['part']) as part:
                                actual = hashlib.file_digest(part,'sha256').hexdigest()
                        require(actual == row['sha'], '再生字节不一致')
                records.append(dict(file=str(file.relative_to(self.root)),id=row['id'],parent=row['parent'],
                                    sha=row['sha'],source=source,witness=True,**allocation(fd)))
        return records

    def preserve(self, records):
        # 仅正常完整流可进入再生核验，残片一律留在原目录。
        for rec in records:
            if 'partial' not in rec:
                continue
            self.active()
            file = self.root/rec['file']
            require(not rec['partial'] and not rec['planned'],'保护件不得转为可再生')
            rec['regenerate'] = self.origin(file,rec['sha'],int(rec['id'][6]))
            self.note('解压证据', **rec)
        os.fsync(self.journal.fileno())

    def compact(self, request):
        # 仅用于串行改窗。完成采样并退出后才复用大流，原路径、字节、权限及 mtime 不变。
        self.active()
        profile = Path(request['profile'])
        row = self.profiles[profile]
        require((self.entry=='resize-fidelity/run.py' or self.entry=='storage/probe.mjs' and self.scenario=='seal')
                and row['pid']==request['pid'] and 'items' in row and not row['protected']
                and not row.get('sealed'), '未完成本例或已封存')
        gone(row['pid'])
        if self.entry=='resize-fidelity/run.py':
            with held(profile.parent/'timing.json') as fd:
                data = json.loads(os.pread(fd,os.fstat(fd).st_size,0))
                require(not data['errors'] and sum(r['event']=='capture' for r in data['events'])==18, '时点缺失')
            require(sum(int(i['id'][6]) for i in row['items'] if i['name'].startswith(MEDIA))<=600*(1<<20),
                    '本例媒体超过单份封顶值')
        for item in row['items']:
            if not item['name'].startswith(MEDIA) or int(item['id'][6]) < (512 << 20) and self.entry!='storage/probe.mjs':
                continue
            rec = self.inspect(row,item)
            file = self.root/rec['file']
            if self.entry!='storage/probe.mjs':
                require(rec['sha']==VIDEO and
                        int(rec['id'][6])==610444807, '非核准大流')
            origin = self.origin(file,rec['sha'],int(rec['id'][6]))
            donor = self.donors.setdefault(rec['sha'],file)
            if donor==file:
                self.note('留首件', regenerate=origin,**rec)
                continue
            self.share(file,donor,rec,item,origin)
        row['sealed']=True
        self.check(True,True)
        self.acknowledge(request,row,0)

    def share(self,file,donor,rec,item,origin):
        slot = file.with_name('.cow-'+item['id'][1])
        require(not rec['planned'] and not any(file.is_relative_to(p) for p in self.stopped)
                and donor.is_relative_to(self.root), '断点禁止换号或使用外部供体')
        clone(donor,slot,rec['sha'])
        with held(file.parent,directory=True) as d, held(file,lock=True) as old, held(slot,lock=True) as new:
            s, t = exact(old,file),exact(new,slot)
            require(identity(s)==item['id'] and identity(exact(d,file.parent))[:2]==item['parent'] and
                    t.st_uid==s.st_uid and not t.st_flags and s.st_gid==t.st_gid and
                    attributes(old)==attributes(new), '换件属性不符')
            if stat.S_IMODE(t.st_mode)!=stat.S_IMODE(s.st_mode):
                os.fchmod(new,stat.S_IMODE(s.st_mode))
            os.utime(new,ns=(s.st_atime_ns,s.st_mtime_ns))
            os.fsync(new)
            alone(old,file)
            alone(new,slot)
            self.note('原位前',slot=slot.name,new=t.st_ino,regenerate=origin,**rec)
            os.fsync(self.journal.fileno())
            self.active()
            require(identity(exact(old,file))==item['id'] and exact(new,slot).st_ino==t.st_ino, '交换前换号')
            if LIB.renameatx_np(d,os.fsencode(file.name),d,os.fsencode(slot.name),0x12):
                raise OSError(C.get_errno(),'同目录交换失败')
            os.fsync(d)
            current, saved = exact(new,file),exact(old,slot)
            require(digest(old)==digest(new)==rec['sha'] and current.st_ino==t.st_ino and
                    identity(current)[2:8]==item['id'][2:8] and identity(saved)[:8]==item['id'][:8] and
                    allocation(new)['private']==0, '交换后回读')
            item['id'] = identity(current)
            self.note('原位后', file=rec['file'],id=item['id'],sha=rec['sha'],**allocation(new))
            rec.update(file=str(slot.relative_to(self.root)),id=identity(saved))
        self.permit(rec)
        self.retire(rec)

    def reopened(self, row, records):
        # 只放行同一会话首次主动断点、随后正常冷开的两条六页专项。保护范围不向其他件传播许可。
        profile = Path(row['profile'])
        dev = self.entry=='storage/probe.mjs' and os.environ.get('DS_VERIFY_INPUTS')==str(self.root/'simulation')
        if not (dev or self.entry=='p0/gate.mjs' and profile.parent.name=='six'):
            return
        count = {'quality.test.mjs':2,'update.test.mjs':4}.get(row['route'])
        seq = [r for r in self.launches.values() if r['profile']==row['profile']]
        if not count or len(seq)!=count or [r['planned'] for r in seq]!=[True]+[False]*(count-1):
            return
        if any(r['concurrent'] or not r['empty'] or any(r[k]!=row[k] for k in ('route','session','id')) for r in seq):
            return
        if dev:
            donor = Path(os.environ['DS_VERIFY_INPUTS'])/'video.mp4'
            sha, size = digest(donor), donor.stat().st_size
        else:
            sha, size = VIDEO,610444807
        name = MEDIA+sha+'-'+str(size)+'.mp4'
        item = next((i for i in row['items'] if i['name']==name),None)
        if not item:
            return
        seen = None
        for r in seq:
            prior = next((i['id'] for i in r['opening'] if i['name']==name),None)
            now = next((i for i in r['items'] if i['name']==name),None)
            require(prior==(seen and seen['id']) and (not seen or seen==now), '重开期间同名流换件')
            seen = now
        rec = self.inspect(row,item)
        file = self.root/rec['file']
        if not dev:
            require(digest(profile.parent/'six.pptx')==DECK, '六页来源异常')
        if not any(i['name']==name for i in seq[0]['items']):
            self.fresh.add((file,tuple(rec['id'])))
            self.note('正常冷开新生完整流',**rec)
            records.append(rec)
            return
        # 断点已有的整流只读核对。即使另有同字节供体，也不交换、不改名、不退出。
        if not os.getenv('DS_STORAGE_VIDEO'):
            self.note('断点已有完整流，缺授权只读供体，原位保留',**rec)
            return
        donor = Path(os.environ['DS_STORAGE_VIDEO'])
        require(donor.is_relative_to(PROJECT) and donor.name=='video.mp4' and '..' not in donor.parts
                and not {'archive','private','原证','HTTP'} & set(donor.parts)
                and (donor==self.root/'protected/video.mp4' if dev else
                     all(not p.startswith('ds-storage-') for p in donor.parts)), '只读供体越界')
        with held(donor.parent,directory=True) as parent, held(donor) as fd:
            d,s = exact(parent,donor.parent),exact(fd,donor)
            require(stat.S_IMODE(s.st_mode)==0o400 and not d.st_mode & 0o222 and s.st_uid==d.st_uid==os.getuid()
                    and str(s.st_dev)==self.birth[0] and s.st_size==size and digest(fd)==sha,'断点供体未核准')
            origin = dict(name=donor.name,id=identity(s),parent=identity(d),sha=sha)
        self.note('断点已有完整流，供体仅核对，原号保留',baseline=origin,**rec)

    def inventory(self, request):
        # 此处只读清点，连正常件也不得授权。废弃的提前回收请求一律拒绝。
        self.active()
        require(self.entry in ('source-update/gate.mjs','source-update/cold.test.mjs',
                               'source-update/edits.test.mjs','storage/probe.mjs'), '非专属清单入口')
        profile = Path(request['profile'])
        row = self.profiles[profile]
        require(row['pid']==request['pid'] and 'items' in row and 'inventory' not in row
                and re.fullmatch('[a-f0-9-]{36}',request['token']), '退出未完成、错号或重复登记')
        gone(row['pid'])
        manifest = profile.parent/'临时缓存回收.json'
        with held(manifest) as fd:
            stamp = identity(exact(fd,manifest))
            require(digest(fd)==request['sha256'], '解压清单摘要不符')
            data = json.loads(os.pread(fd,int(stamp[6]),0),object_pairs_hook=unique)
            require(data['pid']==row['pid'] and Path(data['cache'])==profile/MEDIA, '清单进程或路径不符')
        items = [i for i in row['items'] if i['name'].startswith(MEDIA)]
        records = [self.inspect(row,i,True) for i in items]
        expected = {str(self.root/r['file']):(r['sha'],int(r['id'][6]),int(r['id'][1]),r['partial']) for r in records}
        actual = {i['file']:(i['hash'],i['size'],i['ino'],i['partial']) for i in data['files']}
        require(expected==actual and len(records)==len(actual)==len(data['files']), '解压清单不符')
        row['inventory'] = dict(pid=row['pid'],count=len(records),sha256=request['sha256'])
        row['manifest'] = stamp
        row['media'] = list(zip(items,records))
        self.registered.append(row['pid'])
        self.acknowledge(request,row,len(records))

    def reconcile(self, row, final=False):
        # 清单既要和本次进程对应，也要与目录实物逐件相符。保护件全字节回读，退出件检查原号凭据。
        self.active()
        gone(row['pid'])
        profile = Path(row['profile'])
        with held(profile.parent/'临时缓存回收.json') as fd:
            require(identity(os.fstat(fd))==row['manifest'] and digest(fd)==row['inventory']['sha256'],'清单被换件')
        files, present = [], set()
        for item, rec in row['media']:
            protected = row['protected'] or rec['partial']
            if not final or protected:
                current = self.inspect(row,item,True)
                require(current['sha']==rec['sha'] and current['id']==rec['id'], '原位回读不符')
                present.add(Path(rec['file']).name)
            else:
                require((rec['file'],tuple(rec['id'][:2])) in self.removed
                        and not os.path.lexists(self.root/rec['file']), '缺少真实退出凭据')
            if final:
                files.append(dict(file=rec['file'],id=rec['id'],parent=rec['parent'],sha=rec['sha'],
                                  partial=rec['partial'],bytes=int(rec['id'][6]),
                                  exited_private=0 if protected else self.removed[rec['file'],tuple(rec['id'][:2])],
                                  disposition='原位保护' if protected else '已退出'))
        with held(profile/MEDIA,directory=True) as d:
            require({n for n in os.listdir(d) if STREAM.fullmatch(MEDIA+n)}==present, '清单与实际流不符')
        if final:
            total = row['inventory']['count']
            exited = sum(f['disposition']=='已退出' for f in files)
            kept = sum(f['disposition']=='原位保护' for f in files)
            require(total==exited+kept and (not row['protected'] or exited==0),'逐进程结算不平')
            summary = dict(pid=row['pid'],planned=row['planned'],total=total,exited=exited,protected=kept,
                           planned_full_bytes=sum(f['bytes'] for f in files if row['planned'] and not f['partial']),
                           planned_partial_bytes=sum(f['bytes'] for f in files if row['planned'] and f['partial']),
                           exited_bytes=sum(f['bytes'] for f in files if f['disposition']=='已退出'),
                           exited_private=sum(f['exited_private'] for f in files))
            detail = dict(**summary,files=files,manifest=row['inventory']['sha256'])
            self.note('逐进程解压流结算',**detail)
            self.settlements.append(summary)
            return detail

    def acknowledge(self,request,row,count):
        require(re.fullmatch('[a-f0-9-]{36}', request['token']), '应答标识不符')
        ack = dict(pid=row['pid'], token=request['token'], count=count)
        label = {'seal':'分段封存','inventory':'逐进程清单登记','input':'六页克隆登记完成'}
        self.note(label[request['event']], **ack)
        ack['event'] = request['event']
        os.fsync(self.journal.fileno())
        tmp = self.root/(request['token']+'.new')
        save(tmp, ack)
        os.rename(tmp, tmp.with_suffix('.ack'))

    def check_pinned(self, final=False):
        for row,item,sha in self.pinned:
            rec = self.inspect(row,item,True)
            require(rec['sha']==sha,'强停现场原流或残片变化')
            if final:
                self.note('强停解压流原位复验',**rec)

    def finish(self):
        scenario = self.scenario
        self.active()
        self.events_ready()
        require(not self.events.read() and all('items' in r for r in self.launches.values()), '中断或进程凭据缺失')
        if self.entry=='resize-fidelity/run.py':
            require(sum(bool(r.get('sealed')) for r in self.launches.values())==72 and len(self.launches)==78,
                    '改窗串行分母不足')
        registered = [r for r in self.launches.values() if 'inventory' in r]
        pids = [r['pid'] for r in registered]
        require(pids==self.registered and len(pids)==len(set(pids)), '登记进程缺失、重复或乱序')
        cohort = self.entry=='source-update/gate.mjs' or self.entry=='storage/probe.mjs' and scenario=='cohort'
        if cohort:
            require(len(registered)==len(set(pids))==len(self.launches)==len(self.profiles)==21
                    and sum(bool(r['planned']) for r in registered)==9
                    and all(r['protected']==r['planned'] and r['empty'] for r in registered),'换源结算分母不符')
        if self.entry=='source-update/gate.mjs':
            gate = Path(registered[0]['profile']).parents[2]
            require(gate.parent==self.root and gate.name.startswith('update-gate-')
                    and all(Path(r['profile']).parents[2]==gate for r in registered), '清单跨门禁')
            with held(gate/'result.json') as fd:
                result = json.loads(os.pread(fd,os.fstat(fd).st_size,0),object_pairs_hook=unique)
            require(result['storage']=='pending' and len(result['titles'])==20 and result['pids']==pids and
                    result['stopped']==[r['pid'] for r in registered if r['planned']] and
                    result['inventories']==[r['inventory'] for r in registered], '门禁与逐进程清单不符')
        elif self.entry.startswith('source-update/'):
            for row in self.launches.values():
                row['protected'] = True  # 单项没有整套门禁授权。
        for row in registered:
            self.reconcile(row)
        self.check_pinned()
        records = []
        for row in self.profiles.values():
            gone(row['pid'])
            if row['protected']:
                self.note('保护故障现场', pid=row['pid'])
                self.reopened(row,records)
                continue
            for item in row['items']:
                if item['name'].startswith(MEDIA):
                    if item['name'].endswith('.tmp'):
                        continue
                    if 'inventory' in row:
                        continue  # 只使用已对账的同一份清单。
                records.append(self.inspect(row,item))
            records.extend(rec for _,rec in row.get('media',[]) if not rec['partial'])
        if cohort:
            require(any('partial' in r for r in records), '正常解压流退出分母为空')
        self.preserve(records)
        records += self.disposable_inputs()
        require(len({tuple(r['id'][:2]) for r in records}) == len(records), '清单实体重复')
        if self.entry=='storage/probe.mjs':
            launches = 21 if cohort else 6 if scenario.startswith('reopen') else 2
            require(len(self.launches)==launches and len(self.profiles)==(21 if cohort else 2) and len(self.inputs)==3 and
                    sum('source' not in r and 'partial' not in r for r in records)==
                    sum(not row['protected'] for row in self.profiles.values()), '储存专项遗漏缓存')
            require(sum(r['event']=='open' for r in self.launches.values())==launches, '专项启动分母不符')
            if scenario in ('normal','planned','partial','unsealed','busy') or scenario.startswith('planned-'):
                require(len(registered)==2,'专项缺逐进程清单')
            expected = 27 if cohort else 4 if scenario.startswith('reopen') else 5 if scenario in ('planned','partial') else 7
            require(len(records)==expected,'专项验收前退出分母不符')
        for rec in records:
            self.permit(rec)
        self.active()
        self.note('主进程验收完成', candidates=len(records))
        os.fsync(self.journal.fileno())
        for rec in records:
            self.retire(rec)
        self.check_pinned(True)
        start = self.journal.tell()
        details = [self.reconcile(row,True) for row in registered]
        os.fsync(self.journal.fileno())
        if registered:
            # 从现有原始记录回读终态，缺一条、重复、错序或改字节都不能放行。
            exact(self.journal.fileno(),self.root/'storage.jsonl')
            raw = os.pread(self.journal.fileno(),self.journal.tell()-start,start)
            actual = terminal(raw,details,pids)
            require([r['pid'] for r in self.settlements]==pids,'结算汇总缺项')
            keys = ('total','protected','exited','planned_full_bytes','planned_partial_bytes','exited_bytes','exited_private')
            self.media_totals = {k:sum(r[k] for r in actual) for k in keys}
        if cohort:
            require(len(self.settlements)==21 and self.media_totals['exited']>0
                    and self.media_totals['exited_bytes']>0,'缺少真实逐进程结算或正常退出实证')
