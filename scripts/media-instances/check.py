"""分开核对槽、实际元素、调用、工作线程与原始时钟。任何缺证、额外输出或非零退出均阻断。"""
from array import array
from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import sys
from zipfile import ZipFile
from xml.etree import ElementTree as ET

LANES = ('preview', 'show', 'bundle')
MODES = ('muted', 'gain', 'zero', 'group', 'reverse')
IDS = ('11', '12')


def require(value, message):
    if not value:
        raise ValueError(message)


def load(path):
    return json.loads(path.read_bytes())


def sha(raw):
    return sha256(raw).hexdigest()


def validate_frames(clock, start, end, events, raw):
    require(len(clock) >= 2 and len(raw) == len(clock)*1024, '未收齐完整量子')
    require(clock[0][0] < start < end <= clock[-1][0]+128, '触发或结束缺少工作线程时钟')
    gaps = []
    for j, (a, b) in enumerate(zip(clock, clock[1:]), 1):
        ordered = a[1] <= b[1] and a[0] < b[0]
        if not ordered or a[0]+128 != b[0]:
            pair = f'clock[{j-1}]={a} clock[{j}]={b}'
            require(ordered, f'量子接收或处理顺序异常 {pair}')
            require(b[0] < start, f'触发后处理时钟不连续 {pair}')
            gaps.append([a[0]+128, b[0]])
    for i, k in enumerate(IDS):
        bound, = [e['frame'] for e in events if e.get('id') == k and e['kind'] == 'attach']
        done = [e['frame'] for e in events if e.get('id') == k and e['kind'] == 'ended']
        if done:
            require(any(t > bound and t < done[-1] and (x, y)[i] == 128 for t, _, x, y in clock), '没有已接入的输入')
            require(done[-1] < end, '结束时钟未覆盖')
    return gaps


def span(raw, index):
    # 仅定位首末非零量子。之前、之后均须逐字节全零，中间零量子保留原位。
    ch = b''.join(raw[k:k+512] for k in range(index*512, len(raw), 1024))
    chunks = [j for j in range(0, len(ch), 512) if ch[j:j+512] != bytes(512)]
    if not chunks:
        return b'', None
    first, last = chunks[0], chunks[-1]+512
    return ch[first:last], [first//4, last//4]


def problem(expected, got, controls):
    wanted = 0 if expected['muted'] else expected['volume']
    if controls[wanted] == got:
        return None
    if wanted == 0:
        return '漏静音' if expected['muted'] else '零音量出声'
    if not got:
        return '误静音'
    if got == controls[1] and wanted == .3:
        return '三成变原幅'
    return '整段波形不符'


def retain_clock(folder, payload, pcm_sha):
    # 仅受管采集保留首例。离线重算和故意注入的反例不写盘。
    if os.getenv('DS_STORAGE_DAILY') != '1':
        return
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'fidelity'))
    from clone import clone, held, inside, live_root
    root = live_root()
    require(folder.match('instances-*/meter-[123]/ds-p0-*/*') and folder.parents[3] == root, '采样场次越界')
    target = root/'failure-sample'
    if target.exists():
        with held(target/'meter.json'), held(target/'received.f32'):
            return
    meter, pcm = inside(root, folder/'meter.json'), inside(root, folder/'received.f32')
    with held(meter), held(pcm):
        target.mkdir(mode=0o700)
        clone(meter, target/meter.name, sha(payload))
        clone(pcm, target/pcm.name, pcm_sha)


def load_measurement(folder):
    payload = (folder/'meter.json').read_bytes()
    m = json.loads(payload)
    raw = (folder/'received.f32').read_bytes()
    require(sha(raw) == m['sha'] and m['rate'] == 48000, '音轨摘要或采样率变化')
    start, = [e['frame'] for e in m['events'] if e['kind'] == 'start']
    try:
        m['preGaps'] = validate_frames(m['clock'], start, m['stop']['frame'], m['events'], raw)
    except ValueError as exc:
        detail = f"{folder.name} {exc} 触发帧={start} 结束帧={m['stop']['frame']} PCM={m['sha']}"
        try:
            retain_clock(folder, payload, m['sha'])
        except (OSError, ValueError, KeyError, AssertionError) as err:
            detail += f' 留样失败 {err}'
        raise ValueError(detail) from exc
    if m['preGaps']:
        retain_clock(folder, payload, m['sha'])
    return m, [span(raw, i) for i in range(2)]


def read_truth(folder, info, voice):
    file = folder/('sound.pptx.disconnected' if info['lane'] == 'bundle' else 'sound.pptx')
    require(sha(file.read_bytes()) == info['source'], '自建源稿变更')
    with ZipFile(file) as z:
        require(z.read('ppt/media/video1.mp4') == voice, '原流变化')
        root = ET.fromstring(z.read('ppt/slides/slide1.xml'))
        rels = {r.get('Id'): r.get('Target') for r in ET.fromstring(z.read('ppt/slides/_rels/slide1.xml.rels'))}
        objects = []
        for pic in root.iterfind('.//{*}pic'):
            v = pic.find('.//{*}videoFile')
            if v is not None:
                rid, = v.attrib.values()
                require(rels[rid] == '../media/video1.mp4', '媒体关系变化')
                objects.append([pic.find('.//{*}cNvPr').get('id'), rid])
        require(objects == info['truth']['objects'] and sorted(i for i, _ in objects) == list(IDS), '源图元缺失')
        expected = {n.find('.//{*}spTgt').get('spid'): dict(muted=n.get('mute') == '1',
                    volume=int(n.get('vol')) / 100000) for n in root.iterfind('.//{*}cMediaNode')}
    require(expected == info['truth']['settings'] and sorted(expected) == list(IDS), 'XML 原始设置不符')
    return expected


def binding(slots, expected):
    return (len(slots) == 2 and len({s['slotId'] for s in slots}) == 2 and
            len({s['assetId'] for s in slots}) == 1 and
            {s.get('objectId'): dict(muted=s['muted'], volume=s['volume']) for s in slots} == expected)


def check_play(events, final, expected, slot):
    kinds = [e['kind'] for e in events]
    if any(kinds.count(k) != 1 for k in ['attach', 'call', 'play', 'playing', 'ended']):
        return '调用或播放事件不完整'
    call = next(e for e in events if e['kind'] == 'call')
    if not call['wired'] or kinds.index('attach') >= kinds.index('call') or kinds.index('call') >= kinds.index('play'):
        return '漏首播'
    if not final['ended'] or final.get('error') or 'error' in kinds or not final['poster']:
        return '解码、海报或结束异常'
    for e in [*events[kinds.index('call'):], final]:
        if e['muted'] != expected['muted'] or e['volume'] != expected['volume']:
            return '实例设置被替换'
        if e.get('slot') != slot or not slot:
            return '错绑实例'
    return None


def controls(ref, m, raw):
    muted, gain, full = dict(muted=True, volume=.3), dict(muted=False, volume=.3), dict(muted=False, volume=1)
    for i, expect in [(0, muted), (.3, gain), (1, full)]:
        require(problem(expect, ref[i], ref) is None, '对照误报')
    blocked = []
    for name, exp, wave in [('漏静音', muted, ref[1]), ('误静音', full, b''), ('三成变原幅', gain, ref[1]),
                            ('零音量出声', dict(muted=False, volume=0), ref[.3]),
                            ('整段波形不符', full, ref[1][:-4])]:
        require(problem(exp, wave, ref) == name, name+' 漏检')
        blocked.append(name)
    events = [dict(e, slot='A') for e in m['events'] if e.get('id') == '11']
    final = dict(m['final'][0], slot='A', poster='对照')
    require(check_play(events, final, gain, 'A') is None, '播放对照异常')
    for flag, rows, last in [('错绑实例', events, dict(final, slot='B')),
                              ('实例设置被替换', events, dict(final, muted=True)),
                              ('调用或播放事件不完整', [r for r in events if r['kind'] != 'play'], final)]:
        require(check_play(rows, last, gain, 'A') == flag, flag+' 漏检')
        blocked.append(flag)
    k = len(m['clock'])//2
    for label, clock in [('少量子', m['clock'][:k]+m['clock'][k+1:]),
                         ('重复量子', m['clock'][:k]+m['clock'][k-1:]), ('空集', [])]:
        try:
            validate_frames(clock, next(e['frame'] for e in m['events'] if e['kind'] == 'start'),
                            m['stop']['frame'], m['events'], bytes(len(clock)*1024))
        except ValueError:
            blocked.append(label)
        else:
            raise ValueError(label+' 漏检')
    return blocked


def check(folder):
    run, = folder.glob('ds-p0-*')
    require((folder/'run.exit').read_text().strip() == '0', '采集失败')
    logs = [json.loads(line) for line in (folder/'run.tap').read_text().splitlines()]
    records = {e['name']: e for e in logs if e['event'] == '实收'}
    names = ['direct-gain-1', *(f'{lane}-{mode}-1' for lane in LANES for mode in MODES)]
    require(list(records) == names and len([e for e in logs if e['event'] == '实收']) == len(names)
            and logs[-1]['event'] == '实收结束', '缺组或重复')
    starts = [e for e in logs if e['event'] == '隔离启动']
    ends = [e for e in logs if e['event'] == '进程退出']
    require(len(starts) == len(ends) == len(names) and len({s['entry'] for s in starts}) == 1, '构建或启动次数不符')
    for name, a, b in zip(names, starts, ends):
        require(Path(a['real']).parent.name == name and a['pid'] == b['pid'] and b['code'] == 0 and not b['signal'],
                '进程归属或退出异常')
        windows = [json.loads(line) for line in (run/name/f"windows-{a['pid']}.jsonl").read_text().splitlines()]
        created = [w['id'] for w in windows if w['event'] == 'creating']
        require(created and sorted(created) == sorted(w['id'] for w in windows if w['event'] == 'closed') and
                all(w['event'] == 'closed' or (w['muted'] and not w['visible'] and not w['focused'])
                    for w in windows) and records[name]['safe'], '窗口未隔离')
    direct = run/names[0]
    voice = (run/'voice.mp4').read_bytes()
    m, ((third, _), (full, _)) = load_measurement(direct)
    gain = array('f', [.3])[0]
    require(len(full) == 144384*4 and array('f', [x*gain for x in array('f', full)]).tobytes() == third and
            all(x != 0 for x in array('f', full)), '独立原幅或 0.3 增益对照异常')
    refs = {0: b'', .3: third, 1: full}
    negative = controls(refs, m, (direct/'received.f32').read_bytes())
    gaps = {names[0]: m['preGaps']}
    counts, rows = Counter(), []
    for name in names[1:]:
        root = run/name
        info = load(root/'input.json')
        require(name == info['name'] and info['mode'] == info['truth']['case'], '夹具名不符')
        expected = read_truth(root, info, voice)
        slots = info['slots']
        if not binding(slots, expected):
            counts['导入分槽或设置不符'] += 1
        if info['lane'] != 'preview' and load(root/'loaded.json') != slots:
            counts['冷开变更'] += 1
        if info['lane'] == 'bundle' and (info['published'] != slots or (root/'sound.pptx').exists()):
            counts['离线移位或分槽不符'] += 1
        meter, received = load_measurement(root)
        require(meter['sha'] == records[name]['sha'], '原始日志与测量不符')
        gaps[name] = meter['preGaps']
        for i, obj in enumerate(IDS):
            events = [e for e in meter['events'] if e.get('id') == obj]
            slot = next((s['slotId'] for s in slots if s.get('objectId') == obj), None)
            play = check_play(events, meter['final'][i], expected[obj], slot)
            actual, location = received[i]
            audio = problem(expected[obj], actual, refs)
            if play:
                counts[play] += 1
            if audio:
                counts[audio] += 1
            rows.append(dict(name=name, objectId=obj, requested=expected[obj], slot=slot, play=play, audio=audio,
                             span=location, samples=len(actual)//4, hash=sha(actual)))
    return dict(status='blocked' if counts else 'pass', entry=starts[0]['entry'], flags=counts, controls=negative,
                preTriggerGaps={k: v for k, v in gaps.items() if v}, reference={k: sha(v) for k,v in refs.items()},
                rows=rows)


if __name__ == '__main__':
    try:
        report = check(Path(sys.argv[1]))
    except (OSError, KeyError, ValueError, TypeError, IndexError) as exc:
        print(json.dumps(dict(status='invalid', message=str(exc)), ensure_ascii=False))
        sys.exit(2)
    print(json.dumps(report, ensure_ascii=False))
    sys.exit(int(bool(report['flags'])))
