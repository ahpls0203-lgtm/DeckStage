"""复核八路同场采样。按实物位置和观察顺序定输入，逐量子保留并独立比较。"""
from pathlib import Path
from hashlib import sha256
import sys
import json

stage, = Path(sys.argv[1]).glob('ds-p0-*/stage')
cal, = Path(sys.argv[2]).glob('ds-p0-*/direct-gain-1')
assert (stage.parent/'voice.mp4').read_bytes() == (cal/'voice.mp4').read_bytes()


def channel(folder, n, i):
    info = json.loads((folder/'meter.json').read_bytes())
    raw = (folder/'received.f32').read_bytes()
    clock = info['clock']
    assert info['rate'] == 48000 and len(raw) == len(clock)*n*512
    start, = [r['frame'] for r in info['events'] if r['kind'] == 'start']
    assert all(a[0]+128 == b[0] or b[0] < start for a, b in zip(clock, clock[1:]))
    assert [e['kind'] for e in info['events'] if e['kind'] in ('attach','call','play','playing','ended')
            and e['input'] == i] == ['attach','call','play','playing','ended']
    chunks = [raw[j:j+512] for j in range(i*512, len(raw), n*512)]
    active = [j for j,c in enumerate(chunks) if c != bytes(512)]
    assert sum(row[2+i] == 128 for row in clock) >= 1128
    result = b''.join(chunks[active[0]:active[-1]+1]) if active else b''
    print(folder.name, i, '总量子', len(chunks), '有声点', len(result)//4, sha256(result).hexdigest())
    return result


gain, full = [channel(cal, 2, i) for i in range(2)]
assert len(gain) == len(full) == 144384*4 and gain != full
expected = [b'', full, full, full, gain, full, b'', full]
observed = [channel(stage, 8, i) for i in range(8)]
assert observed == expected
assert observed[0:2]+observed[4:6]+observed[2:4]+observed[6:8] != expected
print('主页面、A 第一页、B 窗和 A 第二页的八路实收一致，交换两窗反控命中')
