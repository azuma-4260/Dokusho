import argparse
import concurrent.futures
import difflib
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unicodedata


def inventory(folder):
    pages, seen = {}, {}
    for path in folder.iterdir():
        if path.suffix.lower() != '.png':
            continue
        match = re.search(r'(\d+)$', path.stem)
        if not match or path.is_symlink() or not path.is_file():
            raise ValueError(f'入力名またはファイル形式を確認: {path.name}')
        n = int(match[1])
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if n in pages or digest in seen:
            raise ValueError(f'重複: {n}, {seen.get(digest, n)}')
        pages[n] = (path, digest)
        seen[digest] = n
    if not pages:
        raise ValueError('PNGなし')
    for expected, n in enumerate(sorted(pages), 1):
        if n != expected:
            raise ValueError(f'欠番または開始番号を確認: {expected} → {n}')
    return dict(sorted(pages.items()))


def compare(ndl, data):
    yomi = '\n'.join(p['contents'] or '' for p in sorted(data['paragraphs'], key=lambda p: p['order']))
    a, b = [''.join(unicodedata.normalize('NFKC', s).split()) for s in (ndl, yomi)]
    diff = [dict(offset=[i, j, k, l], ndl=a[i:j], yomi=b[k:l])
            for op, i, j, k, l in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
            if op != 'equal']
    return dict(ndl=ndl, yomi=yomi, diff=diff, empty=not (a and b),
                figures=len(data['figures']), tables=len(data['tables']))


def save(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf8')
    tmp.replace(path)


def run(engine, pages, output, env, home):
    ndl = engine == 'ndl'
    cache = output / engine
    cache.mkdir(exist_ok=True)
    missing = [(p, h) for p, h in pages.values() if not (cache / (h+'.json')).exists()]
    print(engine, '処理予定', len(missing), flush=True)
    for start in range(0, len(missing), 10):
        with tempfile.TemporaryDirectory(dir=output) as tmp:
            inp, out = Path(tmp)/'input', Path(tmp)/'out'
            inp.mkdir()
            out.mkdir()
            batch = missing[start:start+10]
            for i, (p, h) in enumerate(batch):
                copy = inp/f'p{i}.png'
                shutil.copyfile(p, copy)
                if hashlib.sha256(copy.read_bytes()).hexdigest() != h:
                    raise ValueError('処理中に画像が変更された')
            if ndl:
                cwd = home/'doku-ndl25/src'
                cmd = [home/'doku-n25/bin/python', 'ocr.py', '--sourcedir', inp, '--output', out]
            else:
                cwd = home/'doku-local25'
                cmd = [home/'doku-y25/bin/yomitoku', inp, '--lite', '--device', 'cpu', '--format', 'json', '--outdir', out]
            with (output/(engine+'.log')).open('a') as log:
                subprocess.run(cmd, cwd=cwd, env=env, stdout=log, stderr=log, check=True)
            for i, (_, h) in enumerate(batch):
                raw = out/(f'p{i}.json' if ndl else f'input_p{i}_p1.json')
                data = json.loads(raw.read_text())
                if ndl:
                    data = dict(text=(out/f'p{i}.txt').read_text(), layout=data)
                else:
                    compare('', data)
                save(cache/(h+'.json'), data)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('book')
    parser.add_argument('--home', type=Path, required=True)
    args = parser.parse_args()
    root = Path.cwd()
    book = root/'books'/args.book
    output = book/'OCR'/'dual-v1'
    if not args.book or Path(args.book).name != args.book or args.book in ('.','..'):
        parser.error('books直下のフォルダ名を指定')
    for p in (book/'PNG', output):
        if p.resolve() != p or subprocess.run(['git','check-ignore','-q',str(p)+'/']).returncode:
            parser.error('入力と出力はGit管理外の実ディレクトリに限定')
    if subprocess.check_output(['git','ls-files','--','books/']):
        parser.error('booksに追跡済みファイルあり')
    pages = inventory(book/'PNG')
    output.mkdir(parents=True, exist_ok=True)
    if any(p.is_symlink() for p in output.rglob('*')):
        parser.error('出力先にリンクあり')
    env = dict(os.environ, HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', OMP_NUM_THREADS='4')
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        jobs = [pool.submit(run, e, pages, output, env, args.home.resolve()) for e in ('ndl','yomi')]
        for job in jobs:
            job.result()
    if inventory(book/'PNG') != pages:
        raise ValueError('処理中に入力が変更された')
    rows = []
    for n, (path, h) in pages.items():
        a, b = [json.loads((output/e/(h+'.json')).read_text()) for e in ('ndl','yomi')]
        result = compare(a['text'], b)
        rows.append(dict(number=n, source=path.name, sha256=h, **result))
    save(output/'review.json', rows)
    print('照合待ち',len(rows),'空欄を含む画像',sum(r['empty'] for r in rows))

if __name__ == '__main__':
    main()
