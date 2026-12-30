import argparse
import json
import csv
import sys
import os
import re
import datetime
import tempfile
from contextlib import contextmanager

sys.stdout.reconfigure(encoding='utf-8')
sys.stderr.reconfigure(encoding='utf-8')

def get_config():
    config_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'js', 'config.js')
    with open(config_path, 'r', encoding='utf-8') as f:
        content = f.read()

    max_level = int(re.search(r'MAX_LEVEL:\s*(\d+)', content).group(1))
    xp_per_level = int(re.search(r'XP_PER_LEVEL:\s*(\d+)', content).group(1))
    titles = re.findall(r"'(.*?)'", re.search(r'LEVEL_TITLES:\s*\[(.*?)\]', content, re.DOTALL).group(1))

    return max_level, xp_per_level, titles

@contextmanager
def atomic_csv(out_path):
    # 在同一個檔案系統寫完並關檔，才一次取代上次匯出的成績。捷徑（符號連結）要更新它指到的檔案。
    out_path = os.path.realpath(out_path)
    out_dir = os.path.dirname(out_path)
    os.makedirs(out_dir, exist_ok=True)
    # 暫存檔預設只有本人可讀：沿用舊檔的權限，新檔用系統預設。舊檔唯讀或被鎖住時在這裡就失敗。
    try:
        with open(out_path, 'r+b') as old:
            mode = os.fstat(old.fileno()).st_mode & 0o777
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        mode = 0o666 & ~umask
    tmp = tempfile.NamedTemporaryFile(
        mode='w', encoding='utf-8-sig', newline='', dir=out_dir,
        prefix='.export-', suffix='.tmp.csv', delete=False)
    try:
        with tmp:
            yield tmp
        os.chmod(tmp.name, mode)
        os.replace(tmp.name, out_path)
    except BaseException:
        os.unlink(tmp.name)
        raise

def main():
    parser = argparse.ArgumentParser(description="匯出結算成績")
    parser.add_argument('--class-id', default='class-data', help='班級 ID (預設: class-data)')
    parser.add_argument('--data-dir', default='data/11501', help='資料目錄 (預設: data/11501)')
    parser.add_argument('--out', help='輸出 CSV 檔案路徑 (預設: <data-dir>/export-<班級>-YYYY-MM-DD.csv)')
    args = parser.parse_args()

    class_id = args.class_id
    data_dir = args.data_dir
    
    tz = datetime.timezone(datetime.timedelta(hours=8))
    now = datetime.datetime.now(tz)
    date_str = now.strftime("%Y-%m-%d")
    
    out_path = args.out
    if not out_path:
        out_path = os.path.join(data_dir, f"export-{class_id}-{date_str}.csv")
        
    data_path = os.path.join(data_dir, f"{class_id}.json")
    if not os.path.exists(data_path):
        print(f"錯誤：找不到資料檔 {data_path}", file=sys.stderr)
        sys.exit(1)
        
    with open(data_path, 'r', encoding='utf-8') as f:
        data = json.load(f)
        
    max_level, xp_per_level, titles = get_config()
    
    students = data.get('students', [])
    students.sort(key=lambda x: x.get('seat', 0))
    
    with atomic_csv(out_path) as f:
        writer = csv.writer(f)
        writer.writerow(['座號', '姓名', '累積分數', '等級', '稱號', '平時成績加分'])
        
        for s in students:
            seat = s.get('seat', '')
            name = s.get('name', '')
            if not name:
                name = str(seat)
            xp = s.get('xp', 0)
            
            level = min(max_level, xp // xp_per_level)
            
            if level < len(titles):
                title = titles[level]
            else:
                title = titles[-1] if titles else ""
                
            writer.writerow([seat, name, xp, level, title, level])
            
    print(f"已成功匯出成績至 {out_path}")

if __name__ == '__main__':
    try:
        main()
    except OSError as exc:
        sys.exit(f"成績匯出失敗：{exc}")
