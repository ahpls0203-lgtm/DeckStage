// 仅在本轮未签名的 Windows 应用副本上更新图标及应用属性。复用打包器自带的资源工具，无需 Wine。
const fs = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createHash, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const hash = value => createHash('sha256').update(Buffer.from(value)).digest('hex');

// 数字版本沿用安装器的四段规则，属性页文字则保留预发布标识。
function writeVersion(Resource, entries, appInfo) {
  const { productName, version, copyright } = appInfo;
  const numeric = appInfo.getVersionInWeirdWindowsForm();
  const values = {
    ProductName: productName, FileDescription: productName, CompanyName: appInfo.companyName || productName,
    InternalName: productName, OriginalFilename: productName + '.exe', LegalCopyright: copyright,
    ProductVersion: version, FileVersion: version,
  };
  const records = Resource.VersionInfo.fromEntries(entries);
  assert.ok(records.length, 'Windows 运行时缺少版本资源');
  for (const record of records) {
    const languages = record.getAllLanguagesForStringValues();
    assert.ok(languages.length, 'Windows 版本资源缺少语言表');
    record.setFileVersion(numeric);
    record.setProductVersion(numeric);
    for (const lang of languages) record.setStringValues(lang, values);
    record.outputToResourceEntries(entries);
  }
  return check => {
    const result = Resource.VersionInfo.fromEntries(check);
    assert.equal(result.length, records.length);
    for (const [i, record] of result.entries()) {
      assert.deepEqual(record.fixedInfo, records[i].fixedInfo);
      for (const lang of records[i].getAllLanguagesForStringValues()) {
        assert.deepEqual(record.getStringValues(lang), records[i].getStringValues(lang));
      }
    }
  };
}

function stamp(api, exe, icon, appInfo) {
  const { NtExecutable, NtExecutableResource, Data, Resource } = api;
  const binary = NtExecutable.from(exe);
  const table = NtExecutableResource.from(binary);
  // 版本表单独回读，图标和版本之外所有资源（包括 ASAR 摘要）逐项比对。
  const snapshot = entries => entries.filter(e => e.type !== 3 && e.type !== 14 && !(appInfo && e.type === 16))
    .map(e => JSON.stringify([e.type,e.id,e.lang,e.codepage,hash(e.bin)])).sort();
  const other = snapshot(table.entries);
  const verifyVersion = appInfo && writeVersion(Resource, table.entries, appInfo);
  const images = Data.IconFile.from(icon).icons.map(i => i.data);
  const groups = table.entries.filter(e => e.type === 14);
  if (!groups.length) groups.push({ id:1, lang:1033 });
  for (const group of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(table.entries, group.id, group.lang, images);
  }
  table.outputResource(binary);
  const result = Buffer.from(binary.generate());
  const check = NtExecutableResource.from(NtExecutable.from(result)).entries;
  assert.deepEqual(snapshot(check),other,'图标和版本以外的资源发生变化');
  verifyVersion?.(check);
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
    const result = stamp(api,await fs.readFile(target),icon,context.packager.appInfo);
    await fs.writeFile(temp,result,{flag:'wx'});
    assert.equal(hash(await fs.readFile(temp)),hash(result));
    await fs.rename(temp,target);
    console.log('DeckStage 已写入并回读 Windows 图标和版本，其他资源保持一致。');
  } catch (error) {
    await fs.rm(temp,{force:true});
    throw new Error('Windows 图标或版本核验失败，停止出包。', { cause: error });
  }
};
module.exports.stamp = stamp;
