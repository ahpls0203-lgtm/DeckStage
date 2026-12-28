"""独立时码稿。90 张 H.264 每帧含明暗校验列、七位帧编号和灰阶色块。原有样稿只读。"""
import hashlib,json,re,struct,subprocess,sys,zlib
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET

case=sys.argv[1]
if case=='clip':
    buf=bytearray()
    for n in range(90):
        bits=[True,*[n&(1<<i) for i in range(7)],False]
        band=b''.join(bytes([235 if b else 16])*32 for b in bits)
        buf+=band*128+bytes([60+n])*(288*34)+bytes([128])*(288*81)
    assert len(buf)==90*288*162*3//2
    subprocess.run(['ffmpeg','-loglevel','error','-n','-nostdin','-f','rawvideo','-pix_fmt','yuv420p','-s','288x162',
                    '-r','30','-i','pipe:0','-f','lavfi','-i','aevalsrc=0.12*sin(2*PI*(370*t+83*t*t)):s=48000:d=3',
                    '-c:v','libx264','-preset','ultrafast','-threads','1','-crf','0','-g','1','-pix_fmt','yuv420p',
                    '-c:a','aac','-b:a','96k','-movflags','+faststart','voice.mp4'],input=buf,check=True)
    info=json.loads(subprocess.check_output(['ffprobe','-v','error','-of','json','-show_streams','-show_packets','voice.mp4']))
    v,a=info['streams'];pts=[p['pts'] for p in info['packets'] if p['codec_type']=='video']
    assert v['time_base']=='1/15360' and pts==list(range(0,90*512,512)) and a['sample_rate']=='48000'
    raw=subprocess.check_output(['ffmpeg','-v','error','-i','voice.mp4','-map','0:v:0','-pix_fmt','yuv420p','-f','rawvideo','pipe:1'])
    assert raw==buf
    Path('streams.json').write_text(json.dumps(info))
    print(json.dumps(dict(pts=pts,payload=hashlib.sha256(Path('voice.mp4').read_bytes()).hexdigest())))
    sys.exit()

with ZipFile('sound.pptx')as z:
    parts={k:z.read(k)for k in z.namelist()}
# 校准海报用两种非灰色块，首帧及纯黑均不可冒充。图元下方保留底色。
def chunk(tag,data):
    return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data))
row=b'\x00'+bytes([24,182,202])*144+bytes([231,78,50])*144
poster=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>2I5B',288,162,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(row*162))+chunk(b'IEND',b'')
parts['ppt/media/image1.png']=poster
name='ppt/slides/slide1.xml'
xml=parts[name].decode().replace('cx="3000000" cy="1800000"','cx="3048000" cy="1714500"')
first,second=re.findall(r'<p:video>.*?</p:video>',xml,re.S)
def wrap(body,number,delay=0):
    return (f'<p:par><p:cTn id="{number}" fill="hold"><p:stCondLst><p:cond delay="{delay}"/></p:stCondLst>'
            f'<p:childTnLst>{body}</p:childTnLst></p:cTn></p:par>')
def trigger(body,spid):
    return (f'<p:seq><p:cTn id="9" nodeType="interactiveSeq"><p:stCondLst><p:cond evt="onClick" delay="0">'
            f'<p:tgtEl><p:spTgt spid="{spid}"/></p:tgtEl></p:cond></p:stCondLst>'
            f'<p:childTnLst>{wrap(body,10)}</p:childTnLst></p:cTn></p:seq>')
extra=''
main=wrap(first+second,3)
if case in ['native','group','owner','cross','restore-trigger','stop']:
    main=wrap(first,3)
    extra=trigger(second,'11' if case in ['group','cross'] else '12')
if case in ['late','closed','restored','held','early']:
    main=wrap(first+second,3,1100)
if case in ['chain','chain-restore']:
    main=wrap(first.replace('dur="8000"','dur="360"'),3)+wrap(second,17,390)
if case=='manual':
    main=wrap(first.replace('dur="8000"','dur="360"'),3)+wrap(second,17,'indefinite')
if case in ['sequence','takeover']:
    # 两项完全相同的 PPT 交互。一个让原稿自行接续，另一个在自动暂停前由用户直接接管。
    def action(cmd,number):
        return (f'<p:cmd type="call" cmd="{cmd}"><p:cBhvr><p:cTn id="{number}" dur="1"/>'
                f'<p:tgtEl><p:spTgt spid="12"/></p:tgtEl></p:cBhvr></p:cmd>')
    main=(wrap(first.replace('dur="8000"','dur="360"'),3)+
          wrap(second.replace('dur="8000"','dur="610"'),17,'indefinite')+
          wrap(action('pause',22),21)+wrap(action('resume',24),23,510))
if case=='group':
    main=wrap(second,3)
    extra=trigger(first,'11')
if case=='cross':main=''
if case=='owner':
    main=wrap(first+second,3)
    extra=''
if case=='cross':extra=trigger(second,'11')+trigger(first,'12').replace('id="9"','id="19"').replace('id="10"','id="20"')
if case=='stop':
    op='<p:cmd type="call" cmd="stop"><p:cBhvr><p:cTn id="28" dur="1"/><p:tgtEl><p:spTgt spid="11"/></p:tgtEl></p:cBhvr></p:cmd>'
    extra=trigger(op,'12')
if case in ['toggle','delayed-trigger','independent']:
    main=wrap(first,3)
    op='<p:cmd type="call" cmd="togglePause"><p:cBhvr><p:cTn id="29" dur="1"/><p:tgtEl><p:spTgt spid="12"/></p:tgtEl></p:cBhvr></p:cmd>'
    extra=trigger(op if case=='toggle'else second,'12')
    if case!='toggle':
        extra=extra.replace(wrap(second,10),wrap(second,10,420))
timing=('<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" nodeType="tmRoot"><p:childTnLst>'
        '<p:seq><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>'+main+
        '</p:childTnLst></p:cTn></p:seq>'+extra+'</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>')
if case in ('bare','cal','audio','multi','reopen','policy','ended','pen','pause'):
    timing=''
xml=re.sub(r'<p:timing>.*?</p:timing>',timing,xml,flags=re.S)
if case=='audio':
    xml=xml.replace('a:videoFile','a:audioFile')
    rel='ppt/slides/_rels/slide1.xml.rels'
    parts[rel]=parts[rel].replace(b'/relationships/video"',b'/relationships/audio"').replace(b'video1.mp4',b'voice.wav')
    ct='[Content_Types].xml'
    parts[ct]=parts[ct].replace(b'</Types>',b'<Default Extension="wav" ContentType="audio/wav"/></Types>')
    subprocess.run(['ffmpeg','-loglevel','error','-n','-nostdin','-i','voice.mp4','-vn','-c:a','pcm_s16le','voice.wav'],check=True)
    parts['ppt/media/voice.wav']=Path('voice.wav').read_bytes()
parts[name]=xml.encode()
with ZipFile('playback.pptx','x')as z:
    for k,v in parts.items():z.writestr(k,v)
with ZipFile('playback.pptx')as z:
    assert not z.testzip() and z.read('ppt/media/video1.mp4')==Path('voice.mp4').read_bytes()
    p=ET.fromstring(z.read(name))
    print(json.dumps(dict(mode=case,poster=hashlib.sha256(poster).hexdigest(),
        objects=[i.get('id')for i in p.iterfind('.//{*}pic/{*}nvPicPr/{*}cNvPr')if i.get('id')in ('11','12')],
        targets=[i.get('spid')for i in p.iterfind('.//{*}cMediaNode/{*}tgtEl/{*}spTgt')],
        triggers=[i.find('.//{*}spTgt').get('spid') for i in p.iterfind('.//{*}cond')if i.get('evt')=='onClick'])))
