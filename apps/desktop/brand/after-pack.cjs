// 仅在本轮未签名的 Windows 应用副本上更新图标。复用打包器自带的资源工具，无需 Wine。
const fs = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createHash, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const hash = value => createHash('sha256').update(Buffer.from(value)).digest('hex');

function stamp(api, exe, icon) {
  const { NtExecutable, NtExecutableResource, Data, Resource } = api;
  const binary = NtExecutable.from(exe);
  const table = NtExecutableResource.from(binary);
  const snapshot = entries => entries.filter(e => e.type !== 3 && e.type !== 14)
    .map(e => JSON.stringify([e.type,e.id,e.lang,e.codepage,hash(e.bin)])).sort();
  const other = snapshot(table.entries);
  const images = Data.IconFile.from(icon).icons.map(i => i.data);
  const groups = table.entries.filter(e => e.type === 14);
  if (!groups.length) groups.push({ id:1, lang:1033 });
  for (const group of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(table.entries, group.id, group.lang, images);
  }
  table.outputResource(binary);
  const result = Buffer.from(binary.generate());
  const check = NtExecutableResource.from(NtExecutable.from(result)).entries;
  assert.deepEqual(snapshot(check),other,'图标以外的资源发生变化');
  const frames = Resource.IconGroupEntry.fromEntries(check);
  assert.equal(frames.length,groups.length);
  assert.ok(images.length && images.some(i => i.width === 256));
  for (const group of frames) {
    const actual = group.getIconItemsFromEntries(check);
    assert.deepEqual(actual.map(i => hash(i.bin)).sort(), images.map(i => hash(i.bin)).sort());
  }
  return result;
}

module.exports = async context => {
  if (context.electronPlatformName !== 'win32') return;
  const target = path.join(context.appOutDir,'DeckStage.exe');
  const temp = target+'.'+randomUUID()+'.tmp';
  try {
    // 隔离打包时输入目录可无依赖，优先复用当前打包进程已经加载的工具链。
    const lib = Object.keys(require.cache).find(file => file.endsWith(path.join('app-builder-lib','out','index.js')))
      || createRequire(require.resolve('electron-builder')).resolve('app-builder-lib');
    const api = createRequire(lib)('resedit');
    const icon = await fs.readFile(path.join(__dirname,'deckstage.ico'));
    const result = stamp(api,await fs.readFile(target),icon);
    await fs.writeFile(temp,result,{flag:'wx'});
    assert.equal(hash(await fs.readFile(temp)),hash(result));
    await fs.rename(temp,target);
    console.log('DeckStage 已写入并回读 Windows 图标，其他资源保持一致。');
  } catch (error) {
    await fs.rm(temp,{force:true});
    console.warn('DeckStage 未修改 Windows 主程序图标，保留打包器原件。', error.message);
  }
};
module.exports.stamp = stamp;
