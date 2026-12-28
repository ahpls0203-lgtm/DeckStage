"""从原包的关系表、图元和原始流建立独立对照，避免拿渲染器的资产表作预期。"""
import hashlib
import json
import posixpath
import sys
import xml.etree.ElementTree as ET
import zipfile

presentation = 'ppt/presentation.xml'
rel = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
pages = []
digests = {}

with zipfile.ZipFile(sys.argv[1]) as z:
    def targets(part):
        folder, name = posixpath.split(part)
        relations = ET.fromstring(z.read(folder + '/_rels/' + name + '.rels'))
        return {node.get('Id'): posixpath.normpath(posixpath.join(folder, node.get('Target'))).lstrip('/')
                for node in relations if node.get('TargetMode') != 'External'}

    sources = targets(presentation)
    for item in ET.fromstring(z.read(presentation)).find('{*}sldIdLst'):
        part = sources[item.get(rel + 'id')]
        relations = targets(part)
        root = ET.fromstring(z.read(part))
        refs = []
        for element in root.iter():
            if element.tag.split('}')[-1] not in ('pic', 'sp', 'graphicFrame'):
                continue
            props = element.find('./*/{*}cNvPr')
            if props is None:
                continue
            seen = set()
            for sub in element.iter():
                for name, rid in sub.attrib.items():
                    if not name.startswith(rel):
                        continue
                    file = relations.get(rid, '')
                    if not file.startswith('ppt/media/') or file in seen:
                        continue
                    seen.add(file)
                    if file not in digests:
                        with z.open(file) as stream:
                            h = hashlib.sha256()
                            for block in iter(lambda: stream.read(1024 * 1024), b''):
                                h.update(block)
                            digests[file] = h.hexdigest()
                    refs.append(dict(objectId=props.get('id'), part=file, bytes=z.getinfo(file).file_size,
                                     digest=digests[file]))
        pages.append(dict(slideId=item.get('id'), refs=refs))
print(json.dumps(pages))
