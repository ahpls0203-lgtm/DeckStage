"""只改自建副本第一页的媒体图元标识、目标或删除其一，核对原声未变。"""
from pathlib import Path
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile

mode = sys.argv[1]
slide = 'ppt/slides/slide1.xml'
with ZipFile('sound.pptx') as z:
    contents = {n: z.read(n) for n in z.namelist()}
xml = contents[slide].decode()
for obj in ('11', '12'):
    creation = '51' if obj == '11' and mode == 'changed' else obj
    if obj == '11' and mode == 'lost':
        continue
    marker = ('<a:extLst><a:ext uri="{FF2B5EF4-FFF2-40B4-BE49-F238E27FC236}">'
              '<a16:creationId xmlns:a16="http://schemas.microsoft.com/office/drawing/2014/main" '
              f'id="{{64BA1111-F22A-41D8-9AF2-1234567890{creation}}}"/></a:ext></a:extLst></p:cNvPr>')
    xml, count = re.subn(r'(<p:cNvPr id="' + obj + '" name="[^"]*")/>', r'\1>' + marker, xml)
    assert count == 1
if mode == 'removed':
    for pattern in [r'<p:pic>.*?</p:pic>', r'<p:video>.*?</p:video>']:
        xml = re.sub(pattern, lambda m: '' if 'id="11"' in m[0] else m[0], xml, flags=re.S)
if mode == 'renumbered':
    xml = xml.replace('id="11"', 'id="51"')
contents[slide] = xml.encode()
with ZipFile('identified.pptx', 'x') as z:
    for name, data in contents.items():
        z.writestr(name, data)
with ZipFile('identified.pptx') as z:
    assert z.testzip() is None and z.read('ppt/media/video1.mp4') == Path('voice.mp4').read_bytes()
    page = ET.fromstring(z.read(slide))
    ids = [x.get('id') for x in page.iterfind('.//{*}cNvPr') if x.get('id') in ('11', '12', '51')]
    targets = [x.get('spid') for x in page.iterfind('.//{*}spTgt')]
    assert sorted(ids) == sorted(targets) and len(ids) == (1 if mode == 'removed' else 2)
