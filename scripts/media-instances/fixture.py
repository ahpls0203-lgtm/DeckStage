"""在本次自建的小稿副本上准备双路原声，按 XML 图元和关系读回，不使用产品控制槽作真值。"""
from pathlib import Path
import json
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile, ZIP_STORED

case = sys.argv[1]
gain, mute = {'muted': (30000, 1), 'gain': (30000, 0), 'zero': (0, 0),
              'reverse': (100000, 0), 'group': (30000, 0), 'duplicate': (30000, 0)}[case]
with ZipFile('input.pptx') as z:
    files = {name: z.read(name) for name in z.namelist()}
slide = 'ppt/slides/slide1.xml'
xml = files[slide].decode().replace('mute="1" vol="30000"', f'mute="{mute}" vol="{gain}"')
if case == 'reverse':
    xml = xml.replace('mute="0" vol="100000"><p:cTn id="5"', 'mute="1" vol="0"><p:cTn id="5"')
if case in ('group', 'reverse'):
    pics = re.findall(r'<p:pic>.*?</p:pic>', xml, re.S)
    left, right = pics[-2:]
    if case == 'group':
        left = ('<p:grpSp><p:nvGrpSpPr><p:cNvPr id="41" name="分组"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
                '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/>'
                '<a:chOff x="0" y="0"/><a:chExt cx="12192000" cy="6858000"/></a:xfrm></p:grpSpPr>'
                + left + '</p:grpSp>')
    xml = xml.replace(pics[-2], '').replace(right, right + left).replace('name="Video1"', 'name="Video2"')
if case == 'duplicate':
    xml = xml.replace('id="12" name="Video2"', 'id="11" name="Video2"')
files[slide] = xml.encode()
with ZipFile('sound.pptx', 'x', compression=ZIP_STORED) as z:
    for name, data in files.items():
        z.writestr(name, data)

with ZipFile('sound.pptx') as z:
    assert z.testzip() is None
    page = ET.fromstring(z.read(slide))
    rels = {r.get('Id'): r.get('Target') for r in ET.fromstring(z.read('ppt/slides/_rels/slide1.xml.rels'))}
    objects = []
    for pic in page.iterfind('.//{*}pic'):
        vid = pic.find('.//{*}videoFile')
        if vid is None:
            continue
        rid, = vid.attrib.values()
        assert rels[rid] == '../media/video1.mp4'
        objects.append([pic.find('.//{*}cNvPr').get('id'), rid])
    assert len(objects) == 2 and z.read('ppt/media/video1.mp4') == Path('voice.mp4').read_bytes()
    settings = {m.find('.//{*}spTgt').get('spid'): dict(muted=m.get('mute') == '1', volume=int(m.get('vol')) / 100000)
                for m in page.iterfind('.//{*}cMediaNode')}
    assert settings == {'11': dict(muted=bool(mute), volume=gain/100000),
                        '12': dict(muted=case == 'reverse', volume=0 if case == 'reverse' else 1)}
print(json.dumps(dict(case=case, objects=objects, settings=settings)))
