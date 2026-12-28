import assert from 'node:assert/strict';
import fs from 'node:fs';

const cases = fs.readFileSync(new URL('./cases.txt', import.meta.url), 'utf8').split(/\r?\n/)
  .filter(row => row && !row.startsWith('#')).map(row => row.split('|'));
const expected = new Map(cases);
assert.equal(expected.size, 62, '固定用例数量发生变化或存在重复');
assert.equal(cases.length, expected.size);
for (let n = 1; n <= 8; n++) {
  const rows = cases.filter(([name]) => name.startsWith('D0' + n + ' '));
  assert.ok(rows.some(([, reason]) => !reason) && rows.some(([, reason]) => reason), '缺少正反对照 D0' + n);
}

// 逐项核查 Node 的原始 TAP。原版反例必须命中具体断言，超时或异常不能替代已知失败。
export function check(tap, status, baseline) {
  assert.ok(tap.startsWith('TAP version 13\n') && /# duration_ms [\d.]+\n$/.test(tap), '空日志或缺尾');
  assert.doesNotMatch(tap, /# (SKIP|TODO)\b|^Bail out!|^# .*"event":"界面异常"/m);
  const rows = [...tap.matchAll(/^(not ok|ok) (\d+) - (.+)$/gm)];
  assert.equal(rows.length, expected.size, '用例总数错误');
  const metrics = {};
  const seen = new Set();
  const failures = [];
  for (const [i, match] of rows.entries()) {
    const [, verdict, sequence, name] = match;
    assert.equal(Number(sequence), i + 1);
    assert.ok(expected.has(name) && !seen.has(name), '重复或未知用例 ' + name);
    seen.add(name);
    const reason = expected.get(name);
    const failed = verdict === 'not ok';
    const id = name.slice(0, 3);
    metrics[id] ??= { pass: 0, fail: 0 };
    metrics[id][failed ? 'fail' : 'pass']++;
    if (failed) failures.push(name);
    if (baseline) {
      if (failed) {
        const block = tap.slice(match.index, rows[i + 1]?.index)
          .split('\n  ...')[0];
        assert.ok(reason && block.includes("code: 'ERR_ASSERTION'") &&
          block.includes(reason.replace(/^\*/, '')), '对照失败或失败原因不符 ' + name);
      } else {
        assert.ok(!reason || reason.startsWith('*'), '原版反例未复现 ' + name);
      }
    }
  }
  const fail = failures.length;
  const pass = rows.length - fail;
  const summary = { tests: rows.length, pass, fail, cancelled: 0, skipped: 0, todo: 0 };
  assert.deepEqual(tap.match(/^1\.\.\d+$/gm), ['1..' + rows.length]);
  for (const [key, value] of Object.entries(summary)) {
    assert.deepEqual(tap.match(new RegExp('^# ' + key + ' .+$', 'gm')), ['# ' + key + ' ' + value]);
  }
  assert.equal(status, fail ? 1 : 0, '进程退出状态与结果不一致');
  return { ...summary, metrics, failures };
}
