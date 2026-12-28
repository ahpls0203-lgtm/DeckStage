"""只改自造方向稿。图像、时间码、音轨及运动路径都在真实导入前写入。"""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile, ZIP_STORED
from xml.etree import ElementTree as ET

if sys.argv[1] == 'clip':
    # 每帧在左侧独立写入五位帧号和明暗校验栏。其余区域也随帧号变化，首帧与黑屏可区分。
    buf = bytearray()
    for i in range(32):
        for y in range(90):
            for x in range(160):
                if x < 24:
                    row = y // 12
                    v = 232 if row == 0 or (1 <= row <= 5 and i & (1 << (row - 1))) else 16
                    buf.extend((v, v, v))
                else:
                    buf.extend(((i * 31 + x) % 256, (x + y + 4 * i) % 256, 96 + 4 * i))
    subprocess.run(['ffmpeg','-loglevel','error','-nostdin','-f','rawvideo','-pix_fmt','rgb24','-s','160x90',
                    '-r','8','-i','pipe:0','-f','lavfi','-i','sine=frequency=443:sample_rate=48000:duration=4',
                    '-c:v','libx264','-crf','12','-g','1','-pix_fmt','yuv420p','-c:a','aac','-b:a','96k',
                    '-movflags','+faststart','coded.mp4'], input=buf,check=True)
    info = json.loads(subprocess.check_output(['ffprobe','-v','error','-of','json','-show_streams','coded.mp4']))
    v, a = info['streams']
    assert (v['width'],v['height'],v['nb_frames'],v['r_frame_rate']) == (160,90,'32','8/1')
    assert (a['codec_name'],a['sample_rate']) == ('aac','48000')
    audio = subprocess.check_output(['ffmpeg','-v','error','-i','coded.mp4','-map','0:a:0','-f','s16le','pipe:1'])
    assert len(audio) >= 384000 and any(audio)
    Path('streams.json').write_text(json.dumps(info,indent=2))
    print(json.dumps(dict(frames=32,rate=8,audio=hashlib.sha256(audio).hexdigest(),samples=len(audio)//2)))
    sys.exit()

assert sys.argv[1]=='deck'
with ZipFile('seed.pptx') as z:
    parts = {name:z.read(name) for name in z.namelist()}
assert parts['ppt/media/video1.mp4']==Path('coded.mp4').read_bytes()
page = 'ppt/slides/slide1.xml'
xml = parts[page].decode()
# 640×360 原生输出，图元 11 的实画区域为 (8,104) 160×90，图元 3 横向运动，互不覆盖。
xml = xml.replace('x="914400" y="1371600"', 'x="6800850" y="3429000"')
xml = xml.replace('x="914400" y="2200000"', 'x="152400" y="1981200"')
xml = xml.replace('cx="3000000" cy="1800000"', 'cx="3048000" cy="1714500"')
timing = ('<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" nodeType="tmRoot"><p:childTnLst>'
          '<p:seq><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>'
          '<p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst>'
          '<p:childTnLst><p:animMotion origin="layout" path="M 0 0 L 0.12 0 E">'
          '<p:cBhvr><p:cTn id="4" dur="8000" fill="hold"/><p:tgtEl><p:spTgt spid="3"/></p:tgtEl></p:cBhvr>'
          '</p:animMotion></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:seq>'
          '</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>')
parts[page] = xml.replace('</p:sld>',timing+'</p:sld>').encode()
parts['ppt/slides/slide2.xml'] = parts['ppt/slides/slide2.xml'].replace(b'111827',b'805020')
assert ET.fromstring(parts[page]).find('.//{*}animMotion') is not None
with ZipFile('motion.pptx','x',compression=ZIP_STORED) as z:
    for name,data in parts.items():
        z.writestr(name,data)
