const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');

// 沿用当前锁文件安装的工具，不扫描其他工作树或全局模块。
const desktop = createRequire(path.resolve(__dirname, '../../apps/desktop/package.json'));
const builder = createRequire(desktop.resolve('electron-builder'));
const lib = createRequire(builder.resolve('app-builder-lib'));
const asar = lib('@electron/asar');
const { Resource, Data, NtExecutable, NtExecutableResource } = lib('resedit');
const hash = value => createHash('sha256').update(Buffer.from(value)).digest('hex');
const read = (...parts) => fs.readFileSync(path.join(...parts));

function checkArchive(src, dist, version, files) {
  // 独立 Worker 不进 ASAR，必须从运行时读取的路径核对。
  assert.equal(hash(read(path.dirname(src), 'worker/import-worker.cjs')), hash(read(dist, 'main/import-worker.cjs')));
  const pkg = JSON.parse(asar.extractFile(src, 'package.json'));
  assert.equal(pkg.version, version);
  assert.equal(pkg.main, 'dist/main/index.cjs');
  const list = asar.listPackage(src).map(f => f.slice(1)).filter(f => !asar.statFile(src, f).files).sort();
  assert.deepEqual(list, ['package.json', ...files.map(f => 'dist/' + f)].sort());
  for (const file of files) {
    assert.equal(hash(asar.extractFile(src, 'dist/' + file)), hash(read(dist, file)), file);
  }
  console.log('版本', version, '归档内容与构建一致', list.length);
}

function checkWindows(win, dist, version) {
  const exe = NtExecutable.from(read(win, 'DeckStage.exe'));
  const entries = NtExecutableResource.from(exe).entries;
  const versions = Resource.VersionInfo.fromEntries(entries);
  assert(versions.length, '主程序缺少版本属性');
  for (const info of versions) {
    const languages = info.getAllLanguagesForStringValues();
    assert(languages.length, '主程序缺少版本语言表');
    for (const lang of languages) {
      const fields = info.getStringValues(lang);
      assert.equal(fields.ProductVersion, version);
      assert.equal(fields.FileVersion, version);
      assert.equal(fields.OriginalFilename, 'DeckStage.exe');
      assert.equal(fields.ProductName, 'DeckStage');
      console.log('属性页版本', fields.ProductVersion);
    }
  }
  const { icons } = Data.IconFile.from(read(dist, 'brand/deckstage.ico'));
  const images = icons.map(i => hash(i.data.bin)).sort();
  assert(images.length && icons.some(i => i.data.width === 256));
  const groups = Resource.IconGroupEntry.fromEntries(entries);
  assert(groups.length, '主程序缺少图标组');
  for (const group of groups) {
    assert.deepEqual(group.getIconItemsFromEntries(entries).map(i => hash(i.bin)).sort(), images);
  }
  const integrity = entries.find(i => i.type === 'INTEGRITY' && i.id === 'ELECTRONASAR');
  assert(integrity, '缺少 Windows 归档完整性资源');
  const meta = JSON.parse(Buffer.from(integrity.bin).toString());
  const header = asar.getRawHeader(path.join(win, 'resources/app.asar')).headerString;
  assert(meta.some(i => i.alg === 'SHA256' && i.value === hash(header)), '归档校验摘要与主程序不符');
  console.log('Windows 图标帧数', images.length, '完整性资源一致');
}

if (process.argv[2] === '--tools') {
  assert.equal(process.platform, 'darwin');
  assert.equal(process.arch, 'arm64');
  assert(Number(process.versions.node.split('.')[0]) >= 22, '需要 Node.js 22 或更高版本');
  const { path7za } = lib('7zip-bin');
  fs.accessSync(path7za, fs.constants.X_OK);
  console.log(path7za);
} else {
  const [origin, win, mac] = process.argv.slice(2);
  const version = JSON.parse(read(origin, 'package.json')).version;
  const dist = path.join(origin, 'dist');
  const files = fs.readdirSync(dist, { recursive: true }).filter(f =>
    f !== 'brand/after-pack.cjs' && f !== 'main/import-worker.cjs' && fs.statSync(path.join(dist, f)).isFile());
  checkArchive(path.join(win, 'resources/app.asar'), dist, version, files);
  checkArchive(path.join(mac, 'Contents/Resources/app.asar'), dist, version, files);
  checkWindows(win, dist, version);
}
