"""只读复核 D08。0 通过，1 实测阻断，2 缺证或证据无效，3 校验工具故障。"""
from collections import Counter, defaultdict
from functools import lru_cache
from itertools import product
from pathlib import Path
import hashlib
import importlib.util
import io
import json
import os
import re
import site
import sys
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
from run import IMAGE, SOURCE, MANIFEST, OLD_MAIN, OLD_RENDERER, digest, require
sys.path.pop(0)

COLORS = ('native', 'srgb')
ROUNDS = (1, 2, 3)
LANES = ('audience', 'offline')
ROUTES = ((1920, 2560), (2560, 1920), (2560, 2240))
POINTS = (0, 175, 650, 820)


def preflight():
    """优先使用隔离解释器内的 Pillow。只允许从当前账户的标准用户站点补载 PIL 包。"""
    global Image, ImageChops
    if importlib.util.find_spec('PIL') is None:
        import pwd
        home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
        require(not os.environ.get('PYTHONUSERBASE') and Path.home().resolve() == home,
                '无法确定标准 Python 用户站点')
        folder = Path(site.getusersitepackages()).resolve()
        init = (folder / 'PIL' / '__init__.py').resolve()
        require(folder.is_relative_to(home) and init.parent == folder / 'PIL' and init.is_file(),
                '当前解释器和标准用户站点均无可用 Pillow')
        # 不把用户目录加入 sys.path，不执行该目录中的 .pth 或用户启动脚本。
        spec = importlib.util.spec_from_file_location('PIL', init)
        package = importlib.util.module_from_spec(spec)
        sys.modules['PIL'] = package
        spec.loader.exec_module(package)
    from PIL import Image, ImageChops, __version__
    # 同时检验本地扩展、PNG 编解码、BGRA 顺序和逐通道差异运算。
    raw = bytes([17, 33, 95, 255])
    sample = Image.frombytes('RGBA', (1, 1), raw, 'raw', 'BGRA')
    stream = io.BytesIO()
    sample.save(stream, format='PNG')
    with Image.open(stream) as decoded:
        require(decoded.tobytes('raw', 'BGRA') == raw and count(distance(sample, decoded)) == 0,
                'Pillow 无损读写校验失败')
    return dict(status='ready', interpreter=sys.executable, pillow=__version__)


def size(width):
    return [width, width * 9 // 16]


def select(events, name):
    return [e for e in events if e['event'] == name]


def one(events, name):
    found = select(events, name)
    require(len(found) == 1, f'{name} 数量不为 1')
    return found[0]


def exact(actual, expected, label):
    require(list(actual) == list(expected), label + ' 成员、顺序或数量不符')


def bounds(value, width, direct=False):
    if not value or value['viewport'] != [*size(width), 1]:
        return False
    for key in (['image'] if direct else ['image', 'slide', 'stage']):
        rect = value[key]
        if not rect or [rect[k] for k in ('x', 'y', 'width', 'height')] != [0, 0, *size(width)]:
            return False
    return True


def safe(window):
    require(window['visible'] is False and window['focused'] is False and window['muted'] is True, '窗口隔离失效')


def check_environment(env, color):
    require(env['color'] == ('srgb' if color == 'srgb' else '') and env['scale'] == 1, '色彩或 DPI 错配')
    require(env['muted'] and not env['visible'] and env['gpu']['gpu_compositing'] == 'enabled' and
            env['gpu']['rasterization'] == 'enabled', '采样边界或硬件配置变化')
    require(env['engine'] == '33.4.11' and env['platform'] == 'darwin', '运行时不符')


def plans(items, expected):
    exact((e['plan'] for e in items), expected, '采样时点')
    return {e['plan']: e for e in items}


def frames_differ(frames):
    return len(set(frames)) != 1


def drift(shots, callbacks):
    """首取、中间点、第一张合成和此后所有合成都必须核对，不能用晚图填空。"""
    late = shots[820]
    flags = []
    if shots[0] != late:
        flags.append('首取与晚取不同')
    if shots[175] != late or shots[650] != late:
        flags.append('中取或重绘前后不同')
    if not callbacks:
        flags.append('漏合成回调')
    elif callbacks[0] != late:
        flags.append('首个合成回调与晚取不同')
    if any(h != late for h in callbacks[1:]):
        flags.append('后续合成回调与晚取不同')
    return flags


def distance(a, b):
    require(a.size == b.size, '禁止在异网格间缩放比较')
    r, g, blue, alpha = ImageChops.difference(a, b).split()
    return ImageChops.lighter(ImageChops.lighter(r, g), ImageChops.lighter(blue, alpha))


def count(channel):
    return channel.width * channel.height - channel.histogram()[0]


def regression(old, new, reference):
    before, after = distance(old, reference), distance(new, reference)
    mask = lambda p: p.point(lambda k: 255 if k else 0)
    prior, current = mask(before), mask(after)
    extra = ImageChops.subtract(current, prior)
    return dict(old=count(before), current=count(after), peak=after.getextrema()[1],
                added=count(extra), addedBox=extra.getbbox(), corrected=count(ImageChops.subtract(prior, current)),
                worse=count(ImageChops.subtract(after, before)))


class Pool:
    def __init__(self, path):
        self.path = path
        self.checked = {}

    @lru_cache(maxsize=10)
    def image(self, sha, width):
        require(re.fullmatch('[0-9a-f]{64}', sha), '非法帧名')
        inflater = zlib.decompressobj(-15)
        length = width * width * 9 // 4
        data = inflater.decompress((self.path / (sha + '.raw')).read_bytes(), length + 1)
        require(inflater.eof and not inflater.unused_data and len(data) == length and
                hashlib.sha256(data).hexdigest() == sha, '原始位图长度或摘要不符')
        return Image.frombytes('RGBA', tuple(size(width)), data, 'raw', 'BGRA')

    def verify(self, frame, width, late=False):
        w, h = size(width)
        require(frame['grid'] == {'width': w, 'height': h} and frame['bytes'] == w*h*4 and
                not frame.get('empty', False), '实画尺寸或字节数不符')
        sha = frame['sha']
        if sha not in self.checked:
            self.image(sha, width)
            self.checked[sha] = width
        require(self.checked[sha] == width, '同帧网格不符')
        if late:
            png = frame['png']
            require(re.fullmatch('[0-9a-f]{64}', png), '非法晚帧文件名')
            path = self.path / (png + '.png')
            if png not in self.checked:
                require(digest(path) == png, '晚帧 PNG 摘要不符')
                with Image.open(path) as im:
                    require(im.size == (w, h), '晚帧 PNG 网格不符')
                    self.checked[png] = hashlib.sha256(im.convert('RGBA').tobytes('raw', 'BGRA')).hexdigest()
            require(self.checked[png] == sha, '晚帧 PNG 与实际位图不符')
        return sha

    @lru_cache(maxsize=256)
    def compare(self, old, current, direct, width):
        return regression(*(self.image(h, width) for h in (old, current, direct)))


def load(folder):
    return json.loads(folder.read_text())


def archive(root):
    records = load(root / 'records.json')
    names = ['inputs.json', '*/run.tap', '*/run.exit', '*/*/*/timing.json', '*/*/*/windows-*.jsonl']
    actual = {str(p.relative_to(root)): digest(p) for name in names for p in root.glob(name)}
    require(records == actual, '原始记录缺失、重复或变更')
    info = load(root / 'inputs.json')
    files = info['files']
    require(files['old']['main/index.cjs'] == OLD_MAIN and OLD_RENDERER in files['old'].values(), '基线错版')
    require(files['current'] != files['old'], '重复使用旧版，缺少当前构建')
    require([files[k] for k in ('source', 'image', 'manifest')] == [SOURCE, IMAGE, MANIFEST], '非封存原件')
    expected = {f'{version}-{a}-{b}' for a, b in ROUTES for version in ('old', 'current')} | {'reference'}
    require({p.parent.name for p in root.glob('*/run.tap')} == expected, '路径缺失或增加')
    return info


def sessions(info, folder, version, labels):
    """每一个进程必须有唯一的启动、退出及同号窗口记录。测试采集失败不得算有效样本。"""
    require((folder / 'run.exit').read_text().strip() == '0', '采集器退出异常')
    events = [json.loads(line) for line in (folder / 'run.tap').read_text().splitlines() if line.strip()]
    startup = one(events, '环境')
    require(startup['dist'] == info['paths'][version] and not select(events, '界面异常'), '版本不符或界面异常')
    run = Path(startup['run'])
    require(run.parent.name == folder.name and run.name.startswith('ds-p0-'), '批次路径不符')
    require({p.parent.name for p in folder.glob('ds-p0-*/*/windows-*.jsonl')} == set(labels),
            '窗口事件名单与冷进程名单不一致')
    require(len(list(folder.glob('ds-p0-*/*/windows-*.jsonl'))) == len(labels), '窗口记录缺项或重复')
    if folder.name != 'reference':
        exact(sorted(p.parent.name for p in folder.glob('ds-p0-*/*/timing.json')), sorted(labels), '时序原件')
    starts = select(events, '隔离启动')
    pids = [r['pid'] for r in starts]
    require(len(pids) == len(set(pids)) == len(labels), '进程缺失或重复')
    for kind in ('采样条件', '退出前窗口', '进程退出', '窗口隔离'):
        exact((r['pid'] for r in select(events, kind)), pids, kind)
    for i, (label, item) in enumerate(zip(labels, starts, strict=True)):
        pid = item['pid']
        require(item['entry'] == info['files'][version]['main/index.cjs'], '主入口错版')
        env = select(events, '采样条件')[i]
        require(Path(env['dir']) == run / label == Path(item['real']).parent, '样本与进程归属不符')
        check_environment(env['env'], label.split('-')[0])
        require(select(events, '进程退出')[i] == dict(event='进程退出', pid=pid, code=0, signal=None), '异常退出')
        path = folder / run.name / label
        require(digest(path / 'source.png') == IMAGE, '参照原图变化')
        windows = [json.loads(x) for x in (path / f'windows-{pid}.jsonl').read_text().splitlines()]
        require(len(windows) == select(events, '窗口隔离')[i]['count'], '窗口记录数不符')
        ids = [w['id'] for w in select(windows, 'create')]
        total = 5 if folder.name == 'reference' else (3 if label.endswith('audience') else 2)
        require(len(ids) == len(set(ids)) == total, '缺少窗口或窗口重复')
        for kind in ('creating', 'loaded', 'closed'):
            exact(sorted(w['id'] for w in select(windows, kind)), sorted(ids), '窗口 ' + kind)
        for w in windows:
            require('unexpected' not in w['event'], '出现非预期窗口事件')
            if w['event'] != 'closed':
                safe(w)
        remaining = select(events, '退出前窗口')[i]['windows']
        require(len(remaining) == (1 if folder.name == 'reference' else total), '退出前窗口数不符')
        for w in remaining:
            safe(w)
        yield label, path, env['env'], events, i, total


def schedule(data, start, target, n):
    require(data['subscribed'] is True and not data['errors'] and data['sequence'] == [target, start],
            '未订阅、采集错误或尺寸顺序不符')
    order = ['direct', 'product'] if n == 2 else ['product', 'direct']
    exact(data['order'], order, '窗口顺序')
    events = data['events']
    require(all(r['key'] in ['both', *order] and not r.get('visible') and not r.get('focused')
                and r.get('zoom', 1) == 1 for r in events), '窗口、聚焦或缩放越界')
    exact([e['ms'] for e in events], sorted(e['ms'] for e in events), '取证时间')
    exact(([e['phase'], e['width'], e['height']] for e in select(events, 'change')),
          [['other', *size(target)], ['back', *size(start)]], '改窗')
    for event in ('capture', 'geometry', 'request', 'query'):
        require(len(select(events, event)) == 18, '缺失或重复 ' + event)
    require(len(select(events, 'invalidate')) == 4 and len(select(events, 'set')) == 4, '缺重绘或改窗')
    for phase, width in [('before', start), ('other', target), ('back', start)]:
        batch = [x for x in events if x.get('forPhase', x['phase']) == phase]
        change = one(batch, 'change')['ms'] if phase != 'before' else 0
        sequence = [-1] if phase == 'before' else POINTS
        for event in ['request', 'query']:
            exact((r['key'] for r in select(batch, event)), order * len(sequence), '同相请求顺序')
        for key in order:
            items = [x for x in batch if x['key'] == key]
            queries = plans(select(items, 'query'), sequence)
            ask = plans(select(items, 'request'), sequence)
            shots = plans(select(items, 'capture'), sequence)
            geo = plans(select(items, 'geometry'), sequence)
            if phase != 'before':
                resized = one(items, 'set')
                repaint = one(items, 'invalidate')
                require(resized['size'] == size(width) and repaint['plan'] == 720 and
                        change <= resized['ms'] <= ask[0]['ms'] < ask[175]['ms'] < ask[650]['ms'] <
                        repaint['ms'] < ask[820]['ms'], '改窗、定点采样或重绘顺序异常')
            for t in sequence:
                require(ask[t]['ms'] == shots[t]['issued'] <= shots[t]['ms'] and
                        queries[t]['ms'] <= geo[t]['ms'] and geo[t]['value']['event'] == f'query-{t}',
                        '请求与结果错配')
                require(ask[t]['phase'] == shots[t]['phase'] == queries[t]['phase'] == geo[t]['phase'] == phase,
                        '返回跨越改窗动作')
            yield phase, width, key, shots, geo, select(items, 'composited'), change


class Audit:
    def __init__(self, root, info):
        self.root, self.info, self.pool = root, info, Pool(root / 'bitmap')
        self.flags, self.old_flags, self.totals = Counter(), Counter(), Counter()
        self.frames = {}
        self.variants = defaultdict(set)
        self.environments = set()
        self.rows, self.comparisons = [], []

    def batch(self, folder, version, labels):
        for label, path, env, events, i, total in sessions(self.info, folder, version, labels):
            self.totals['进程'] += 1
            self.totals['窗口'] += total
            self.environments.add(json.dumps({k: v for k, v in env.items() if k != 'color'}, sort_keys=True))
            yield label, path, events, i

    def capture(self, version, start, target):
        folder = self.root / f'{version}-{start}-{target}'
        labels = ['-'.join(map(str, (c, version, start, n, lane))) for c, n, lane in product(COLORS, ROUNDS, LANES)]
        for label, path, events, i in self.batch(folder, version, labels):
            color, _, _, n, lane = label.split('-')
            clones = select(events, '原流克隆')
            require(len(clones) == len(labels) and clones[i]['sha'] == SOURCE and
                    clones[i]['original'] != clones[i]['copy'], '克隆缺失或原流不符')
            require(Path(clones[i]['dst']).parents[2].name == label, '源克隆与用例不符')
            starts = select(events, '起始网格')
            require(len(starts) == len(labels) * 2, '缺首个网格记录')
            pair = starts[2*i:2*i+2]
            exact([(s['label'], s['key']) for s in pair], [(label, 'direct'), (label, 'product')], '首个网格')
            require(len({s['properties']['id'] for s in pair}) == 2, '产品与对照窗口重复')
            for s in pair:
                w = s['properties']
                require(not w['visible'] and not w['focused'] and w['grid'] == size(start), '初始原生窗口异常')
            captures = select(events, '时序取证')
            exact([x['label'] for x in captures], labels, '时序记录')
            record = captures[i]
            data = load(path / 'timing.json')
            stream = data['events']
            require(record['dir'] == select(events, '采样条件')[i]['dir'] and not record['errors'] and record['unsafe'] == 0 and
                    record['entry'] == self.info['files'][version]['main/index.cjs'] and
                    record['count'] == len(stream) and record['requests'] == record['captures'] == 18 and
                    record['frames'] == record['composited'] + 18 and
                    record['composited'] == len(select(stream, 'composited')), '摘要与原帧记录不符')
            renderers = {k: one([e for e in stream if e['key'] == k], 'renderer')['rows']
                         for k in ['product', 'direct']}
            for side, rows in renderers.items():
                queries = [e['value'] for e in stream if e['event'] == 'geometry' and e['key'] == side]
                exact(queries, [r for r in rows if r['event'].startswith('query-')], '渲染端原始几何')
            for phase, width, key, shots, geo, callbacks, change in schedule(data, start, target, int(n)):
                is_direct = key == 'direct'
                rows = renderers[key]
                reasons = []
                if phase == 'before':
                    initial = one(rows, 'start')
                    if not bounds(initial, width, is_direct):
                        reasons.append('初始几何不符')
                    require(initial == next(s['start'] for s in pair if s['key'] == key), '首个几何与载荷记录不符')
                else:
                    resize = [e for e in select(rows, 'resize') if e['viewport'][0] == width]
                    require(len(resize) == 1, '未观察到唯一的目标 resize 事件')
                    for event in ['resize-raf1', 'resize-observer', 'resize-raf2']:
                        received = [e for e in select(rows, event) if e['viewport'][0] == width and e['t'] >= resize[0]['t']]
                        if not received or any(not bounds(r, width, is_direct) for r in received):
                            reasons.append('几何-' + event)
                hashes = {t: self.pool.verify(frame, width, t == 820) for t, frame in shots.items()}
                returned = [self.pool.verify(e, width) for e in callbacks]
                if phase != 'before':
                    reasons.extend(drift(hashes, returned))
                    self.totals['改窗'] += 1
                for t, g in geo.items():
                    if g['size'] != size(width) or shots[t]['size'] != size(width) or not bounds(g['value'], width, is_direct):
                        reasons.append(f'几何-请求{t}')
                if not is_direct and version == 'old':
                    self.old_flags.update(reasons)
                    # 旧版首取异常单独留证。旧版稳定点几何或回调缺证时不能用来计算新增。
                    self.flags.update('旧版参照-' + k for k in reasons if k in
                                      ('初始几何不符', '几何-请求-1', '几何-请求820', '漏合成回调'))
                else:
                    self.flags.update(('裸图-' if is_direct else '产品-') + k for k in reasons)
                identity = (start, target, color, n, lane, phase)
                if is_direct:
                    self.variants[color, width].update(hashes.values())
                require((identity, version, key) not in self.frames, '同相位重复')
                self.frames[identity, version, key] = hashes
                self.totals['请求截图'] += len(hashes)
                self.totals['合成回调'] += len(returned)
                self.rows.append(dict(group=folder.name, label=label, phase=phase, key=key, width=width,
                                      reasons=reasons, shots=hashes, callbacks=returned,
                                      requested={t: round(e['issued']-change, 3) for t, e in shots.items()},
                                      received={t: round(e['ms']-change, 3) for t, e in shots.items()},
                                      callbackMs=[round(e['ms']-change, 3) for e in callbacks]))

    def references(self):
        folder = self.root / 'reference'
        labels = [f'{c}-{n}' for c, n in product(COLORS, ROUNDS)]
        for label, path, events, i in self.batch(folder, 'current', labels):
            color, n = label.split('-')
            modes = ['img-plain', 'img-grid', 'svg-plain', 'svg-grid']
            cases = [e for e in select(events, '独立直显') if e['label'] == label]
            require(len(select(events, '独立直显')) == 24, '缺少独立直显')
            exact([e['mode'] for e in cases], modes[::-1] if n == '2' else modes, '独立直显组')
            priors = defaultdict(set)
            for entry in cases:
                tag, prev = entry['mode'].split('-')
                require(len(entry['steps']) == 4, '独立直显往返缺项')
                for j, item in enumerate([entry['previous'], *entry['steps']]):
                    width = 1920 if j in (2, 4) else 2560
                    require(item['size'] == size(width) and item['zoom'] == 1 and not item['visible']
                            and not item['focused'] and len(item['frames']) == 2, '独立直显窗口或帧数异常')
                    pair = [self.pool.verify(f, width) for f in item['frames']]
                    self.totals['独立直显含前态'] += len(pair)
                    if frames_differ(pair):
                        self.flags['裸图-连续取样不稳'] += 1
                    if not j:
                        priors[prev].update(pair)
                        continue
                    geom = item['geom']
                    require(geom['tag'] == ('image' if tag == 'svg' else 'img') and
                            geom['href'] == 'source.png', '直显原件或类型错配')
                    if not bounds(geom, width, True):
                        self.flags['裸图-独立几何异常'] += 1
                    self.variants[color, width].update(pair)
            require(priors['plain'].isdisjoint(priors['grid']), '两个预绘条件未实际区分')

    def compare(self):
        identities = {identity for identity, _, _ in self.frames}
        require(len(identities) == 108 and len(self.frames) == 432, '跨版本分母不符')
        require(len(self.environments) == 1, '两版或两种裸图的采集设备、运行时、硬件特性不同')
        for key in sorted(identities):
            start, target, color, n, lane, phase = key
            width = target if phase == 'other' else start
            for t in ([-1] if phase == 'before' else POINTS):
                old, old_ref, new, direct = [self.frames[key, v, k][t]
                    for v in ('old', 'current') for k in ('product', 'direct')]
                scores = None
                if old_ref != direct:
                    self.flags['裸图-两版同相位不同'] += 1
                else:
                    scores = self.pool.compare(old, new, direct, width)
                    self.flags.update(regression_flags(scores))
                if new != direct:
                    self.flags['产品-同相直显差异'] += 1
                self.comparisons.append(dict(route=[start, target], color=color, trial=n, lane=lane, phase=phase,
                                             width=width, plan=t, scores=scores))
                if scores is None:
                    # 跨版本裸图不一致仍禁止合并计分。另存本版相对同一窗口组直显的原始差值。
                    local = self.pool.compare(old_ref, new, direct, width)
                    self.comparisons[-1]['sameRun'] = dict(
                        different=local['current'], peak=local['peak'],
                        referenceDelta=local['old'], referencePeak=self.pool.compare(new, old_ref, direct, width)['peak'])
        for values in self.variants.values():
            if frames_differ(values):
                self.flags['裸图-同色同网格不唯一'] += 1
        require(len(self.comparisons) == 324 and self.totals['进程'] == 78 and
                self.totals['改窗'] == 288 and self.totals['请求截图'] == 1296 and
                self.totals['独立直显含前态'] == 240, '总覆盖不完整')


def regression_flags(scores):
    flags = []
    if scores['added']:
        flags.append('旧版正确而本版新增')
    if scores['worse']:
        flags.append('相对旧版峰差变大')
    return flags


def controls(audit):
    """对照先有阳性证明，再分别破坏覆盖、时序、像素和隔离。错误类型必须命中指定分支。"""
    import copy
    path, = (audit.root / 'current-1920-2560').glob('ds-p0-*/native-current-1920-1-audience/timing.json')
    data = load(path)
    good = list(schedule(data, 1920, 2560, 1))
    require(len(good) == 6, '有效采集被拒')
    blocked = []

    def reject(name, action, marker):
        try:
            action()
        except ValueError as exc:
            require(marker in str(exc), f'{name} 被无关检查拦截')
            blocked.append(name)
        else:
            raise ValueError(name + ' 漏检')

    def mutate(name, marker, edit):
        sample = copy.deepcopy(data)
        edit(sample)
        reject(name, lambda: list(schedule(sample, 1920, 2560, 1)), marker)

    mutate('缺方向', '尺寸顺序', lambda s: s['sequence'].pop())
    mutate('关闭订阅', '未订阅', lambda s: s.update(subscribed=False))
    mutate('丢截图', '重复 capture', lambda s: s['events'].remove(select(s['events'], 'capture')[-1]))
    mutate('同数量重号', '采样时点', lambda s: select(s['events'], 'capture')[-1].update(plan=650))
    mutate('漏重绘', '缺重绘', lambda s: s['events'].remove(select(s['events'], 'invalidate')[-1]))
    mutate('误取焦点', '聚焦', lambda s: s['events'][0].update(focused=True))
    mutate('同网格变缩放', '缩放', lambda s: s['events'][0].update(zoom=1.25))
    mutate('请求错配', '请求与结果', lambda s: select(s['events'], 'capture')[0].update(issued=-1))
    reject('缺轮次', lambda: exact([1, 2], ROUNDS, '轮次'), '轮次')
    reject('重复入口', lambda: exact(['offline', 'offline'], LANES, '入口'), '入口')
    reject('解除静音', lambda: safe(dict(visible=False, focused=False, muted=False)), '窗口隔离')
    row = good[0]
    geom = copy.deepcopy(row[4][-1]['value'])
    require(bounds(geom, 1920), '初始几何阳性不符')
    geom['image']['x'] += 1
    require(not bounds(geom, 1920), '几何偏移漏检')
    blocked.append('原点偏移')
    frame = row[3][-1]
    require(audit.pool.verify(frame, 1920) == frame['sha'], '有效帧误报')
    reject('缩图冒充', lambda: audit.pool.verify(frame, 2560), '尺寸')
    reject('少一个字节', lambda: audit.pool.verify(dict(frame, bytes=frame['bytes']-1), 1920), '字节')
    a = audit.pool.image(frame['sha'], 1920)
    b = a.copy()
    pt = (a.width//2, a.height//2)
    r, g, blue, alpha = b.getpixel(pt)
    b.putpixel(pt, (r, g ^ 1, blue, alpha))
    x, y = frame['sha'], hashlib.sha256(b.tobytes('raw', 'BGRA')).hexdigest()
    same = dict.fromkeys(POINTS, x)
    require(not drift(same, [x, x]) and not frames_differ([x, x]) and not regression_flags(regression(a, a, a)),
            '同图负控误报')
    for name, plan, callbacks in [('首取与晚取不同', 0, [x]), ('中取或重绘前后不同', 175, [x]),
                                  ('漏合成回调', None, []), ('首个合成回调与晚取不同', None, [y, x]),
                                  ('后续合成回调与晚取不同', None, [x, y])]:
        changed = same.copy()
        if plan is not None:
            changed[plan] = y
        require(drift(changed, callbacks) == [name], name + ' 漏检')
        blocked.append(name)
    require(frames_differ([x, y, x]), '裸图自身差异漏检')
    blocked.append('裸图变一像素')
    old = a.copy()
    for k in (0, 1):
        r, g, blue, alpha = old.getpixel((k, 0))
        old.putpixel((k, 0), (r ^ 1, g, blue, alpha))
    result = regression(old, b, a)
    require(result['added'] == result['worse'] == result['peak'] == 1 and result['corrected'] == 2 and
            '旧版正确而本版新增' in regression_flags(result), '总体改善掩盖新增点')
    blocked.append('恢复两点仍新增一点')
    return blocked


def evaluate(root):
    info = archive(root)
    audit = Audit(root, info)
    for start, target in ROUTES:
        for version in ('old', 'current'):
            audit.capture(version, start, target)
    audit.references()
    audit.compare()
    return audit


def result(audit, root):
    blocked = controls(audit)
    variants = {f'{c}-{w}': sorted(v) for (c, w), v in sorted(audit.variants.items())}
    return dict(status='blocked' if audit.flags else 'pass', head=audit.info['head'], flags=audit.flags,
                unpaired=sum(r['scores'] is None for r in audit.comparisons),
                checker=digest(Path(__file__)), runtime=json.loads(next(iter(audit.environments))),
                baseline=audit.old_flags, counts=audit.totals, controls=blocked, variants=variants,
                records=digest(root / 'records.json'), phases=audit.rows, comparisons=audit.comparisons)


def main(args):
    ready = preflight()
    if args == ['--preflight']:
        print(json.dumps(ready, ensure_ascii=False))
        return 0
    require(len(args) == 1, '请给出采集目录或 --preflight')
    try:
        root = Path(args[0]).resolve(strict=True)
        audit = evaluate(root)
    except (OSError, KeyError, TypeError, IndexError, ValueError, zlib.error) as error:
        print(json.dumps(dict(status='invalid', error=f'{type(error).__name__}: {error}'), ensure_ascii=False))
        return 2
    print(json.dumps(result(audit, root), ensure_ascii=False, separators=(',', ':')))
    return int(bool(audit.flags))


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as error:
        print(json.dumps(dict(status='tool_error', error=f'{type(error).__name__}: {error}'), ensure_ascii=False))
        sys.exit(3)
