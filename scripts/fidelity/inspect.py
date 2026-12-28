"""按关系解析原图和布局。不借用产品解析结果。"""
from pathlib import Path
import io
import json
import hashlib
import sys
import posixpath
from xml.etree import ElementTree as ET
from zipfile import ZipFile
from PIL import Image

src, target = map(Path, sys.argv[1:3])
rel = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'

with ZipFile(src) as package:
    def links(part):
        d, f = posixpath.split(part)
        tree = ET.fromstring(package.read(d + '/_rels/' + f + '.rels'))
        return {e.get('Id'): (e.get('Type').split('/')[-1], posixpath.normpath(posixpath.join(d, e.get('Target'))))
                for e in tree}

    main = 'ppt/presentation.xml'
    pres = ET.fromstring(package.read(main))
    size = pres.find('{*}sldSz')
    slide_id = pres.find('{*}sldIdLst')[1]
    part = links(main)[slide_id.get(rel + 'id')][1]
    slide = ET.fromstring(package.read(part))
    assert len(slide.findall('.//{*}pic')) == 1 and not slide.findall('.//{*}sp') and not slide.findall('.//{*}cxnSp')
    obj = slide.find('.//{*}pic')
    assert obj.find('.//{*}cNvPr').get('id') == '5'
    assert obj.find('.//{*}off').attrib == {'x':'0', 'y':'0'}
    assert all(obj.find('.//{*}ext').get(k) == size.get(k) for k in ('cx','cy'))
    assert not obj.findall('.//{*}ln') and obj.find('.//{*}prstGeom').get('prst') == 'rect'
    relations = links(part)
    layout = next(f for t, f in relations.values() if t == 'slideLayout')
    master = next(f for t, f in links(layout).values() if t == 'slideMaster')
    shapes = []
    for member in [part,layout,master]:
        (target / Path(member).name).write_bytes(package.read(member))
        node = ET.fromstring(package.read(member))
        for xf in node.findall('.//{*}xfrm'):
            off, ext = xf.find('{*}off'), xf.find('{*}ext')
            if off is None or ext is None:
                continue
            top, height = [int(v)*1080/int(size.get('cy')) for v in (off.get('y'),ext.get('cy'))]
            shapes.append(dict(member=member,top=top,bottom=top+height))
    media = relations[obj.find('.//{*}blip').get(rel + 'embed')][1]
    data = package.read(media)
    (target / 'source.png').write_bytes(data)
    im = Image.open(io.BytesIO(data))
    assert im.size == (1280,720)
    print(json.dumps(dict(part=part,slideId=slide_id.get('id'),media=media,sha=hashlib.sha256(data).hexdigest(),
        size=im.size,alpha=im.getchannel('A').getextrema(),shapes=shapes)))
