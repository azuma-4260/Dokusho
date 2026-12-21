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
import sys
import tempfile
import unicodedata

HEADER_FOOTER_ROLES = ('page_header', 'page_footer')
HEADER_FOOTER_MAX_CHARS = 40
END_PUNCTS = set('。！？!?」』）)】…―—')
NEW_PARA_PREFIXES = ('\u3000', ' ', '「', '『', '（', '・', '●', '■', '◆')
VALID_SEPARATORS = ('', '\n', '\n\n')
CHECKED_STATUSES = ('checked', '照合済み')


def _norm(text):
    return ''.join(unicodedata.normalize('NFKC', text or '').split())


def _norm_no_punct(text):
    return ''.join(
        c for c in unicodedata.normalize('NFKC', text or '')
        if not c.isspace() and unicodedata.category(c)[0] not in ('P', 'S', 'Z', 'C')
    )


def locate_book(root, query):
    if not query or '/' in query or '\\' in query or query in ('.', '..'):
        raise ValueError('books直下の書名またはフォルダ名を指定してください')
    books_dir = root / 'books'
    if books_dir.is_symlink() or not books_dir.is_dir():
        raise ValueError('books フォルダを確認してください')
    dirs = [p for p in sorted(books_dir.iterdir()) if p.is_dir() and not p.is_symlink()]
    q_norm = unicodedata.normalize('NFC', query)
    exact = [p for p in dirs if unicodedata.normalize('NFC', p.name) == q_norm]
    matches = exact or [
        p for p in dirs
        if unicodedata.normalize('NFC', re.sub(r'^\d{8}_', '', p.name)) == q_norm
    ]
    if not matches:
        raise ValueError(f'一致する書籍フォルダが見つかりません: {query}')
    if len(matches) > 1:
        names = ', '.join(p.name for p in matches)
        raise ValueError(f'複数の候補があります: {names}')
    return matches[0]


def inventory(folder):
    pages, seen = {}, {}
    for path in folder.iterdir():
        if path.suffix.lower() != '.png':
            continue
        match = re.search(r'(\d+)$', path.stem)
        if not match or path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1:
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
    a, b = [_norm(s) for s in (ndl, yomi)]
    diff = [dict(offset=[i, j, k, l], ndl=a[i:j], yomi=b[k:l])
            for op, i, j, k, l in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
            if op != 'equal']
    return dict(ndl=ndl, yomi=yomi, diff=diff, empty=not (a and b),
                figures=len(data['figures']), tables=len(data['tables']))


def _extract_figure_notes(yomi_data):
    notes = []
    for idx, fig in enumerate(yomi_data.get('figures') or [], 1):
        paras = sorted(fig.get('paragraphs') or [], key=lambda p: p.get('order', 0))
        parts = [re.sub(r'\s+', ' ', (p.get('contents') or '').strip()) for p in paras]
        parts = [p for p in parts if p]
        if parts:
            notes.append(f'[図{idx}] ' + ' / '.join(parts))
    return notes


def _extract_table_notes(yomi_data):
    notes = []
    for idx, tab in enumerate(yomi_data.get('tables') or [], 1):
        rows = {}
        for cell in tab.get('cells') or []:
            r = cell.get('row', 0)
            c = cell.get('col', 0)
            txt = re.sub(r'\s+', ' ', (cell.get('contents') or '').strip())
            rows.setdefault(r, []).append((c, txt))
        formatted = []
        for r in sorted(rows):
            cols = [txt for _, txt in sorted(rows[r], key=lambda item: item[0]) if txt]
            if cols:
                formatted.append(' | '.join(cols))
        if formatted:
            notes.append(f'[表{idx}] ' + ' ; '.join(formatted))
    return notes


def _strip_hf_from_ndl(ndl_text, hf_norms):
    kept = []
    for ln in (ndl_text or '').splitlines():
        ln_n = _norm(ln)
        if not ln_n:
            continue
        if any(
            ln_n == hf
            or (len(ln_n) >= 2 and ln_n in hf)
            or (len(hf) >= 3 and hf in ln_n and len(ln_n) <= len(hf) + 4)
            for hf in hf_norms
        ):
            continue
        kept.append(ln.strip())
    return '\n'.join(kept)


def _figure_area_ratio(ndl_data, yomi_data):
    imginfo = (ndl_data.get('layout') or {}).get('imginfo') or {}
    iw = imginfo.get('img_width') or 0
    ih = imginfo.get('img_height') or 0
    if iw <= 0 or ih <= 0:
        return 0.0
    area = iw * ih
    total = 0.0
    for fig in yomi_data.get('figures') or []:
        box = fig.get('box')
        if box and len(box) == 4:
            total += max(0, box[2] - box[0]) * max(0, box[3] - box[1]) / area
    return round(total, 4)


def build_draft(ndl_data, yomi_data):
    paras = sorted(yomi_data.get('paragraphs') or [], key=lambda p: p.get('order', 0))
    hf_norms = []
    body_paras = []
    first_role = None
    for p in paras:
        raw = (p.get('contents') or '').strip()
        if not raw:
            continue
        norm_len = len(_norm(raw))
        if p.get('role') in HEADER_FOOTER_ROLES and norm_len <= HEADER_FOOTER_MAX_CHARS:
            hf_norms.append(_norm(raw))
            continue
        joined = re.sub(r'\r?\n', '', raw).strip()
        if joined:
            if first_role is None:
                first_role = p.get('role')
            body_paras.append(joined)

    yomi_text = '\n\n'.join(body_paras)
    ndl_clean = _strip_hf_from_ndl(ndl_data.get('text') or '', hf_norms)

    yn = _norm_no_punct(yomi_text)
    nn = _norm_no_punct(ndl_clean)
    if not yn and not nn:
        cross_diff_ratio = 0.0
    else:
        cross_diff_ratio = round(1.0 - difflib.SequenceMatcher(None, nn, yn, autojunk=False).ratio(), 4)

    if (not yn and nn) or (len(nn) >= 20 and len(yn) < len(nn) * 0.2):
        text = ndl_clean
        draft_source = 'ndl'
    else:
        text = yomi_text
        draft_source = 'yomi'

    notes = _extract_figure_notes(yomi_data) + _extract_table_notes(yomi_data)
    return dict(
        text=text,
        yomi_text=yomi_text,
        ndl_text=ndl_clean,
        draft_source=draft_source,
        notes=notes,
        cross_diff_ratio=cross_diff_ratio,
        first_role=first_role,
        figures=len(yomi_data.get('figures') or []),
        tables=len(yomi_data.get('tables') or []),
        fig_area_ratio=_figure_area_ratio(ndl_data, yomi_data),
    )


def _boundary_overlap(prev_text, cur_text, *, min_chars=25):
    a = _norm_no_punct(prev_text)[-200:]
    b = _norm_no_punct(cur_text)[:200]
    if len(a) < min_chars or len(b) < min_chars:
        return 0
    match = difflib.SequenceMatcher(None, a, b, autojunk=False).find_longest_match(0, len(a), 0, len(b))
    if match.size >= min_chars and (len(a) - (match.a + match.size)) <= 20 and match.b <= 20:
        return match.size
    return 0


def triage_page(ndl_data, yomi_data, draft, *, diff_threshold=0.10, prev_text=''):
    reasons = []
    yn = _norm_no_punct(draft['yomi_text'])
    nn = _norm_no_punct(draft['ndl_text'])
    if not yn or not nn:
        reasons.append('empty')
    elif draft['cross_diff_ratio'] > diff_threshold:
        reasons.append(f"high_diff({draft['cross_diff_ratio']:.2f})")
    if draft['tables'] > 0:
        reasons.append(f"table({draft['tables']})")
    if draft['figures'] > 0 and (len(yn) < 120 or draft['fig_area_ratio'] >= 0.40):
        reasons.append(f"figure_dominant({draft['figures']})")
    overlap = _boundary_overlap(prev_text, draft['text']) if prev_text else 0
    if overlap:
        reasons.append(f'overlap({overlap})')
    return reasons


def _compact_diffs(draft_text, alt_text, *, max_items=8, context=15):
    a = _norm(draft_text)
    b = _norm(alt_text)
    items = []
    for op, i, j, k, l in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if op == 'equal':
            continue
        da, db = a[i:j], b[k:l]
        if not _norm_no_punct(da) and not _norm_no_punct(db):
            continue
        left = a[max(0, i - context):i]
        right = a[j:min(len(a), j + context)]
        items.append(dict(context=f'{left}[{da}→{db}]{right}', draft=da, alt=db))
        if len(items) >= max_items:
            break
    return items


def _infer_separator(index, prev_text, cur_text, first_role=None):
    if index == 0:
        return ''
    prev_s = prev_text.rstrip()
    cur_s = cur_text.lstrip()
    if not prev_s or not cur_s:
        return ''
    if first_role == 'section_headings':
        return '\n\n'
    if cur_text.startswith(NEW_PARA_PREFIXES):
        return '\n\n'
    if prev_s[-1] in END_PUNCTS:
        return '\n\n'
    return ''


def _is_protected_checked(record):
    if not isinstance(record, dict):
        return False
    ver = record.get('verification')
    if ver == 'image':
        return True
    if ver is None and record.get('status') in CHECKED_STATUSES and record.get('unresolved') == []:
        return True
    return False


def _parse_page_numbers(spec, max_page):
    if not spec:
        return set()
    nums = set()
    for part in spec.split(','):
        part = part.strip()
        if not part:
            continue
        if '-' in part:
            lo_s, hi_s = part.split('-', 1)
            lo, hi = int(lo_s), int(hi_s)
            if lo < 1 or hi > max_page or lo > hi:
                raise ValueError(f'ページ番号の範囲が不正です: {part}')
            nums.update(range(lo, hi + 1))
        else:
            n = int(part)
            if n < 1 or n > max_page:
                raise ValueError(f'ページ番号が範囲外です: {n}')
            nums.add(n)
    return nums


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    tmp.replace(path)


def save_text(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(text, encoding='utf8')
    tmp.replace(path)


def uncached_pages(pages, cache):
    return [(p, h) for p, h in pages.values() if not (cache / (h + '.json')).exists()]


def run(engine, pages, output, env, home, *, timeout=None):
    ndl = engine == 'ndl'
    cache = output / engine
    cache.mkdir(exist_ok=True)
    missing = uncached_pages(pages, cache)
    print(engine, '処理予定', len(missing), flush=True)
    for start in range(0, len(missing), 10):
        with tempfile.TemporaryDirectory(dir=output) as tmp:
            inp, out = Path(tmp) / 'input', Path(tmp) / 'out'
            inp.mkdir()
            out.mkdir()
            batch = missing[start:start + 10]
            for i, (p, h) in enumerate(batch):
                copy = inp / f'p{i}.png'
                shutil.copyfile(p, copy)
                if hashlib.sha256(copy.read_bytes()).hexdigest() != h:
                    raise ValueError('処理中に画像が変更された')
            if ndl:
                cwd = home / 'doku-ndl25/src'
                cmd = [home / 'doku-n25/bin/python', 'ocr.py', '--sourcedir', inp, '--output', out]
            else:
                cwd = home / 'doku-local25'
                cmd = [home / 'doku-y25/bin/yomitoku', inp, '--lite', '--device', 'cpu', '--format', 'json', '--outdir', out]
            with (output / (engine + '.log')).open('a') as log:
                subprocess.run(cmd, cwd=cwd, env=env, stdout=log, stderr=log,
                               check=True, timeout=timeout)
            for i, (_, h) in enumerate(batch):
                raw = out / (f'p{i}.json' if ndl else f'input_p{i}_p1.json')
                data = json.loads(raw.read_text(encoding='utf8'))
                if ndl:
                    data = dict(text=(out / f'p{i}.txt').read_text(encoding='utf8'), layout=data)
                else:
                    compare('', data)
                save(cache / (h + '.json'), data)


def check_environment(home, env):
    required = ('doku-n25/bin/python', 'doku-ndl25/src/ocr.py', 'doku-y25/bin/yomitoku')
    missing = [str(home / path) for path in required if not (home / path).is_file()]
    if missing:
        raise ValueError('OCR環境に必要なファイルがありません\n' + '\n'.join(missing))

    fixture = Path(__file__).with_name('fixture-0001.png')
    digest = hashlib.sha256(fixture.read_bytes()).hexdigest()
    pages = {1: (fixture, digest)}
    output = Path(tempfile.mkdtemp(prefix='dokusho-ocr-check-'))
    for engine in ('ndl', 'yomi'):
        try:
            run(engine, pages, output, env, home, timeout=120)
            data = json.loads((output / engine / (digest + '.json')).read_text(encoding='utf8'))
            recognized = data['text'] if engine == 'ndl' else compare('', data)['yomi']
            if '今日は晴れです' not in ''.join(recognized.split()):
                raise ValueError('見本の文字列を認識できませんでした')
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
            raise ValueError(f'{engine} の事前確認に失敗しました。ログ {output / (engine + ".log")}\n{error}') from error
    shutil.rmtree(output)
    print('架空のPNGで両エンジンの出力を確認しました', flush=True)


def require_environment(parser, home, env):
    try:
        check_environment(home, env)
    except (OSError, ValueError) as error:
        setup = Path(__file__).resolve().parent.parent / 'setup.md'
        parser.exit(1, f'{error}\n環境準備: {setup}\n')


def _load_existing_separators(ocr_dir):
    smap_path = ocr_dir / 'source-map.json'
    if not smap_path.is_file():
        return {}
    try:
        raw = json.loads(smap_path.read_text(encoding='utf8'))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(raw, dict) or not isinstance(raw.get('images'), list):
        return {}
    mapping = {}
    prev_sha = None
    for row in raw['images']:
        sha = row.get('sha256')
        sep = row.get('separator_before')
        if sha and sep in VALID_SEPARATORS:
            mapping[(prev_sha, sha)] = sep
        prev_sha = sha
    return mapping


def verify_outputs(book, pages):
    ocr_dir = book / 'OCR'
    text = (ocr_dir / 'text.txt').read_text(encoding='utf8')
    if not text.strip():
        raise ValueError('OCR/text.txt が空です')
    smap = json.loads((ocr_dir / 'source-map.json').read_text(encoding='utf8'))
    if smap.get('unit') != 'Unicode code point' or smap.get('origin') != 0 or smap.get('end_exclusive') is not True:
        raise ValueError('source-map.json のヘッダが不正です')
    images = smap.get('images')
    if not isinstance(images, list) or len(images) != len(pages):
        raise ValueError('source-map.json の件数が入力PNGと一致しません')
    pos = 0
    for idx, ((n, (path, sha)), row) in enumerate(zip(pages.items(), images)):
        sep = row.get('separator_before')
        if sep not in VALID_SEPARATORS or (idx == 0 and sep != ''):
            raise ValueError(f'separator_before が不正です: 画像 {n}')
        if text[pos:pos + len(sep)] != sep:
            raise ValueError(f'区切り文字が text.txt と一致しません: 画像 {n}')
        pos += len(sep)
        continued = row.get('continued')
        if (
            row.get('number') not in (None, n)
            or row.get('checked') not in (None, f'checked/{sha}.json')
            or (continued not in (None, False) and not (continued is True and idx > 0 and sep == ''))
            or row.get('source') != path.name
            or row.get('sha256') != sha
            or row.get('start') != pos
        ):
            raise ValueError(f'source-map.json の位置または識別子が不一致です: 画像 {n}')
        end = row.get('end')
        if not isinstance(end, int) or end < pos or end > len(text):
            raise ValueError(f'source-map.json の終了位置が不正です: 画像 {n}')
        rec = json.loads((ocr_dir / 'checked' / f'{sha}.json').read_text(encoding='utf8'))
        if (
            rec.get('source') != path.name
            or rec.get('sha256') != sha
            or rec.get('status') not in CHECKED_STATUSES
            or rec.get('unresolved') != []
            or not isinstance(rec.get('notes'), list)
            or not isinstance(rec.get('corrections'), list)
            or rec.get('text') != text[pos:end]
        ):
            raise ValueError(f'checked JSON が text.txt または契約と一致しません: 画像 {n}')
        pos = end
    if pos != len(text):
        raise ValueError('source-map.json が text.txt の末尾と一致しません')


def build_outputs(book, pages, output):
    ocr_dir = book / 'OCR'
    checked_dir = ocr_dir / 'checked'
    existing_seps = _load_existing_separators(ocr_dir)

    pending = []
    records = []
    for n, (path, sha) in pages.items():
        cpath = checked_dir / f'{sha}.json'
        if not cpath.is_file():
            pending.append((n, ['missing_checked']))
            continue
        rec = json.loads(cpath.read_text(encoding='utf8'))
        if rec.get('status') not in CHECKED_STATUSES or rec.get('unresolved') != []:
            pending.append((n, rec.get('unresolved') or [rec.get('status', 'pending')]))
            continue
        records.append((n, path.name, sha, rec))

    if pending:
        summary = ', '.join(f'{n}({"/".join(map(str, rs))})' for n, rs in pending[:20])
        more = f' 他{len(pending) - 20}件' if len(pending) > 20 else ''
        raise ValueError(f'未確定ページが {len(pending)} 件あります: {summary}{more}')

    chunks = []
    images = []
    pos = 0
    prev_text = ''
    prev_nonempty_text = ''
    had_blank_since_prev = False
    prev_sha = None
    for idx, (n, source, sha, rec) in enumerate(records):
        cur_text = rec.get('text') or ''
        explicit_sep = rec.get('separator_before')
        if explicit_sep in VALID_SEPARATORS and (idx > 0 or explicit_sep == ''):
            sep = explicit_sep
        elif _is_protected_checked(rec) and (prev_sha, sha) in existing_seps:
            sep = existing_seps[(prev_sha, sha)]
        elif not cur_text.strip():
            sep = ''
        elif had_blank_since_prev and prev_nonempty_text:
            sep = '\n\n'
        else:
            first_role = None
            yomi_file = output / 'yomi' / f'{sha}.json'
            if yomi_file.is_file():
                yomi_d = json.loads(yomi_file.read_text(encoding='utf8'))
                for p in sorted(yomi_d.get('paragraphs') or [], key=lambda x: x.get('order', 0)):
                    raw = (p.get('contents') or '').strip()
                    if not raw:
                        continue
                    if p.get('role') in HEADER_FOOTER_ROLES and len(_norm(raw)) <= HEADER_FOOTER_MAX_CHARS:
                        continue
                    first_role = p.get('role')
                    break
            sep = _infer_separator(idx, prev_text, cur_text, first_role=first_role)

        if idx == 0:
            sep = ''
        chunks.append(sep)
        pos += len(sep)
        start = pos
        chunks.append(cur_text)
        pos += len(cur_text)
        end = pos
        images.append(dict(
            number=n,
            source=source,
            sha256=sha,
            checked=f'checked/{sha}.json',
            separator_before=sep,
            continued=(idx > 0 and sep == '' and bool(prev_text.strip()) and bool(cur_text.strip())),
            start=start,
            end=end,
        ))
        prev_text = cur_text
        if cur_text.strip():
            prev_nonempty_text = cur_text
            had_blank_since_prev = False
        elif prev_nonempty_text:
            had_blank_since_prev = True
        prev_sha = sha

    full_text = ''.join(chunks)
    if not full_text.strip():
        raise ValueError('本文が空のため text.txt を作成できません')

    save_text(ocr_dir / 'text.txt', full_text)
    save(ocr_dir / 'source-map.json', {
        'unit': 'Unicode code point',
        'origin': 0,
        'end_exclusive': True,
        'images': images,
    })
    verify_outputs(book, pages)


def _refresh_triage(book, pages, output):
    checked_dir = book / 'OCR' / 'checked'
    triage_path = output / 'triage.json'
    prior_items = {}
    if triage_path.is_file():
        try:
            old = json.loads(triage_path.read_text(encoding='utf8'))
            for it in old.get('review_items') or []:
                prior_items[it.get('sha256')] = it
        except (OSError, json.JSONDecodeError):
            pass

    counts = dict(auto=0, auto_flagged=0, image=0, pending=0)
    remaining = []
    for n, (path, sha) in pages.items():
        cpath = checked_dir / f'{sha}.json'
        if not cpath.is_file():
            counts['pending'] += 1
            continue
        rec = json.loads(cpath.read_text(encoding='utf8'))
        if rec.get('status') in CHECKED_STATUSES and rec.get('unresolved') == []:
            ver = rec.get('verification')
            if ver == 'auto':
                counts['auto'] += 1
            elif ver == 'auto-flagged':
                counts['auto_flagged'] += 1
                item = prior_items.get(sha) or dict(
                    number=n,
                    source=path.name,
                    sha256=sha,
                    image_path=str(path.relative_to(book.parent.parent)),
                    reasons=['auto_flagged'],
                    draft_text=rec.get('text') or '',
                    notes=rec.get('notes') or [],
                )
                remaining.append(item)
            else:
                counts['image'] += 1
        else:
            counts['pending'] += 1
            item = prior_items.get(sha) or dict(
                number=n,
                source=path.name,
                sha256=sha,
                image_path=str(path.relative_to(book.parent.parent)),
                reasons=rec.get('unresolved') or ['pending'],
                draft_text=rec.get('text') or '',
                notes=rec.get('notes') or [],
            )
            remaining.append(item)

    triage = dict(
        book=book.name,
        total_pages=len(pages),
        auto_checked=counts['auto'],
        auto_flagged=counts['auto_flagged'],
        image_verified=counts['image'],
        needs_review=counts['pending'],
        review_items=remaining,
    )
    save(triage_path, triage)
    return triage


def apply_updates(book, pages, output, *, approve_spec, blank_spec, use_ndl_spec, apply_path):
    checked_dir = book / 'OCR' / 'checked'
    checked_dir.mkdir(parents=True, exist_ok=True)
    max_page = len(pages)
    approve_nums = _parse_page_numbers(approve_spec, max_page)
    blank_nums = _parse_page_numbers(blank_spec, max_page)
    ndl_nums = _parse_page_numbers(use_ndl_spec, max_page)

    overlap_flags = (approve_nums & blank_nums) | (approve_nums & ndl_nums) | (blank_nums & ndl_nums)
    if overlap_flags:
        raise ValueError(f'同じページに複数の操作を指定できません: {sorted(overlap_flags)}')

    def load_or_init(n):
        path, sha = pages[n]
        cpath = checked_dir / f'{sha}.json'
        if cpath.is_file():
            return cpath, json.loads(cpath.read_text(encoding='utf8'))
        return cpath, dict(
            number=n, source=path.name, sha256=sha,
            text='', notes=[], corrections=[], unresolved=[],
            status='pending', verification='pending',
        )

    for n in sorted(approve_nums):
        cpath, rec = load_or_init(n)
        rec['status'] = 'checked'
        rec['verification'] = 'image'
        rec['unresolved'] = []
        save(cpath, rec)

    for n in sorted(blank_nums):
        cpath, rec = load_or_init(n)
        rec['text'] = ''
        rec['status'] = 'checked'
        rec['verification'] = 'image'
        rec['unresolved'] = []
        if not any('白紙' in str(x) for x in rec.get('notes') or []):
            rec.setdefault('notes', []).append('白紙または本文なし（原画像確認）')
        save(cpath, rec)

    for n in sorted(ndl_nums):
        path, sha = pages[n]
        ndl_file = output / 'ndl' / f'{sha}.json'
        yomi_file = output / 'yomi' / f'{sha}.json'
        if not ndl_file.is_file():
            raise ValueError(f'NDL出力が見つかりません: 画像 {n}')
        ndl_d = json.loads(ndl_file.read_text(encoding='utf8'))
        yomi_d = json.loads(yomi_file.read_text(encoding='utf8')) if yomi_file.is_file() else dict(paragraphs=[], figures=[], tables=[])
        draft = build_draft(ndl_d, yomi_d)
        cpath, rec = load_or_init(n)
        rec['text'] = draft['ndl_text']
        rec['status'] = 'checked'
        rec['verification'] = 'image'
        rec['unresolved'] = []
        rec.setdefault('corrections', []).append(dict(reason='NDL出力を採用（原画像確認）'))
        save(cpath, rec)

    if apply_path:
        raw_text = sys.stdin.read() if apply_path == '-' else Path(apply_path).read_text(encoding='utf8')
        payload = json.loads(raw_text)
        patches = payload if isinstance(payload, list) else [payload]
        sha_to_num = {sha: n for n, (_, sha) in pages.items()}
        for patch in patches:
            if not isinstance(patch, dict):
                raise ValueError('パッチ要素はオブジェクトである必要があります')
            if 'number' in patch:
                n = int(patch['number'])
                if n not in pages:
                    raise ValueError(f'パッチのページ番号が範囲外です: {n}')
            elif 'sha256' in patch and patch['sha256'] in sha_to_num:
                n = sha_to_num[patch['sha256']]
            else:
                raise ValueError('パッチには number または sha256 が必要です')
            cpath, rec = load_or_init(n)
            for key in ('text', 'notes', 'corrections', 'separator_before'):
                if key in patch:
                    if key == 'text' and not isinstance(patch[key], str):
                        raise ValueError(f'text は文字列である必要があります: 画像 {n}')
                    if key in ('notes', 'corrections') and not isinstance(patch[key], list):
                        raise ValueError(f'{key} は配列である必要があります: 画像 {n}')
                    if key == 'separator_before' and (
                        patch[key] not in VALID_SEPARATORS or (n == 1 and patch[key] != '')
                    ):
                        raise ValueError(f'separator_before が不正です: 画像 {n}')
                    rec[key] = patch[key]
            if 'unresolved' in patch:
                if not isinstance(patch['unresolved'], list):
                    raise ValueError(f'unresolved は配列である必要があります: 画像 {n}')
                rec['unresolved'] = patch['unresolved']
            else:
                rec['unresolved'] = []
            if 'status' in patch:
                if not isinstance(patch['status'], str):
                    raise ValueError(f'status は文字列である必要があります: 画像 {n}')
                rec['status'] = patch['status']
            else:
                rec['status'] = 'checked' if rec['unresolved'] == [] else 'pending'
            rec['verification'] = 'image' if rec['status'] in CHECKED_STATUSES else 'pending'
            save(cpath, rec)

    return _refresh_triage(book, pages, output)


def print_status(book, pages, output):
    triage = _refresh_triage(book, pages, output)
    ocr_dir = book / 'OCR'
    has_files = (ocr_dir / 'text.txt').is_file() and (ocr_dir / 'source-map.json').is_file()
    if not has_files:
        text_state = '未作成'
    else:
        try:
            verify_outputs(book, pages)
            text_state = '作成済み'
        except (OSError, ValueError, json.JSONDecodeError):
            text_state = '要再ビルド'
    print(
        f"対象: {book.name} | 全{triage['total_pages']}枚 | "
        f"機械確定: {triage['auto_checked']} | 警告付き確定: {triage['auto_flagged']} | "
        f"原画像照合: {triage['image_verified']} | 要確認: {triage['needs_review']} | "
        f"text.txt: {text_state}"
    )
    if triage['review_items']:
        label = '要確認ページ' if triage['needs_review'] else '警告付き確定ページ'
        items = ', '.join(f"{it['number']}({'/'.join(it['reasons'])})" for it in triage['review_items'])
        print(f"{label}: {items}")
        print(f"詳細: {output.relative_to(book.parent.parent) / 'triage.json'}")


def main():
    parser = argparse.ArgumentParser(description='Dokusho 書籍OCR・自動ドラフト・トリアージ・ビルドツール')
    parser.add_argument('book', nargs='?', help='books/ 直下の書名またはフォルダ名')
    parser.add_argument('--check-environment', action='store_true', help='架空のPNGでOCR環境だけ確認する')
    parser.add_argument('--strict', action='store_true', help='要確認ページを保留にして原画像照合を待つ（既定は完全機械処理でビルドまで完了）')
    parser.add_argument('--diff-threshold', type=float, default=0.10, help='両エンジン不一致で要確認とする閾値 (既定: 0.10)')
    parser.add_argument('--approve', help='機械ドラフトのまま原画像確認OKとするページ番号 (例: 5,12-14)')
    parser.add_argument('--blank', help='白紙として空文字確定するページ番号 (例: 81)')
    parser.add_argument('--use-ndl', help='NDL出力を採用して確定するページ番号 (例: 14)')
    parser.add_argument('--apply', help='修正パッチJSONファイルパス (標準入力は -)')
    parser.add_argument('--build', action='store_true', help='OCR/text.txt と OCR/source-map.json を生成・検証する')
    parser.add_argument('--status', action='store_true', help='OCR処理せずに現在の進捗だけ表示する')
    default_home = Path.home() / 'Library' / 'Application Support' / 'Dokusho' / 'ocr-v1'
    parser.add_argument('--home', type=Path, default=os.environ.get('HOME_OCR') or default_home)
    args = parser.parse_args()

    if args.check_environment == bool(args.book):
        parser.error('書籍フォルダ名または --check-environment の一方を指定')
    home = args.home.expanduser().resolve()
    env = dict(os.environ, HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', OMP_NUM_THREADS='4')
    if args.check_environment:
        require_environment(parser, home, env)
        return

    root = Path.cwd()
    try:
        book = locate_book(root, args.book)
    except ValueError as error:
        parser.exit(1, f'{error}\n')

    ocr_dir = book / 'OCR'
    output = ocr_dir / 'dual-v1'
    checked_dir = ocr_dir / 'checked'
    for p in (book / 'PNG', output, checked_dir):
        if p.resolve() != p or subprocess.run(['git', 'check-ignore', '-q', str(p) + '/']).returncode:
            parser.error('入力と出力はGit管理外の実ディレクトリに限定')
    if subprocess.check_output(['git', 'ls-files', '--', 'books/']):
        parser.error('booksに追跡済みファイルあり')

    pages = inventory(book / 'PNG')
    for target in (output, checked_dir):
        if target.exists() and any(p.is_symlink() for p in target.rglob('*')):
            parser.error('出力先にリンクあり')

    if args.status:
        print_status(book, pages, output)
        return

    has_patch = any((args.approve, args.blank, args.use_ndl, args.apply))
    if has_patch or args.build:
        try:
            triage = None
            if has_patch:
                triage = apply_updates(
                    book, pages, output,
                    approve_spec=args.approve,
                    blank_spec=args.blank,
                    use_ndl_spec=args.use_ndl,
                    apply_path=args.apply,
                )
            should_build = args.build or (triage is not None and triage['needs_review'] == 0)
            if should_build:
                build_outputs(book, pages, output)
                print(f'ビルド・検証完了: {ocr_dir.relative_to(root)}/text.txt')
            print_status(book, pages, output)
        except (OSError, ValueError, json.JSONDecodeError) as error:
            parser.exit(1, f'{error}\n')
        return

    engines = ('ndl', 'yomi')
    if any(uncached_pages(pages, output / engine) for engine in engines):
        require_environment(parser, home, env)
    output.mkdir(parents=True, exist_ok=True)
    checked_dir.mkdir(parents=True, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        jobs = [pool.submit(run, engine, pages, output, env, home) for engine in engines]
        for job in jobs:
            job.result()
    if inventory(book / 'PNG') != pages:
        raise ValueError('処理中に入力が変更された')

    rows = []
    review_items = []
    counts = dict(auto=0, auto_flagged=0, image=0, pending=0)
    prev_text = ''
    for n, (path, h) in pages.items():
        ndl_d = json.loads((output / 'ndl' / (h + '.json')).read_text(encoding='utf8'))
        yomi_d = json.loads((output / 'yomi' / (h + '.json')).read_text(encoding='utf8'))
        result = compare(ndl_d['text'], yomi_d)
        rows.append(dict(number=n, source=path.name, sha256=h, **result))

        cpath = checked_dir / f'{h}.json'
        existing = json.loads(cpath.read_text(encoding='utf8')) if cpath.is_file() else None
        if _is_protected_checked(existing):
            counts['image'] += 1
            prev_text = existing.get('text') or ''
            continue

        draft = build_draft(ndl_d, yomi_d)
        reasons = triage_page(ndl_d, yomi_d, draft, diff_threshold=args.diff_threshold, prev_text=prev_text)
        prev_text = draft['text']

        if not reasons:
            record = dict(
                number=n, source=path.name, sha256=h,
                text=draft['text'], notes=draft['notes'],
                corrections=[], unresolved=[],
                status='checked', verification='auto',
            )
            save(cpath, record)
            counts['auto'] += 1
        else:
            alt_text = draft['ndl_text'] if draft['draft_source'] == 'yomi' else draft['yomi_text']
            item = dict(
                number=n,
                source=path.name,
                sha256=h,
                image_path=str(path.relative_to(root)),
                reasons=reasons,
                cross_diff_ratio=draft['cross_diff_ratio'],
                draft_source=draft['draft_source'],
                draft_text=draft['text'],
                notes=draft['notes'],
            )
            if draft['cross_diff_ratio'] > 0.35 or 'empty' in reasons:
                item['alt_text'] = alt_text
            else:
                item['diffs'] = _compact_diffs(draft['text'], alt_text)
            review_items.append(item)

            if args.strict:
                record = dict(
                    number=n, source=path.name, sha256=h,
                    text=draft['text'], notes=draft['notes'],
                    corrections=[], unresolved=reasons,
                    status='pending', verification='pending',
                )
                save(cpath, record)
                counts['pending'] += 1
            else:
                notes = list(draft['notes'])
                notes.append('機械自動確定（要確認理由: ' + ', '.join(reasons) + '）')
                record = dict(
                    number=n, source=path.name, sha256=h,
                    text=draft['text'], notes=notes,
                    corrections=[], unresolved=[],
                    status='checked', verification='auto-flagged',
                )
                save(cpath, record)
                counts['auto_flagged'] += 1

    save(output / 'review.json', rows)
    save(output / 'triage.json', dict(
        book=book.name,
        total_pages=len(pages),
        auto_checked=counts['auto'],
        auto_flagged=counts['auto_flagged'],
        image_verified=counts['image'],
        needs_review=counts['pending'],
        review_items=review_items,
    ))

    if counts['pending'] == 0:
        build_outputs(book, pages, output)
        print(f'ビルド・検証完了: {ocr_dir.relative_to(root)}/text.txt')
    print_status(book, pages, output)


if __name__ == '__main__':
    main()
