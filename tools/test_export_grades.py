# 測試成績匯出。資料全是合成的。
import glob
import json
import os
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


if __name__ == '__main__':
    unittest.main()
