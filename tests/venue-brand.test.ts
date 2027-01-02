import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';

it('Windows 主程序属性跟随实际预发布版，重复写入保留安装信息和归档摘要', () => {
  const desktop = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
  const lib = createRequire(createRequire(desktop.resolve('electron-builder')).resolve('app-builder-lib'));
  const api = lib('resedit');
  const { AppInfo } = lib('./appInfo.js');
  const metadata = desktop('./package.json');
  const info = new AppInfo({ metadata, config: { productName: 'DeckStage' } });
  const language = { lang: 1033, codepage: 1200 };
  const binary = api.NtExecutable.createEmpty(false, false);
  const table = api.NtExecutableResource.from(binary);
  api.Resource.VersionInfo.create(language.lang, {}, [
    { ...language, values: { ProductName: 'Electron', SquirrelAwareVersion: '1' } },
  ]).outputToResourceEntries(table.entries);
  const data = Uint8Array.of(9, 3, 7);
  table.entries.push({ type: 'INTEGRITY', id: 1, lang: language.lang, codepage: 0, bin: data.buffer });
  table.outputResource(binary);
  const icon = readFileSync(desktop.resolve('./brand/deckstage.ico'));
  const apply = (bytes: Buffer) => desktop('./brand/after-pack.cjs').stamp(api, bytes, icon, info);
  const output = apply(apply(Buffer.from(binary.generate())));
  const entries = api.NtExecutableResource.from(api.NtExecutable.from(output)).entries;
  const [record] = api.Resource.VersionInfo.fromEntries(entries);
  expect(record.getStringValues(language)).toMatchObject({
    FileVersion: metadata.version, ProductVersion: metadata.version, ProductName: 'DeckStage',
    OriginalFilename: 'DeckStage.exe', SquirrelAwareVersion: '1',
  });
  const { fileVersionMS: hi, fileVersionLS: lo } = record.fixedInfo;
  expect([hi >>> 16, hi & 65535, lo >>> 16, lo & 65535].join('.')).toBe(info.getVersionInWeirdWindowsForm());
  const saved = entries.find((entry: { type: string }) => entry.type === 'INTEGRITY');
  expect(new Uint8Array(saved.bin)).toEqual(data);
});
