"""逐路回读原始量子、独立时钟、视频提交与合成区域。无法判读的帧保留原编号。"""
import array
import hashlib
import json
import math
import zlib
from pathlib import Path
from zipfile import ZipFile

# 工作线程按 48 kHz 采样。暂停管线与用户发出命令的时差另记，不能抵销后续串音。
TAIL_SAMPLES = 48000 * 30 // 1000
SEEK_SAMPLES = 48000 * 50 // 1000

def tail_ok(end, pause):
    return end is None or end-pause <= TAIL_SAMPLES

def seek_ok(position, target):
    return abs(position-target) <= SEEK_SAMPLES

def require(condition, message):
    if not condition:
        raise ValueError(message)

def load(p):
    return json.loads(Path(p).read_bytes())

def sha(b):
    return hashlib.sha256(b).hexdigest()

def select(events, kind, i=None):
    return [e for e in events if e['kind']==kind and (i is None or e.get('i',e.get('input'))==i)]

def single(events,kind):
    item,=select(events,kind)
    return item

def marks_between(report,name):
    marks=report['marks']
    k=marks.index(single(marks,name))
    return next(e for e in marks[k+1:] if e['kind']=='click')

def audio(folder,report):
    m=load(folder/'meter.json')
    pcm=(folder/'received.f32').read_bytes()
    require(sha(pcm)==m['sha'] and m['rate']==48000,'实收字节或采样率')
    clock=m['clock']
    n=len(clock[0])-2
    require(n in (2,8) and len(pcm)==len(clock)*512*n,'量子长度')
    start=single(m['events'],'start')['frame']
    stop=m['stop']['frame']
    require(clock[0][0]<start<stop<=clock[-1][0]+128,'未覆盖动作')
    gaps=[]
    for a,b in zip(clock,clock[1:]):
        require(a[1]<=b[1] and a[0]<b[0],'工作线程或接收时钟逆序')
        if b[0]!=a[0]+128:
            require(b[0]<start,'动作后量子时钟不连续')
            gaps.append([a[0]+128,b[0]])
    require(all(len(c)==n+2 and all(x in (0,128) for x in c[2:]) for c in clock),'量子通道')
    channels=[]
    for i in range(n):
        w=b''.join(pcm[k:k+512] for k in range(i*512,len(pcm),n*512))
        intervals=[]
        for j,c in enumerate(clock):
            chunk=w[j*512:(j+1)*512]
            if chunk==bytes(512):
                continue
            require(c[i+2]==128 and all(map(math.isfinite,array.array('f',chunk))),'未接入或非法采样')
            if not intervals or intervals[-1][1]!=c[0]:
                intervals.append([c[0],c[0]+128,j,j+1])
            else:
                intervals[-1][1]=c[0]+128
                intervals[-1][3]=j+1
        channels.append([(a,b,w[j*512:k*512])for a,b,j,k in intervals])
    report.update(tracks=[[[a,b,sha(w)]for a,b,w in ch]for ch in channels],gaps=gaps,
                  quanta=len(clock),bounds=[clock[0][0],start,stop,clock[-1][0]+128],
                  calls=[e for e in m['events']if e['kind']=='call'],events=m['events'],final=m['final'])
    return channels

def signature(folder,frame):
    r=frame['rect']
    w,h=r['width'],r['height']
    b=zlib.decompress((folder/(frame['hash']+'.raw')).read_bytes(),-15)
    require(sha(b)==frame['hash'] and len(b)==w*h*4,'画面字节不一致')
    # 两道九列各读 3×3 原像素，绝不取最近色。中间一列为双色海报边界。
    def color(x,y):
        offs=[4*((int(y*h)+dy)*w+int(x*w)+dx)for dy in (-1,0,1) for dx in (-1,0,1)]
        colors={b[k:k+4]for k in offs}
        return colors.pop() if len(colors)==1 else None
    return [color((j+.5)/9,t)for t in (.31,.55)for j in range(9)]

WHITE=bytes.fromhex('ffffffff')
BLACK=bytes.fromhex('000000ff')

def same_color(a,b):
    return a is not None and b is not None and all(abs(x-y)<=1 for x,y in zip(a,b))

def decode(sig,poster):
    if all(same_color(c,BLACK) for c in sig):
        return 'empty'
    if all(same_color(sig[j],poster[j]) for j in range(18) if j%9!=4):
        return 'poster'
    bits=[1 if same_color(c,WHITE) else 0 if same_color(c,BLACK) else None for c in sig]
    if bits[:9]==bits[9:] and bits[0]==1 and bits[8]==0 and None not in bits:
        code=sum(1<<j for j,v in enumerate(bits[1:8]) if v==1)
        if code<90:
            return code
    return '?'

def image(folder,v,poster,report):
    captures=v['captures']
    grid=v['view']
    require(grid[2]==1 and grid[:2]==v['state'][3:] and v['state'][:3]==[False,False,True],'窗口状态或网格')
    decoded={}
    samples=[]
    for j,c in enumerate(captures):
        require(c['id']==j and c['size']==dict(width=grid[0],height=grid[1]),'截图顺序或网格')
        row=[]
        for i,f in enumerate(c['frames']):
            require(i==f['i'],'区域乱序')
            if f['hash'] not in decoded:
                decoded[f['hash']]=signature(folder,f)
            row.append(decode(decoded[f['hash']],poster))
        samples.append([j,c['at']-v['origin'],c['type'],*row])
    clocks=[[max(y-z for x,y,z in v[k]),min(y-x for x,y,z in v[k])]for k in ('initial','final')]
    # 记录进程间时间差的区间，实际动作顺序以渲染进程时标和本路采样时钟为准。
    report.update(samples=samples,clockOffsets=clocks,grid=grid,uncertain=[s[0]for s in samples if '?'in s[3:]])
    require(samples and all(a[1]<=b[1] for a,b in zip(samples,samples[1:])),'缺少合成或时钟逆序')
    require(all(a<=b for a,b in clocks),'跨进程同步无交集')
    submits=[]
    for f in v['frames']:
        n=round(f['media']*30)
        require(n in range(90) and round(f['media']*1e6)==round(n*1e6/30),'非源帧提交')
        submits.append([f['i'],f['ms'],f['sample'],n,f.get('pts'),f['count']])
    report.update(submits=submits,ptsDisagreement=[j for j,s in enumerate(submits) if s[4]!=round(s[3]*1e6/30)])
    # 保留首个冲突前后各路的原始提交和显示时标，仍按每个冲突逐条阻断。
    if report['ptsDisagreement']:
        j = report['ptsDisagreement'][0]
        report['firstConflict'] = v['frames'][max(0, j-6):j+7]
    return decoded

def collect(folder,cal=None):
    info=load(folder/'input.json')
    src=folder/('playback.pptx.disconnected' if info['lane']=='offline' else 'playback.pptx')
    require(sha(src.read_bytes())==info['source'],'稿件变化')
    with ZipFile(src) as z:
        require(z.read('ppt/media/video1.mp4')==(folder.parent/'voice.mp4').read_bytes(),'媒体字节变化')
        require(sha(z.read('ppt/media/image1.png'))==info['xml']['poster'],'海报变化')
    v=load(folder/'visual.json')
    r=dict(name=folder.name,input=info,marks=v['marks'])
    ch=audio(folder,r)
    if cal is None:
        poster=signature(folder,v['captures'][0]['frames'][0])
    else:
        poster=cal['poster']
    decoded=image(folder,v,poster,r)
    if cal is None:
        require(poster[0] and poster[8] and poster[0]!=poster[8] and all(len(set(c[:3]))>1 for c in (poster[0],poster[8])),'海报不可辨')
        require([s[3:] for s in r['samples']]==[[x,x]for x in ['poster','poster',0,1,45,89,'empty']],'海报、空屏、帧码校准')
        require(all(len(c)==1 for c in ch) and ch[0][0][2]==ch[1][0][2],'校准两路不一致')
        ref=ch[0][0][2]
        require(len(ref)==144384*4 and all(array.array('f',ref)) and sha(ref)=='473aba70a6323c4ae19058ed6176d7beb737fd688fc9a514a7c2caf57c33336b','完整基准或尾声不一致')
        return r,dict(poster=poster,ref=ref,frames=v['captures'][0]['frames'])
    r['geometry']=[f['rect']for f in cal['frames']]
    r['still']={c['type']:[f['hash']==a['hash']for f,a in zip(c['frames'],cal['frames'])]for c in v['captures']if c['type']!='frame'}
    return r,ch
