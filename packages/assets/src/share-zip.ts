import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { text } from 'node:stream/consumers';
import yauzl from 'yauzl';
import yazl from 'yazl';

// 只读取判断页面可见性所需的结构，不解压音视频、批注或备注。
export async function visitSlideXml(file: string, read: (part: string, xml: string) => void) {
  await new Promise<void>((resolve, reject) => {
    yauzl.open(file, {lazyEntries:true}, (error, zip) => {
      if (error || !zip) return reject(error ?? Error('无法核对源稿页面。'));
      const fail = (err: unknown) => { zip.close(); reject(err); };
      zip.on('error', fail);
      zip.on('end', resolve);
      zip.on('entry', (entry: yauzl.Entry) => {
        const name = entry.fileName;
        if (!/^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/[^/]+\.xml)$/i.test(name)) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) return fail(err ?? Error('源稿页面无法读取。'));
          text(stream).then(xml => { read(name,xml); zip.readEntry(); }).catch(fail);
        });
      });
      zip.readEntry();
    });
  });
}

// 输出成员完全来自本次清单。大流直接写入 ZIP，名称为 UTF-8，根目录即放映入口。
export async function writeWebZip(root: string, members: string[], output: string) {
  const zip = new yazl.ZipFile();
  const file = fs.createWriteStream(output,{flags:'wx'});
  zip.on('error', error => file.destroy(error));
  for (const member of members) {
    zip.addFile(path.join(root,member),member,{compress:!member.startsWith('assets/')});
  }
  const done = pipeline(zip.outputStream,file);
  zip.end();
  await done;
}
