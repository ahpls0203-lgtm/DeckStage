"""测量原生 HTMLMediaElement 的真实停续边界。保留所有偏移，不用于放宽产品断言。"""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from proof import audio,load,json,marks_between,require,select,sha,tail_ok

def control(root):
    folder=root/'native-control'
    v=load(folder/'visual.json')
    r=dict(marks=v['marks'])
    a,b=audio(folder,r)
    require(len(a)==1 and len(b)==19,'未收到 18 次独立暂停')
    ref=a[0][2]
    require(len(ref)==144384*4 and sha(ref)=='473aba70a6323c4ae19058ed6176d7beb737fd688fc9a514a7c2caf57c33336b','独立原声')
    require(all(e['trusted']for e in select(r['marks'],'click')),'非指针动作')
    result={'reference':sha(ref),'concatenated':sha(b''.join(w for _,_,w in b)),
            'gaps':r['gaps'],'entries':[]}
    for n,(start,end,w) in enumerate(b[:-1]):
        p=marks_between(r,'pause-'+str(n))
        c=marks_between(r,'continue-'+str(n))
        row={'index':n,'end':end,'offset':ref.find(w)//4,'length':len(w)//4,'next':b[n+1][0],
             'click':p['sample'],'continue':c['sample']}
        for key in ['pause-call','pause-invoke','pause-return','pause']:
            if key=='pause-invoke' and not select(r['marks'],key,1):
                continue
            e,=[e for e in select(r['marks'],key,1) if p['ms']<=e['ms']<c['ms']]
            row[key]=end-e['sample']
        result['entries'].append(row)
    print(json.dumps(result,ensure_ascii=False))
    require(result['reference']==result['concatenated'],'独立停续声轨缺样或重复')
    require(all(tail_ok(x['pause'],0) and x['next']>=x['continue']for x in result['entries']),'原生暂停收尾超过 30 毫秒或提前恢复')

if __name__=='__main__':
    control(Path(sys.argv[1]))
