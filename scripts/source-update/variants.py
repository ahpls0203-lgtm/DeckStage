"""仅对本案的四页合成文件做确定性变体。"""
import re
import struct
import zipfile
from pathlib import Path

with zipfile.ZipFile('seed.pptx') as z:
    base = {k: z.read(k) for k in z.namelist()}

def build(name, order, *, edit=False, redraw=False, change_video=False, angle=None, duplicate=False):
    doc = base.copy()
    ids = ''.join(f'<p:sldId id="{255+i}" r:id="rId{i}"/>' for i in order)
    doc['ppt/presentation.xml'] = re.sub(b'<p:sldIdLst>.*?</p:sldIdLst>',
        ('<p:sldIdLst>' + ids + '</p:sldIdLst>').encode(), doc['ppt/presentation.xml'], flags=re.S)
    for i in range(1, 5):
        part = f'ppt/slides/slide{i}.xml'
        page = doc[part].decode().replace('<p:sld ', '<p:sld xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" '
            'xmlns:a16="http://schemas.microsoft.com/office/drawing/2014/main" ')
        page = page.replace('</p:cSld>', f'<p:extLst><p:ext uri="slide"><p14:creationId val="{7800+i}"/></p:ext></p:extLst></p:cSld>')
        marker = str(9010+i if redraw and i == 1 else 9000+i)
        page = page.replace(f'<p:cNvPr id="2" name="Title {i}"/>',
            f'<p:cNvPr id="2" name="Title {i}"><a:extLst><a:ext uri="shape">'
            f'<a16:creationId id="{marker}"/></a:ext></a:extLst></p:cNvPr>')
        if edit and i == 1:
            page = page.replace('x="457200"', 'x="1371600"').replace('Seed Slide 1', '修订正文')
        if angle is not None and i == 1:
            shape = re.search(r'<p:sp>.*?</p:sp>', page, re.S).group()
            child = shape.replace('457200" y="365760', '0" y="0').replace('8229600" cy="731520', '914400" cy="457200')
            page = page.replace(shape, f'''<p:grpSp>
              <p:nvGrpSpPr><p:cNvPr id="86" name="组合"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
              <p:grpSpPr><a:xfrm rot="{angle}"><a:off x="1714500" y="1143000"/><a:ext cx="2743200" cy="1828800"/>
              <a:chOff x="0" y="0"/><a:chExt cx="2743200" cy="1828800"/></a:xfrm></p:grpSpPr>
              {child}</p:grpSp>''')
        doc[part] = page.encode()
    if duplicate:
        doc['ppt/slides/slide4.xml'] = doc['ppt/slides/slide2.xml']
        doc['ppt/presentation.xml'] = doc['ppt/presentation.xml'].replace(b'id="259"',b'id="257"')
    if change_video:
        doc['ppt/media/video1.mp4'] += struct.pack('>I4s4s', 12, b'free', b'data')
    Path(name).mkdir()
    with zipfile.ZipFile(Path(name) / '同名.pptx', 'x', compression=zipfile.ZIP_STORED) as z:
        for key, data in doc.items():
            z.writestr(key, data)

build('old', [1,2,3])
build('edit', [3,1,4], edit=True)
build('redraw', [3,1,4], edit=True, redraw=True)
build('changed', [3,1,4], edit=True, change_video=True)

build('group', [1,2,3], angle=0)
build('rotated', [1,2,3], angle=5400000)
build('duplicates', [1,2,3,4], duplicate=True)
