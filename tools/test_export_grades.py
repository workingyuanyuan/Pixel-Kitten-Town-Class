# 測試成績匯出。資料全是合成的。
import csv
import glob
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'export_grades.py')


class ExportGrades(unittest.TestCase):
    def test_classes_exported_on_one_day_keep_their_own_files(self):
        with tempfile.TemporaryDirectory() as data_dir:
            for class_id, xp in (('class-a', 3), ('class-b', 7)):
                data = {'class_id': class_id, 'students': [{'seat': 1, 'name': '合成 ' + class_id, 'xp': xp}]}
                with open(os.path.join(data_dir, class_id + '.json'), 'w', encoding='utf-8') as f:
                    json.dump(data, f, ensure_ascii=False)
            for class_id in ('class-a', 'class-b'):
                subprocess.run(
                    [sys.executable, SCRIPT, '--class-id', class_id, '--data-dir', data_dir],
                    check=True, stdout=subprocess.DEVNULL)

            for class_id, xp in (('class-a', 3), ('class-b', 7)):
                exported = glob.glob(os.path.join(data_dir, 'export-' + class_id + '-*.csv'))
                self.assertEqual(len(exported), 1)
                with open(exported[0], encoding='utf-8-sig') as f:
                    self.assertIn(f'1,合成 {class_id},{xp},', f.read())
            self.assertEqual(len(glob.glob(os.path.join(data_dir, '*.csv'))), 2)

    @unittest.skipUnless(os.name == 'posix', '需要 POSIX 的檔案大小限制')
    def test_interrupted_reexport_keeps_previous_csv_until_retry(self):
        import resource

        def limit_output():
            resource.setrlimit(resource.RLIMIT_FSIZE, (256, 256))

        with tempfile.TemporaryDirectory() as data_dir:
            root = Path(data_dir)
            source = root / 'class-a.json'
            cmd = [sys.executable, SCRIPT, '--class-id', 'class-a', '--data-dir', data_dir]

            def save_class(xp):
                students = [{'seat': n, 'name': f'合成{n}', 'xp': xp} for n in range(1, 31)]
                source.write_text(json.dumps({'students': students}), encoding='utf-8')

            save_class(3)
            subprocess.run(cmd, check=True, capture_output=True)
            exported, = root.glob('export-class-a-*.csv')
            original = exported.read_bytes()
            self.assertGreater(len(original), 256)

            save_class(7)
            updated_source = source.read_bytes()
            failed = subprocess.run(cmd, capture_output=True, preexec_fn=limit_output)
            self.assertNotEqual(failed.returncode, 0)
            self.assertEqual(exported.read_bytes(), original)
            self.assertEqual(source.read_bytes(), updated_source)
            self.assertEqual(set(root.iterdir()), {source, exported})

            subprocess.run(cmd, check=True, capture_output=True)
            with exported.open(encoding='utf-8-sig', newline='') as f:
                rows = list(csv.DictReader(f))
            self.assertEqual([row['累積分數'] for row in rows], ['7'] * 30)

    def test_bad_second_row_keeps_custom_output(self):
        with tempfile.TemporaryDirectory() as data_dir:
            root = Path(data_dir)
            source = root / 'class-a.json'
            students = [{'seat': 1, 'xp': 7}, {'seat': 2, 'xp': None}]
            source.write_text(json.dumps({'students': students}), encoding='utf-8')
            exported = root / '結算.csv'
            exported.write_bytes(b'previous export')

            failed = subprocess.run(
                [sys.executable, SCRIPT, '--class-id', 'class-a', '--data-dir', data_dir,
                 '--out', str(exported)], capture_output=True)
            self.assertNotEqual(failed.returncode, 0)
            self.assertEqual(exported.read_bytes(), b'previous export')
            self.assertEqual(set(root.iterdir()), {source, exported})

    @unittest.skipUnless(os.name == 'posix', '需要 POSIX 的權限與符號連結')
    def test_reexport_keeps_permissions_and_follows_symlink(self):
        with tempfile.TemporaryDirectory() as data_dir:
            root = Path(data_dir)
            (root / 'class-a.json').write_text(json.dumps({'students': [{'seat': 1, 'xp': 7}]}), encoding='utf-8')
            cmd = [sys.executable, SCRIPT, '--class-id', 'class-a', '--data-dir', data_dir, '--out']
            real, link = root / 'real.csv', root / 'link.csv'

            subprocess.run([*cmd, str(real)], check=True, capture_output=True, preexec_fn=lambda: os.umask(0o022))
            self.assertEqual(real.stat().st_mode & 0o777, 0o644)

            real.write_text('old')
            real.chmod(0o640)
            link.symlink_to(real)
            subprocess.run([*cmd, str(link)], check=True, capture_output=True)
            self.assertTrue(link.is_symlink())
            self.assertIn(',7,', real.read_text(encoding='utf-8-sig'))
            self.assertEqual(real.stat().st_mode & 0o777, 0o640)


if __name__ == '__main__':
    unittest.main()
