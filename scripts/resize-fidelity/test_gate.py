"""检查采集器与校验器的退出协议。此处不启动 Electron，也不代替原画复测。"""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check
import run
sys.path.pop(0)


class GateTest(unittest.TestCase):
    def test_preflight_uses_identical_interpreter(self):
        code, report = run.invoke_checker('--preflight')
        self.assertEqual((code, report['status']), (0, 'ready'))
        self.assertEqual(report['interpreter'], sys.executable)
        self.assertTrue(report['pillow'])

    def test_preflight_stops_before_collection(self):
        for status, content in [(1, b''), (0, b'{}'), (0, b'{"status":"ready"}'),
                                (3, b'{"status":"tool_error","error":"PIL"}')]:
            child = subprocess.CompletedProcess([], status, content, b'')
            with self.subTest(status=status, content=content), patch.object(subprocess, 'run', return_value=child), \
                    patch.object(run, 'collect') as collect, contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(run.main(None), 3)
                collect.assert_not_called()

    def test_missing_records(self):
        with tempfile.TemporaryDirectory() as td:
            code, report = run.invoke_checker(Path(td))
        self.assertEqual((code, report['status']), (2, 'invalid'))

    def test_no_empty_report_or_false_pass(self):
        # 捕获异常退出、空结果、残缺 JSON、退出码错配以及缺少原证的通过声明。
        for status, content in [(1, b''), (0, b'{'), (0, b'{"status":"blocked"}'), (0, b'{"status":"pass"}')]:
            with self.subTest(status=status, content=content), tempfile.TemporaryDirectory() as td:
                responses = [
                    subprocess.CompletedProcess([], 0, json.dumps(dict(status='ready', interpreter=sys.executable,
                                                                        pillow='test')).encode(), b''),
                    subprocess.CompletedProcess([], status, content, b''),
                ]
                with patch.object(subprocess, 'run', side_effect=responses), \
                        patch.object(run, 'collect', return_value=Path(td)), contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(run.main(None), 3)
                self.assertEqual(json.loads((Path(td) / 'report.json').read_text())['status'], 'tool_error')

    def test_reference_and_phase_are_independent(self):
        check.preflight()
        image = check.Image.new('RGBA', (2, 2), (1, 2, 3, 255))
        exact = check.regression(image, image, image)
        self.assertFalse(check.regression_flags(exact))
        self.assertFalse(check.frames_differ(['a', 'a']))
        self.assertFalse(check.drift(dict.fromkeys(check.POINTS, 'a'), ['a']))
        self.assertTrue(check.frames_differ(['a', 'b']))
        self.assertEqual(check.drift(dict.fromkeys(check.POINTS, 'a'), []), ['漏合成回调'])
        self.assertEqual(check.drift(dict.fromkeys(check.POINTS, 'a'), ['b', 'a']), ['首个合成回调与晚取不同'])
        changed = image.copy()
        changed.putpixel((1, 1), (1, 2, 3, 254))
        error = check.regression(image, changed, image)
        self.assertEqual((error['added'], error['peak'], error['addedBox']), (1, 1, (1, 1, 2, 2)))


if __name__ == '__main__':
    unittest.main()
