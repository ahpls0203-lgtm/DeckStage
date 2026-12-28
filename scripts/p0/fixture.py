"""只处理脚本新生成的两页样稿。用标准库独立写入并核对演示数据。"""
import json
from pathlib import Path
import sys
from xml.etree import ElementTree as ET
from zipfile import ZIP_STORED, ZipFile

mode = sys.argv[1]
if mode not in ('distinct', 'shared', 'default', 'missing', 'font', 'chart'):
    raise ValueError(mode)
slide = 'ppt/slides/slide1.xml'
rels = 'ppt/slides/_rels/slide1.xml.rels'
with ZipFile('seed.pptx') as z:
    contents = {key: z.read(key) for key in z.namelist()}

xml = contents[slide].decode()
relationships = contents[rels].decode()
if mode in ('distinct', 'shared', 'default'):
    # 目标对象 11、12 与原合成发生器的非可视属性编号一致。
    props = [(11, 0, 100000), (12, 0, 100000)] if mode == 'default' else [(11, 1, 30000), (12, 0, 100000)]
    items = ''.join(
        f'<p:video><p:cMediaNode mute="{mute}" vol="{volume}"><p:cTn id="{index}" dur="8000"/>'
        f'<p:tgtEl><p:spTgt spid="{spid}"/></p:tgtEl></p:cMediaNode></p:video>'
        for index, (spid, mute, volume) in enumerate(props, 4))
    seq = ('<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" nodeType="tmRoot"><p:childTnLst>'
           '<p:seq><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>'
           '<p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst>'
           '<p:childTnLst>' + items + '</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:seq>'
           '</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>')
    xml = xml.replace('</p:sld>', seq + '</p:sld>')
    if mode == 'shared':
        relationships = relationships.replace('../media/video2.mp4', '../media/video1.mp4')
        del contents['ppt/media/video2.mp4']
if mode == 'missing':
    del contents['ppt/media/video1.mp4']
if mode == 'font':
    xml = xml.replace('</a:rPr>', '<a:latin typeface="DS-Missing-Face-8817"/></a:rPr>')
if mode == 'chart':
    contents['ppt/media/image1.png'] = Path('pattern.png').read_bytes()
    # 1280×720 画布上，测试卡与原尺寸视频分处左右，避免重叠遮挡。
    xml = xml.replace('x="914400" y="2200000"', 'x="7620000" y="1371600"')
    xml = xml.replace('cx="3000000" cy="1800000"', 'cx="3048000" cy="1714500"')
contents[slide] = xml.encode()
contents[rels] = relationships.encode()
with ZipFile('input.pptx', 'x', compression=ZIP_STORED) as z:
    for name, content in contents.items():
        z.writestr(name, content)
with ZipFile('input.pptx') as z:
    if z.testzip() is not None:
        raise ValueError('压缩包有损')
    page = ET.fromstring(z.read(slide))
    targets = {item.get('Id'): item.get('Target') for item in ET.fromstring(z.read(rels))}
    videos = [targets[list(item.attrib.values())[0]] for item in page.iterfind('.//{*}videoFile')]
    print(json.dumps({
        'videos': videos,
        'available': [name.replace('../', 'ppt/') in z.namelist() for name in videos],
        'timing': [{'spid': item.find('.//{*}spTgt').get('spid'),
                    'muted': item.get('mute') == '1', 'volume': int(item.get('vol')) / 100000}
                   for item in page.iterfind('.//{*}cMediaNode')],
        'fonts': [item.get('typeface') for item in page.iterfind('.//{*}latin')],
    }))
