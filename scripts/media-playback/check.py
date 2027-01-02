"""失败、缺测和采集错误分列。只读输入目录，报告写给调用方。"""
import argparse
import copy
import sys
import wave
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from proof import array, collect, json, load, marks_between, require, select, single, sha, tail_ok, seek_ok

BASIC=['bare','owner','native','group','cross','audio','delayed-trigger','independent']
COMMON=BASIC+['pause','early','toggle','late','chain','manual','closed','reopen','policy','held','ended','multi','stop','sequence','takeover']
RECOVERY=['restored','chain-restore','restore-trigger']
EXTRA=['pen',*RECOVERY]

def judge(r,ch,cal,wav=None):
    errors=[]
    def test(ok,label):
        if not ok and label not in errors:
            errors.append(label)
    inp=r['input']
    mode=inp['mode']
    ref=cal['ref']
    marks=r['marks']
    ev=r['events']
    attach=select(ev,'attach')
    mapping=([2,3,6,7]if mode=='reopen'else list(range(len(ch))))
    test(sorted(a['input']for a in attach)==mapping,'接入漏路或重复')
    test(not select(ev,'error'),'媒体错误')
    test(all(e.get('wired') and e.get('input')in mapping for e in r['calls']),'未接入播放')
    test(all(e.get('trusted')for e in select(marks,'click')),'不可信点击')
    test(not r['ptsDisagreement'],'提交与解码帧时码冲突')
    def click(name,i=None):
        e=marks_between(r,name)
        if i is not None:
            test(e.get('i')==i and e.get('object')==str(11+i%2),'错指针目标')
        test(e['trusted'],'不可信点击')
        return e
    def still(name,i):
        row,=[s for s in r['samples'] if s[2]==name]
        return row[3+i]
    def count(i,n):
        calls=select(ev,'call',i)
        test(len(calls)==n,f'{i}路调用次数')
        test(len(select(ev,'play',i))==n and len(select(ev,'playing',i))==n,f'{i}路播放事件')
        test(len(ch[i])==n,f'{i}路音轨次数')
        for a in calls:
            slot=inp['slots'][i%2]
            test(a.get('slot')==slot['slotId'] and a.get('id')==str(11+i%2) and a.get('key','').endswith(':'+inp['scene']+':'+slot['slotId']),'错实例')
            test(not a['muted'] and a['volume']==1,'声音被改')
    def motion(i,j=None,first=0):
        j=i if j is None else j
        frames=[s[3]for s in r['submits'] if s[0]==i]
        samples=[s[j+3] for s in r['samples'] if len(s)>j+3 and type(s[j+3])==int]
        if mode=='multi'and j in (2,3):
            samples=[s[j+3]for s in r['samples']if len(s)>j+3 and s[1]>=single(marks,'switched-request')['ms'] and type(s[j+3])==int]
        if mode=='reopen':
            samples=[s[j+3]for s in r['samples']if s[1]>=single(marks,'reopen')['ms'] and type(s[j+3])==int]
        r.setdefault('motion',{})[i]=dict(submitted=frames,composite=samples,
            unseenSubmit=sorted(set(range(first,90))-set(frames)),unseenComposite=sorted(set(range(first,90))-set(samples)))
        test(bool(frames) and max(frames)==89 and len(set(frames))>1,f'{i}路缺提交运动')
        test(bool(samples) and samples[-1]==89 and len(set(samples))>1,f'{i}路缺合成运动')
        test(still('last',j)==89,f'{i}路末帧')
        if first==0 and mode!='stop':
            test(frames==sorted(frames),f'{i}路时码倒退')
            test(samples==sorted(samples),f'{i}路合成倒退')
    def full(i,n=1,j=None):
        count(i,n)
        test(len(select(ev,'ended',i))==1 and r['final'][i]['ended'],f'{i}路未自然结束')
        raw=b''.join(w for _,_,w in ch[i])
        if mode=='audio':
            got=array.array('f',raw)
            test(len(got)==len(wav) and all(round(x*(32768 if x<0 else 32767))==y for x,y in zip(got,wav)),'WAV 采样失配')
        else:
            # 只按已预期的用户/策略中断分段，任何额外零量子或头尾偏差都拦截。
            test(raw==ref,f'{i}路样本或尾声失配')
            motion(i,j)
    def silent(i):
        count(i,0)
        test(not any(s[3]>0 for s in r['submits']if s[0]==i),f'{i}路误动')
    def after(i,event,k=0):
        calls=select(ev,'call',i)
        test(len(calls)>k and calls[k]['ms']>=event['ms'],f'{i}路未按动作启动')
        test(len(ch[i])>k and ch[i][k][0]>=event['sample'],f'{i}路早响或无声')
        if len(ch[i])>k:
            submitted=[s for s in r['submits']if s[0]==i and s[1]>=event['ms'] and s[3]>0]
            r.setdefault('latency',[]).append(dict(i=i,kind='start',action=event['sample'],first=ch[i][k][0],
                delta=ch[i][k][0]-event['sample'],ms=event['ms'],firstMotion=submitted[:1]))
        if k==0 and mode not in RECOVERY:
            test(not any(s[3]>0 and s[1]<event['ms'] for s in r['submits']if s[0]==i),'提前运动')
    def stop(i,event,retired=False):
        pauses=[e for e in select(marks,'pause-call',i)if e['ms']>=event['ms']]
        test(bool(pauses),f'{i}路未停')
        end=ch[i][0][1] if ch[i] else None
        next_call=next((e['ms']for e in select(ev,'call',i)if e['ms']>event['ms']),marks[-1]['ms'])
        submits=[s for s in r['submits']if s[0]==i and event['ms']<=s[1]<next_call]
        last=next((s[3]for s in reversed(r['submits'])if s[0]==i and s[1]<event['ms']),None)
        receipt=dict(i=i,kind='stop',action=event['sample'],ms=event['ms'],lastExclusive=end,previousFrame=last,
                     afterAction=submits,delta=None if end is None else end-event['sample'])
        # 保留动作前后全部合成记录编号。退场中无法区分前后层时，不将相同位置的新图元判给旧页。
        j=i%2 if mode=='reopen'else i
        end_ms=min([e['ms']for e in select(marks,'emptied',i)]+[next_call])
        region=[(k,at,row[j])for k,at,_,*row in r['samples'] if j<len(row)and at<=end_ms]
        receipt['beforeImage']=[x for x in region if x[1]<event['ms']][-1:]
        receipt['untilRelease']=[x for x in region if x[1]>=event['ms']]
        if retired:
            receipt['sharedArea']=mode=='multi'
        r.setdefault('latency',[]).append(receipt)
        if pauses:
            receipt.update(pauseCall=pauses[0]['sample'],pauseMs=pauses[0]['ms']-event['ms'])
            test(tail_ok(end,pauses[0]['sample']),f'{i}路暂停后残音')
            for name in ('pause-invoke','pause-return','pause'):
                point=next((e for e in select(marks,name,i)if e['ms']>=pauses[0]['ms']),None)
                if point:
                    receipt[name]=point['sample']
                    test(tail_ok(end,point['sample']),f'{i}路{name}后残音')
        if retired:
            gone=select(marks,'emptied',i)
            test(len(gone)==1 and not marks[-1]['states'][i]['connected'],f'{i}路未清理')
            test(not any(e['ms']>event['ms'] for e in select(ev,'call',i)),f'{i}路退出后又启动')
            if gone:
                receipt['empty']=gone[0]['sample']
                test(tail_ok(end,gone[0]['sample']),f'{i}路清理后残音')
    if mode in BASIC+['pen']:
        t=0 if mode in ('group','cross') else 1
        draw=mode=='pen'
        if draw:
            test(click('draw')['tag']=='CANVAS','误抢画笔')
        e=click('activate',None if mode=='audio' else (1 if mode=='cross'else t))
        test(len([a for a in select(marks,'click')if a.get('object')])==1,'图元重复点击')
        if mode=='audio':
            test(e.get('object')=='12' and e['tag']=='IMG','音频图标错绑')
        if not draw:
            test(still('before',t)=='poster','未见海报')
        if mode=='cross':
            silent(1)
            test(still('last',1)=='poster','误触本路')
        else:
            full(1-t)
            test(ch[1-t] and ch[1-t][0][0]<e['sample'],'自动路未先启动')
        after(t,e)
        full(t)
        if mode in ('delayed-trigger','independent'):
            calls=select(ev,'call',1)
            test(bool(calls) and calls[0]['ms']-e['ms']>=420,'交互延迟被跳过')
            if mode=='independent':
                test(click('click-background')['ms']<e['ms']+420,'缺并行主线动作')
        if mode in ['native','group','cross','delayed-trigger']:
            test(bool(inp['xml']['triggers']),'无原稿交互')
        elif mode in ('bare','owner','audio'):
            test(not inp['xml']['triggers'] and inp['slots'][1]['autoPlay']==False,'作者选项与原稿混淆')
    elif mode in ('pause','early','toggle'):
        e=click('activate',1)
        p=click('manual-pause',1)
        q=click('manual-resume',1)
        full(0)
        full(1,2)
        after(1,e)
        stop(1,p)
        after(1,q,1)
        test(still('before',1)=='poster' and type(still('held',1))==int and still('held',1)>0,'暂停无运动')
        test(q['states'][1]['paused'] and q['states'][1]['current']>0,'手停丢失')
        if mode=='early':
            test(ch[0] and ch[0][0][0]>=p['sample'],'误推进无关时间线')
        else:
            test(ch[0] and ch[0][0][0]<p['sample']<q['sample']<ch[0][0][1],'另一轨中断')
    elif mode in ('sequence','takeover'):
        e=click('click-background')
        after(1,e)
        full(0)
        full(1,2)
        p=single(marks,'held-request')
        q=single(marks,'continue-request')
        test(e.get('i')==-1 and still('before',1)=='poster','直接点中媒体或海报缺失')
        test(ch[0] and ch[0][0][0]<e['sample']<q['sample']<ch[0][0][1],'邻路中断')
        test(p['states'][1]['paused'] and p['states'][1]['current']>0,'未暂停')
        if mode=='sequence':
            test(len([m for m in select(marks,'click')if m['ms']>=e['ms']])==1,'额外手势')
            pauses=[m for m in select(marks,'pause-call',1)if m['ms']>=e['ms']]
            calls=select(ev,'call',1)
            test(len(pauses)==1 and len(calls)==2 and calls[1]['ms']>=pauses[0]['ms']+510,'原稿自动续播丢失或提前')
            test(not q['states'][1]['paused'] and type(still('continue',1))==type(still('held',1))==int
                 and still('continue',1)>still('held',1),'原稿未继续运动')
        else:
            stop(1,click('manual-pause',1))
            after(1,click('manual-resume',1),1)
            test(q['states'][1]['paused'] and still('continue',1)==still('held',1),'旧命令抢回手动暂停')
    elif mode in ('late','manual','chain'):
        full(0)
        full(1)
        test(still('before',1)=='poster','延迟前海报')
        if mode=='manual':
            after(1,click('click-background'))
        else:
            for i in ([0,1]if mode=='late'else[1]):
                elapsed=select(ev,'call',i)[0]['ms']-select(ev,'attach',i)[0]['ms']
                test(elapsed>=(1100 if mode=='late'else 360+390),'时间树提前')
    elif mode in ('closed','reopen'):
        e=click('close')
        if mode=='closed':
            for i in (0,1):
                silent(i)
                stop(i,e,True)
        else:
            count(2,1)
            silent(3)
            stop(2,e,True)
            test(ch[2] and ref.startswith(ch[2][0][2]),'旧路非原始开头')
            after(6,click('reopen'))
            after(7,click('activate',7))
            full(6,j=0)
            full(7,j=1)
            test(not any(ch[i]for i in [0,1,4,5]),'空口漏声')
            test(select(ev,'call',2)[0]['key']!=select(ev,'call',6)[0]['key'],'重开复用旧键')
    elif mode in ('policy','held','ended'):
        x,y,dy,dx=[click(k)for k in ('open-x','open-y','close-y','close-x')]
        test(x['tag']==y['tag']=='BUTTON' and x['sample']<y['sample']<dy['sample']<dx['sample'],'热区未命中')
        if mode=='policy':
            test(click('held-target',0)['states'][0]['paused'],'冻结层误触')
            p=click('manual-pause',0)
            q=click('manual-resume',0)
            for i in (0,1):
                full(i,2)
                stop(i,p if not i else x)
                after(i,q if not i else dx,1)
            test(ch[1] and ch[1][0][0]<click('open-z')['sample']<click('close-z')['sample']<ch[1][0][1],'继续策略误停')
            test(q['states'][0]['paused'] and not q['states'][1]['paused'],'两类暂停串扰')
        else:
            for i in (0,1):
                full(i)
                if mode=='held':
                    after(i,dx)
                    test(still('released',i)=='poster','冻结期间延时被消耗')
                    for name in ('before','held','released'):
                        state=single(marks,name+'-request')['states'][i]
                        test(state['ready']>=2 and state['paused'] and state['muted']==(name=='held'),
                             f'{i}路{name}未就绪或停续状态异常')
                    # 两层暂停只应形成一次静音区间。按实收时点扣除冻结段，逐路核对原稿延时。
                    changes=select(ev,'volumechange',i)
                    test([e['muted'] for e in changes]==[True,False],f'{i}路冻结边界异常')
                    calls=select(ev,'call',i)
                    if len(changes)==2 and calls:
                        start,end=(e['ms'] for e in changes)
                        call=calls[0]['ms']
                        test(x['ms']<=start<y['ms'] and dx['ms']<=end<=single(marks,'released-request')['ms']<=call,
                             f'{i}路冻结时序异常')
                        before=start-select(ev,'attach',i)[0]['ms']
                        # 解静音回调异步到达。即便按点击即解冻仍过早，才判提前，否则标为证据不足。
                        reason='扣除冻结后延时不足' if before+call-dx['ms']<1100 else '冻结边界异步，延时证据不足'
                        test(before+call-end>=1100,f'{i}路{reason}')
                else:
                    test(ch[i] and ch[i][0][1]<x['sample'],'已结束又复活')
    elif mode=='multi':
        for i,n in [(1,'start-main'),(3,'start-left'),(5,'start-right'),(7,'start-next')]:
            after(i,click(n,i))
        for i in [0,1,4,5,6,7]:
            full(i,j=i if i<6 else i-4)
        for i in [2,3]:
            count(i,1)
            stop(i,click('switch')if i==2 else click('pause-left',3),True)
            test(ch[i] and ref.startswith(ch[i][0][2]),'切页旧音不连续')
        test(len({e.get('key')for e in r['calls']})==8,'共页键重用')
        test(still('paused',3) not in ('poster','empty','?',0) and still('switched',3)=='poster','内页复活')
        test(ch[2] and ch[6] and ch[2][0][1]<=ch[6][0][0],'新旧页双响')
    elif mode in RECOVERY:
        e=click('activate',1)
        count(0,0)
        count(1,1)
        after(1,e)
        for i,n in enumerate([12,21]):
            held=still('held',i)
            test(type(held)==int and held==still('before',i) and seek_ok(held*1600,n*1600),'旧命令复活')
            test(e['states'][i]['paused'] and seek_ok(e['states'][i]['current']*48000,n*1600),'恢复时码或暂停变化')
        motion(1,first=21)
        # 单列真实寻址后的解码块，不把原始 AAC 的寻址误差认作逐样本恢复。
        r['seek']=[dict(size=len(w)//4,offset=ref.find(w[4096:8192])//4-1024,sha=sha(w))for a,b,w in ch[1]]
        test(bool(r['seek']) and seek_ok(r['seek'][0]['offset'],21*1600),'恢复声音定位超限')
    elif mode=='stop':
        count(0,2)
        full(1)
        stop(0,click('user-stop',1))
        after(0,click('activate',0),1)
        test(still('stopped',0)==0 and still('last',0)==89,'停止或重新启动位置')
        test(len(ch[0])==2 and ref.startswith(ch[0][0][2]) and ch[0][1][2]==ref,'手停首尾失配')
    else:
        raise ValueError(mode)
    return errors

def controls(r,ch,cal):
    require(r['input']['mode']=='native' and not judge(copy.deepcopy(r),ch,cal),'原点击正控失败')
    hits={}
    require(tail_ok(1440,0) and not tail_ok(1441,0),'30 毫秒收尾判据失效')
    require(seek_ok(33600+1024,33600) and seek_ok(33600-2400,33600) and
            not seek_ok(33600+2401,33600) and not seek_ok(0,33600),'恢复寻址判据失效')
    for label,reason in [
            ('静图顶替','1路缺合成运动'),('首帧顶海报','未见海报'),('空屏','未见海报'),
            ('双播','1路调用次数'),('误静音','1路样本或尾声失配'),('提前响','1路早响或无声'),
            ('错路','错实例'),('非真实点击','不可信点击'),('截尾','1路样本或尾声失配'),
            ('漏交帧','1路缺提交运动'),('偷改静音','声音被改')]:
        s,w=copy.deepcopy(r),copy.deepcopy(ch)
        call=select(s['events'],'call',1)[0]
        a,b,raw=w[1][0]
        if label=='静图顶替':
            for row in s['samples']:
                if type(row[4])==int:row[4]=89
        elif label in ('首帧顶海报','空屏'):
            next(x for x in s['samples']if x[2]=='before')[4]=0 if label=='首帧顶海报'else 'empty'
        elif label=='双播':s['events'].append(call)
        elif label=='误静音':w[1]=[]
        elif label=='提前响':w[1]=[(s['bounds'][1],b,raw)]
        elif label=='错路':call['slot']=s['input']['slots'][0]['slotId']
        elif label=='非真实点击':marks_between(s,'activate')['trusted']=False
        elif label=='截尾':w[1]=[(a,b-384,raw[:-384*4])]
        elif label=='漏交帧':s['submits']=[x for x in s['submits'] if x[0]!=1]
        elif label=='偷改静音':call['muted']=True
        err=judge(s,w,cal)
        require(reason in err,'漏拦 '+label)
        hits[label]=err
    return hits

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('run',type=Path)
    parser.add_argument('lanes')
    parser.add_argument('modes')
    args=parser.parse_args()
    run=args.run
    result={'run':str(run),'data':{},'failed':{},'missing':[],'error':{},'controls':{}}
    for lane in args.lanes.split(','):
        prefix=lane+'-'
        modes=args.modes.split(',')if args.modes!='all'else COMMON+(EXTRA if lane=='show'else[])
        require(lane in ('preview','show','offline')and modes and len(set(modes))==len(modes) and
                all(x in COMMON+EXTRA for x in modes),'成员不符')
        name=prefix+'cal'
        try:
            r,cal=collect(run/name)
            result['data'][name]=r
        except Exception as exc:
            result['error'][name]=repr(exc)
            result['missing'].extend(prefix+x for x in modes)
            continue
        for mode in modes:
            name=prefix+mode
            folder=run/name
            if not (folder/'visual.json').is_file():
                result['missing'].append(name)
                continue
            try:
                r,ch=collect(folder,cal)
                result['data'][name]=r
                require(r['input']['mode']==mode and r['input']['lane']==lane,'成员与输入不符')
                wav=None
                if mode=='audio':
                    with wave.open(str(folder/'voice.wav')) as source:
                        require((source.getnframes(),source.getframerate(),source.getnchannels())==(144000,48000,1),'WAV 参照')
                        wav=array.array('h',source.readframes(source.getnframes()))
                errors=judge(r,ch,cal,wav)
                if errors:
                    result['failed'][name]=errors
                elif mode=='native':
                    result['controls'][lane]=controls(r,ch,cal)
            except Exception as exc:
                result['error'][name]=repr(exc)
    print(json.dumps(result,ensure_ascii=False,separators=(',',':')))
    if result['error']:return 3
    if result['missing']:return 2
    if result['failed']:return 1
    return 0

if __name__=='__main__':
    sys.exit(main())
