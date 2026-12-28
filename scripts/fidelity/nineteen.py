"""只读原始包，独立核 19 页稿的图片位置和原流，接入直显参照。"""
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile
import hashlib
import json
import posixpath
import sys

with ZipFile(Path(sys.argv[1])) as z:
    def xml(name):
        return ET.fromstring(z.read(name))

    size = xml('ppt/presentation.xml').find('{*}sldSz')
    assert [int(size.get(k)) for k in ('cx', 'cy')] == [9144000, 6858000]
    pages = []
    images = set()
    for n in range(1, 20):
        slide = xml('ppt/slides/slide%d.xml' % n)
        rels = {x.get('Id'): x.get('Target') for x in xml('ppt/slides/_rels/slide%d.xml.rels' % n)}
        pictures = []
        for pic in slide.findall('.//{*}pic'):
            spid = pic.find('{*}nvPicPr/{*}cNvPr').get('id')
            fill = pic.find('{*}blipFill')
            assert fill.find('{*}stretch/{*}fillRect').attrib == {}
            assert fill.find('{*}srcRect') is None and fill.find('{*}tile') is None
            blip = fill.find('{*}blip')
            rel, = [v for k, v in blip.attrib.items() if k.endswith('}embed')]
            name = posixpath.normpath('ppt/slides/' + rels[rel])
            assert name == 'ppt/media/image1.JPG'
            images.add(name)
            sp = pic.find('{*}spPr')
            geom = sp.find('{*}prstGeom')
            assert geom is None or geom.get('prst') == 'rect'
            xfrm = sp.find('{*}xfrm')
            assert xfrm.attrib == {}
            ext = xfrm.find('{*}ext')
            off = xfrm.find('{*}off')
            def pixels(e, k):
                return round(int(e.get(k)) / 9525, 2)
            pictures.append(dict(id=spid, w=pixels(ext, 'cx'), h=pixels(ext, 'cy'), x=pixels(off, 'x'), y=pixels(off, 'y')))
        pages.append(dict(n=n, pics=pictures, charts=len(slide.findall('.//{*}chart')),
                          tables=len(slide.findall('.//{*}tbl')), groups=len(slide.findall('.//{*}grpSp'))))
    name, = images
    raw = z.read(name)
    with Path(sys.argv[2]).open('xb') as f:
        f.write(raw)
    print(json.dumps(dict(pages=pages, jpeg=hashlib.sha256(raw).hexdigest())))
