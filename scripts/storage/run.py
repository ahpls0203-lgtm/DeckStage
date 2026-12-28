"""随单轮命令退出的储存监护。只创建新批，不接受既有批目录或清理指令。"""
import fcntl
import re
import os
import plistlib
import signal
import subprocess
import sys
import tempfile
import hashlib
import json
import stat
import time
from contextlib import nullcontext
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from lifecycle import C, LIB, PROJECT, Ledger, allocation, digest, exact, held, identity, inside, measure, require, save, unique

GIB = 1 << 30
FLOOR = 20*GIB
MIB = 1 << 20
# 原储存专项独立回放使用，日常产品测试不调用。
PRODUCTS = {'p0', 'source-update', 'save-recovery', 'fidelity', 'media-playback', 'media-instances',
            'e2e', 'offline', 'resize-fidelity'}


def budget(kind):
    require(kind == 'storage', '仅供储存专项')
    return (3*600+2*32+1208)*MIB, 1024*MIB


def internal(area, anchor=False):
    require(area.is_absolute() and area.resolve(strict=True) == area and area.is_relative_to(PROJECT)
            and (anchor or area != PROJECT) and '..' not in area.parts and area.stat().st_uid == os.getuid()
            and not any(n.startswith('ds-storage-') for n in area.parts)
            and not {'archive', 'private', '原证', 'HTTP'} & set(area.parts), '只允许本项目新批')
    disk = Path('/System/Volumes/Data')
    info = plistlib.loads(subprocess.check_output(['/usr/sbin/diskutil','info','-plist',str(disk)], timeout=15))
    require(info['Internal'] and info['Writable'] and info['FilesystemType'] == 'apfs' and
            disk.stat().st_dev == area.stat().st_dev == os.stat(info['DeviceNode']).st_rdev, '非内置 APFS')
    return info['APFSContainerFree']


def witness_for(size, stamp):
    state=dict(scope='DeckStage',bytes=size,measured_ns=stamp)
    return dict(state,sha256=checksum(state))


def baseline(path):
    file = Path(path)
    require(file.is_relative_to(PROJECT) and '..' not in file.parts, '常驻见证越界')
    with held(file) as fd:
        require(os.fstat(fd).st_size <= 4096, '基线过大')
        state = json.loads(os.pread(fd,4096,0),object_pairs_hook=unique)
        sha = state.pop('sha256')
        require(set(state) == {'scope','bytes','measured_ns'} and state['scope']=='DeckStage'
                and type(state['bytes']) is int and state['bytes']>0 and type(state['measured_ns']) is int
                and 0 < state['measured_ns'] <= time.time_ns() and
                checksum(state)==sha,
                '常驻见证不匹配')
        return dict(state,sha256=sha)


def checksum(data):
    return hashlib.sha256(json.dumps(data,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def storage_signature():
    # 只按冻结六件的仓内相对路径和原字节计算，主仓与独立导出的入口共用同一版号。
    paths = ('storage/run.py','storage/lifecycle.py','storage/session.cjs','storage/probe.mjs',
             'fidelity/clone.py','p0/source.py')
    return checksum({'scripts/'+p:digest(HERE.parent/p) for p in paths})


def account(area, kind, dev):
    # 先按字面拒绝旧版和父级，再打开目录。换轮次只换落点，不换版内的账及互斥锁。
    base = PROJECT/'储存治理-20261226'
    parents = [base/'08-专项/生命周期独验']
    if dev:
        parents.append(base/'01-工程/生命周期/工程自检')
    else:
        require(re.fullmatch(r'[0-9a-f]{64}',os.getenv('DS_STORAGE_DECK_ATTR_SHA256','')),
                '正式六页属性锁缺失或格式不符')
    name = 'self' if dev else 'verify'
    home = area.parent.parent
    require(home.parent in parents and home.name==storage_signature() and area.parent.name==name
            and re.fullmatch(r'run-[1-9][0-9]*',area.name),'须指定本版专属区和对应轮次')
    if 'DS_STORAGE_BASELINE' in os.environ:
        require(Path(os.environ['DS_STORAGE_BASELINE'])==area.parent/'baseline.json','专项见证越界')
    return home, name


class Balance:
    def __init__(self, home, name, supplied):
        self.path = home/('.deckstage-'+name+'-v1.json')
        self.scope = 'DeckStage/'+name+'/1'
        if name!='product':
            self.scope += '/'+home.name+'/'+str(home.stat().st_ino)
        self.previous, self.version, self.managed, self.base = None,None,0,None
        if os.path.lexists(self.path):
            with held(self.path) as fd:
                s = exact(fd,self.path)
                require(s.st_uid == os.getuid() and s.st_size <= 4096 and not s.st_mode & 0o077, '非本次管理的凭据')
                self.version = identity(s)
                state = json.loads(os.pread(fd,4096,0),object_pairs_hook=unique)
            seal = state.pop('sha256')
            require(checksum(state)==seal and state['scope']==self.scope
                    and state['status'] in ('running','complete','protected')
                    and re.fullmatch(r'ds-storage-[a-zA-Z0-9_-]+\.noindex',state['batch'])
                    and all(type(state[k]) is int and state[k]>=0 for k in ('managed','reserve','measured_ns'))
                    and (state['project'] is None or type(state['project']) is int and state['project']>0),
                    '滚动凭据不符，保留现场')
            if state['status']!='complete':
                self.previous = {key:state[key] for key in ('batch','status','reserve','id')}
                print('上批未结算，按峰值记账并原位保护' if state['status']=='running' else
                      '上批失败，已单列计量并原位保护',self.previous,file=sys.stderr)
            self.managed = state['managed'] + state['reserve']
            if state['project'] is not None:
                self.base = witness_for(state['project']+state['reserve'],state['measured_ns'])
            # 初始整数只在尚无全量见证时使用。显式复测必须比已结算凭据更新。
            if state['status']=='running' or (supplied and supplied['measured_ns']<=state['measured_ns']):
                supplied = None
        if supplied:
            self.base = supplied
        elif not self.base and 'DS_STORAGE_BASE_BYTES' in os.environ:
            size = int(os.environ['DS_STORAGE_BASE_BYTES'])
            require(size>0,'需要实测常驻字节数')
            self.base = witness_for(size,time.time_ns())

    def checkpoint(self, root, status, reserve, retained=0):
        # 先落在本轮目录。原子替换前重核上个自有凭据，拒绝接管同名未知文件。
        data = dict(scope=self.scope,batch=root.name,id=identity(root.lstat())[:2],
                    status=status,managed=self.managed+retained,reserve=reserve,measured_ns=time.time_ns(),
                    project=self.base['bytes']+retained if self.base else None)
        temp = root/'budget.new'
        save(temp,dict(data,sha256=checksum(data)))
        with held(self.path.parent,directory=True) as d, held(root,directory=True) as src, held(temp) as new:
            if self.version is not None:
                require(identity(self.path.lstat())==self.version, '滚动凭据被换件')
            flags = 0 if self.version is not None else 4
            if LIB.renameatx_np(src,os.fsencode(temp.name),d,os.fsencode(self.path.name),flags):
                raise OSError(C.get_errno(),'未能写入滚动凭据')
            self.version = identity(exact(new,self.path))
            os.fsync(d)


def meter(root, live=False, stopped=()):
    # 外来共享流不计独占收益，同批内共享的一条流仍计一份。元数据另按分配上界计。
    groups, categories, inodes = {}, {}, set()
    for parent, dirs, files in os.walk(root, followlinks=False, onerror=lambda e: (_ for _ in ()).throw(e)):
        base = Path(parent)
        require(base.resolve(strict=True) == base, '计量路径重定向')
        categories['目录'] = categories.get('目录',0) + max(4096,base.stat().st_blocks*512)
        # 网络缓存不读取内容，不列入可退出集合。仅对本次目录做分配计量。
        for name in files:
            file = base/name
            try:
                s = file.lstat()
            except FileNotFoundError:
                if live:
                    continue
                raise
            if not stat.S_ISREG(s.st_mode) or not s.st_size:
                continue
            category = '运行环境' if 'profile' in file.parts else ('媒体证据' if base == root/'proof' else
                       ('采样' if file.suffix in ('.png','.raw','.bgra','.f32') or '.observation-' in name else '其余证据'))
            if stopped and base.name=='media' and base.parent.name=='asset-cache' and base.parent.parent in stopped:
                category = '强停配置残片' if name.endswith('.tmp') else '强停配置媒体'
            if s.st_ino in inodes:
                continue
            inodes.add(s.st_ino)
            if s.st_nlink!=1 or {'Cache','Cache_Data','Network','Service Worker','Media Cache'} & set(file.parts):
                categories[category] = categories.get(category,0) + s.st_blocks*512
                continue
            try:
                with held(file) as fd:
                    a = allocation(fd)
            except (FileNotFoundError,ValueError,OSError):
                if not live:
                    raise
                categories[category] = categories.get(category,0) + s.st_blocks*512
                continue
            group = groups.setdefault(a['stream'],[category,0,0,a['refs'],0])
            group[1] += 1
            group[2] = max(group[2], s.st_blocks*512)
            group[4] += a['private']
    for kind, members, amount, refs, private in groups.values():
        require(live or members <= refs, '流成员多于引用')
        categories[kind] = categories.get(kind,0) + (max(amount,private) if 1 < refs <= members else private)
    return categories


def samples(root, ledger):
    streams, ids = {}, set()
    with (root/'samples.jsonl').open('rb') as manifest:
        for line in manifest:
            row = json.loads(line,object_pairs_hook=unique)
            file = inside(root,Path(row['file']))
            with held(file) as fd:
                s = exact(fd,file)
                a = allocation(fd)
                require(s.st_ino not in ids and s.st_size == row['bytes'] and digest(fd) == row['hash'],
                        '采样身份重叠或内容不符')
                ids.add(s.st_ino)
                if row.get('from'):
                    require(streams.get(row['from']) == (row['hash'],a['stream']) and not a['private'],
                            '未使用独立原生克隆')
                streams[str(file)] = row['hash'],a['stream']
                ledger.note('独立时点', file=str(file.relative_to(root)), id=identity(s), sha=row['hash'], **a)
    return len(ids)


def children(pid):
    # 只询问本轮子树，含自行新建进程组的 Electron。
    pids = (C.c_int * 512)()
    count = LIB.proc_listchildpids(pid,pids,C.sizeof(pids))
    require(0 <= count < C.sizeof(pids), '子进程枚举异常')
    return {p for p in pids if p > 1}


def birth(pid):
    buf = C.create_string_buffer(64)
    size = LIB.proc_pidinfo(pid,17,0,buf,len(buf))
    return buf.raw[16:24] if size >= 24 else None


class Tree:
    def __init__(self, args, env, barriers, log=None):
        self.known = {}
        self.proc = subprocess.Popen(args, env=env, start_new_session=True, pass_fds=barriers,
                                     stdout=log, stderr=subprocess.STDOUT if log else None)

    def observe(self):
        pending = [self.proc.pid]
        seen = set()
        while pending:
            parent = pending.pop()
            if parent in seen:
                continue
            seen.add(parent)
            for pid in children(parent):
                key = birth(pid)
                if key:
                    self.known[pid] = key
                    pending.append(pid)

    def live(self):
        return [pid for pid,key in self.known.items() if birth(pid) == key]

    def stop(self):
        for sig in (signal.SIGTERM, signal.SIGKILL):
            if self.proc.poll() is None or birth(self.proc.pid) is None:
                try:
                    os.killpg(self.proc.pid,sig)
                except ProcessLookupError:
                    pass
            for pid in self.live():
                try:
                    os.kill(pid,sig)
                except ProcessLookupError:
                    pass
            for _ in range(40):
                if self.proc.poll() is not None and not self.live():
                    return
                time.sleep(.05)
        raise ValueError('仍有本轮子进程未退出')


def product(area, entry, command):
    # 日常测试只管本次新建的临时根。历史储存专项仍有独立入口，绝不接续旧账。
    free = min(internal(area), measure(area))
    require(free >= FLOOR, '开测前内置盘不足 20 GiB')
    root = Path(tempfile.mkdtemp(prefix='ds-storage-', suffix='.noindex', dir=area))
    start = root.stat()
    env = dict(os.environ, DS_STORAGE_RUN=str(root), DS_STORAGE_DAILY='1', DS_VERIFY_DIR=str(root),
               DS_STORAGE_TOKEN=os.urandom(24).hex(), TMPDIR=str(root), PYTHONDONTWRITEBYTECODE='1',
               COREPACK_ENABLE_NETWORK='0', npm_config_offline='true')
    for name in ('samples.jsonl', 'sessions.jsonl'):
        (root/name).touch(exist_ok=False)
    save(root/'owner.json', dict(id=identity(start)[:2], supervisor=os.getpid(), token=env['DS_STORAGE_TOKEN'],
                                entry=entry, free=free))
    # 隔离测试只取当轮的轻量构建结果。运行时和依赖始终引用仓内已有只读安装。
    dist = HERE.parents[1]/'apps/desktop/dist'
    if env.get('DS_VERIFY_DIST') == str(dist):
        subprocess.run(['/bin/cp', '-cR', str(dist), str(root/'dist')], check=True)
        env['DS_VERIFY_DIST'] = str(root/'dist')
    if entry == 'ci' and env.get('DS_VERIFY_INPUTS'):
        sample = Path(env['DS_VERIFY_INPUTS'])/'six.pptx'
        env['DS_SIX_PPTX'] = str(root/'six.pptx')
        subprocess.run([sys.executable, '-I', '-B', str(HERE.parent/'fidelity/clone.py'),
                        str(sample), env['DS_SIX_PPTX']], env=env, check=True)
    if entry.endswith('.py'):
        command[command.index('--out')+1] = str(root)
    print('本轮临时根', root, '开测可用', free, file=sys.stderr, flush=True)
    def halt(sig, frame):
        raise InterruptedError('收到中断信号 '+str(sig))
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, halt)
    parent, low = os.getppid(), free
    with (root/'command.log').open('xb') as log:
        tree = Tree(command, env, (), log)
    try:
        while tree.proc.poll() is None:
            require(os.getppid() == parent, '上级中断')
            low = min(low, measure(root))
            require(low >= 15*GIB, '内置盘低于 15 GiB，停止本轮')
            tree.observe()
            time.sleep(.2)
        for _ in range(50):
            if not tree.live():
                break
            time.sleep(.1)
        require(not tree.live(), '仍有子进程在运行')
    except BaseException:
        tree.stop()
        raise
    status = tree.proc.returncode
    with (root/'command.log').open('rb') as log:
        log.seek(max(0, os.fstat(log.fileno()).st_size-8192))
        print(log.read().decode('utf-8', 'replace'), flush=True)
    with held(root, directory=True) as fd:
        require(os.path.samestat(start, exact(fd, root)), '临时根变化')
        # 只接收报告和摘要，不把用户配置、网页缓存、解压流和逐帧图带入保全区。
        reports = {}
        for folder, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if d not in ('profile','dist','node_modules','asset-cache','.git')]
            for name in files:
                file = Path(folder)/name
                if file.suffix not in ('.tap','.log','.exit','.jsonl','.sha256') and not re.fullmatch(
                        r'(?:report|summary|run|result|sources|manifest-hashes|failure|metrics|诊断|临时缓存回收)\.json', name):
                    continue
                if file.is_symlink() or not file.is_file():
                    continue
                reports[str(file.relative_to(root))] = digest(file)
        result = dict(entry=entry, status=status, free=free, low=low, reports=reports)
        save(root/'result.json', result)
        require(json.loads((root/'result.json').read_text()) == result, '结果回读不符')
        if status < 0 or status and not any(k.endswith(('.tap','.log','report.json','result.json')) and
                                          (root/k).stat().st_size for k in reports):
            print('异常中止或缺少报告，保留本轮现场', file=sys.stderr)
            return status
        for name, checksum in reports.items():
            require(digest(root/name) == checksum, '报告变化')
        # 失败样本由测试写入本轮 failure-sample，异常中止则保持现场。
        for folder, dirs, files in os.walk(root, topdown=False):
            base = Path(folder)
            if status and (base == root/'failure-sample' or root/'failure-sample' in base.parents):
                continue
            exact(fd, root)
            for name in files + dirs:
                file = base/name
                if file.is_symlink():
                    file.unlink()
                elif file.is_dir():
                    if not any(file.iterdir()):
                        file.rmdir()
                elif str(file.relative_to(root)) not in reports and file != root/'result.json':
                    file.unlink()
        print('报告与摘要', root/'result.json', '最低可用', low, '清理后', measure(root), file=sys.stderr)
    return status


def supervise(area, entry, command, kind, scenario):
    if kind != 'storage':
        return product(area, entry, command)
    material, rewind = budget(kind)
    maximum = (material+rewind)*5//4
    dev = kind=='storage' and '--self' in command
    home, name = account(area,kind,dev)
    if kind=='storage':
        require(entry=='storage/probe.mjs' and command[2:]==([scenario,'--self'] if dev else ['normal']),
                '正式只接受 normal，小样须显式指定 --self')
        for folder in (home,area.parent,area):
            with held(folder,directory=True) as fd:
                s = os.fstat(fd)
                require(s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o700,'专项目录归属或权限不符')
    free = min(internal(area),measure(area))
    require(free > FLOOR + (1<<20), '不足以安全记录新批')
    require(home.resolve(strict=True)==home and home.stat().st_uid==os.getuid()
            and home.stat().st_dev==area.stat().st_dev, '滚动目录身份不符')
    witness = baseline(os.environ['DS_STORAGE_BASELINE']) if 'DS_STORAGE_BASELINE' in os.environ else None
    require(not (witness and 'DS_STORAGE_BASE_BYTES' in os.environ), '只接受一份实测基线')
    if kind=='storage' and not dev:
        inputs = Path(os.environ['DS_VERIFY_INPUTS'])
        require(inputs.is_relative_to(PROJECT) and '..' not in inputs.parts and not area.is_relative_to(inputs)
                and (not inputs.is_relative_to(home.parent) or inputs==home/'inputs'), '受保护基准越界')
        with held(inputs,directory=True) as fd:
            require(not os.fstat(fd).st_mode & 0o222,'受保护基准未锁')
    # 保留原专项公共目录的互斥，只锁目录本身，不枚举、不打开该层的账。
    common = held(home.parent,directory=True) if kind=='storage' else nullcontext()
    with (held(area,directory=True) as lock, held(home,directory=True) as single,
          held(Path(__file__).resolve()) as script, common as parent_lock):
        barriers = (lock,single,script)
        if parent_lock is not None:
            fcntl.flock(parent_lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            barriers += (parent_lock,)
        fcntl.flock(script,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if home != area:
            fcntl.flock(single,fcntl.LOCK_EX|fcntl.LOCK_NB)
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        account_state = Balance(home,name,witness)
        witness = account_state.base
        require(kind!='storage' or dev or witness, '正式专项须有计量基线')
        if not witness:
            print('缺项目实测基线，继续累计已管批次并提示核查',account_state.managed,file=sys.stderr)
        root = Path(tempfile.mkdtemp(prefix='ds-storage-',suffix='.noindex',dir=area))
        # 使用目录锁持有至结算，子进程不能借助环境变量重启清理。
        os.environ['DS_STORAGE_RUN'] = str(root)
        env = dict(os.environ, DS_STORAGE_TOKEN=os.urandom(24).hex(), DS_VERIFY_DIR=str(root),
                   TMPDIR=str(root), PYTHONDONTWRITEBYTECODE='1', COREPACK_ENABLE_NETWORK='0')
        os.environ['DS_STORAGE_TOKEN'] = env['DS_STORAGE_TOKEN']
        env.pop('DS_STORAGE_VIDEO',None)
        if dev:
            env['DS_VERIFY_INPUTS'] = os.environ['DS_VERIFY_INPUTS'] = str(root/'simulation')
            os.environ.pop('DS_STORAGE_VIDEO',None)
            if scenario.startswith('reopen') and scenario!='reopen-unset':
                os.environ['DS_STORAGE_VIDEO'] = str(root/'protected/video.mp4')
        if entry.endswith('.py'):
            pos = command.index('--out')
            command[pos+1] = str(root)
        low, peak, tick, carried = free, 0, 0, 0
        parent = os.getppid()
        def check(force=False,segment=False):
            nonlocal low, peak, tick, carried
            require(os.getppid()==parent, '上级进程中断')
            exact(lock,area)
            exact(single,home)
            now = measure(root)
            low = min(low,now)
            require(now >= FLOOR + maximum - material, '运行容量熔断')
            inject = scenario=='pressure' and (root/'budget-trip').exists()
            if force or inject or time.monotonic()>=tick:
                value = sum(meter(root,live=True).values())
                peak = max(peak,value)
                tick = time.monotonic()+2
                observed = max(value,material+1) if inject else value
                ledger.note('用量', allocated=value, free=now, charged=observed, injected=inject, carried=carried)
                require(observed <= carried+material, '本轮新增超预算')
                if segment:
                    # 本段已留存量按实计入，不假设下段复用必定成功。
                    actual = min(measure(root),internal(area))
                    require(actual >= FLOOR + maximum, '下段扣峰后不足 20 GiB')
                    carried = value
                    account_state.checkpoint(root,'running',carried+maximum)
                    ledger.note('下段预算',retained=carried,available=actual,peak=maximum)
        ledger = Ledger(root,entry,check,scenario)
        state = dict(id=ledger.birth, supervisor=os.getpid(),token=env['DS_STORAGE_TOKEN'],entry=entry,
                     start_ns=time.time_ns(),free=free,material=material,rollback=rewind,maximum=maximum,floor=FLOOR,baseline=witness,
                     managed_before=account_state.managed,previous=account_state.previous)
        save(root/'owner.json',state)
        account_state.checkpoint(root,'running',maximum)
        print('本次储存凭据',root,file=sys.stderr,flush=True)
        tree, status = None, 2
        def halt(sig,frame):
            raise InterruptedError('收到中断信号 '+str(sig))
        for sig in (signal.SIGTERM,signal.SIGINT,signal.SIGHUP):
            signal.signal(sig,halt)
        try:
            available = min(free,FLOOR+maximum-1) if scenario=='low' else free
            ledger.note('预检',actual=free,available=available,required=FLOOR+maximum,injected=scenario=='low')
            require(available >= FLOOR + maximum, '容量预检未留足峰值与备退')
            check()
            tree = Tree(command,env,barriers)
            while tree.proc.poll() is None:
                check()
                tree.observe()
                ledger.events_ready()
                time.sleep(.15)
            status = tree.proc.returncode
            for _ in range(40):
                if not tree.live():
                    break
                time.sleep(.05)
            require(not tree.live(),'主进程退出仍有子进程')
            require(status == 0,'主进程未通过')
            check()
            ledger.events_ready()
            count = samples(root,ledger)
            if kind=='storage':
                require(count==4 and (root/'verified.json').is_file(),'专项采样缺证')
            check(True)
            if dev and scenario=='unsealed':
                # 仅小样模拟监护不可捕获中断，已核子树归零，尚未发放任何退出许可。
                os.kill(os.getpid(),signal.SIGKILL)
            ledger.finish()
            check(True)
            if kind=='storage':
                expected = {'planned':5, 'partial':5, 'seal':8, 'reopen':4, 'reopen-unset':4, 'cohort':27}.get(scenario,7)
                require(ledger.returned==expected,'储存专项退出分母不符')
            result = dict(status='complete', samples=count, launches=len(ledger.launches), exited=ledger.returned,
                          retired_private=ledger.total, settlements=ledger.settlements, media=ledger.media_totals, volume_net=None)
        except BaseException as exc:
            if tree:
                tree.stop()
            result = dict(status='protected',error=str(exc),exited=ledger.returned,volume_net=None)
            status = status if status>0 else 2
            print('已保全',str(exc),file=sys.stderr)
        try:
            result['categories'] = meter(root,stopped=ledger.stopped)
            result['growth'] = sum(result['categories'].values())
            # 结果文件尚未写入，按额外 64 KiB 上界预扣；绝不将全卷差值当作增长。
            result['retained_upper'] = result['growth'] + 65536
            result.update(previous=account_state.previous,managed_before=account_state.managed,
                          managed_upper=account_state.managed+result['retained_upper'],target=25*GIB,review=30*GIB)
            if witness:
                total = witness['bytes'] + result['retained_upper']
                result.update(project_before=witness['bytes'],project_upper=total,
                              over_target=max(total-25*GIB,0),review_sources=total>=30*GIB)
                result['next'] = witness_for(total,time.time_ns())
                save(root/'next.json',result['next'])
                if total>=25*GIB:
                    print('已到项目常驻目标',total,file=sys.stderr)
                if total>=30*GIB:
                    print('项目常驻触发核查',total,result['categories'],result.get('media'),file=sys.stderr)
            else:
                result.update(project_upper=None,review_sources=True,reason='缺项目实测基线，累计已管增长，须核查存量')
                print('未定项目总量，已管增长上界',result['managed_upper'],result['categories'],file=sys.stderr)
        except Exception as exc:
            status = 2
            result.update(status='protected',meter_error=str(exc))
        ledger.events.close()
        ledger.journal.close()
        result.update(low=low, peak_observed=peak, free=measure(root), end_ns=time.time_ns())
        save(root/'result.json',result)
        if 'meter_error' not in result:
            account_state.checkpoint(root,result['status'],0,result['retained_upper'])
        return status


if __name__ == '__main__':
    os.umask(0o077)
    require(sys.flags.isolated and sys.dont_write_bytecode and os.getuid()!=0 and
            'DS_STORAGE_RUN' not in os.environ,'需要隔离新批')
    if sys.argv[1:] == ['--ci']:
        sys.exit(product(Path(os.environ.get('DS_VERIFY_DIR', PROJECT/'engineering')), 'ci',
                         ['/bin/sh', '-ec', 'pnpm build && pnpm typecheck && pnpm test']))
    script = Path(sys.argv[1]).resolve(strict=True)
    entry = str(script.relative_to(HERE.parent))
    kind = entry.split('/')[0]
    allowed = {'storage/probe.mjs','media-instances/history.mjs','fidelity/nineteen.mjs',
               'e2e/run-real-stress.mjs','e2e/run-stress-baseline.mjs','e2e/run-packaged-e2e.mjs'}
    allowed.update(n+'/run.py' for n in ('resize-fidelity','media-instances','media-playback'))
    allowed.update(n+'/gate.mjs' for n in ('fidelity','source-update','save-recovery','p0'))
    require((kind in PRODUCTS or kind == 'storage') and script.parent == HERE.parent/kind and
            (entry in allowed or script.name.endswith('.test.mjs')), '入口越界')
    args = sys.argv[2:]
    if script.suffix=='.py':
        # 两种 argparse 形式均可，重复或省写参数不允许绕过重定向。
        args = [part for arg in args for part in (arg.split('=',1) if arg.startswith('--out=') else [arg])]
        require(args.count('--out')==1,'需要唯一输出位置')
        area = Path(args[args.index('--out')+1])
        cmd = [sys.executable,'-I','-B',str(script),*args]
    else:
        area = Path(os.environ.get('DS_VERIFY_DIR',PROJECT/'engineering'))
        cmd = ['node',str(script),*args]
    sys.exit(supervise(area,entry,cmd,kind,sys.argv[2] if kind=='storage' and len(sys.argv)>2 else ''))
