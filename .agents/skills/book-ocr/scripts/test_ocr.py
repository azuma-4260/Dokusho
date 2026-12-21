import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from ocr import inventory, compare

OCR_SCRIPT = Path(__file__).with_name('ocr.py')
STRUCTURE_SCRIPT = Path(__file__).resolve().parents[2] / 'book-structure' / 'scripts' / 'run.mjs'


def make_yomi(paragraphs, *, figures=None, tables=None):
    return dict(
        paragraphs=paragraphs,
        figures=figures or [],
        tables=tables or [],
        words=[],
    )


def make_ndl(text, *, width=1000, height=1400):
    lines = [
        dict(text=ln, confidence=0.95, boundingBox=[[0, 0], [10, 0], [10, 10], [0, 10]])
        for ln in text.splitlines() if ln.strip()
    ]
    return dict(text=text, layout=dict(contents=[lines], imginfo=dict(img_width=width, img_height=height)))


class BookTest(unittest.TestCase):
    def test_check_reports_missing_runtime(self):
        with tempfile.TemporaryDirectory() as d:
            runtime = Path(d)/'missing'
            command = [sys.executable, str(OCR_SCRIPT),
                       '--check-environment', '--home', str(runtime)]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('OCR環境に必要なファイルがありません', result.stderr)
            self.assertIn('doku-n25/bin/python', result.stderr)
            self.assertFalse(runtime.exists())

    def test_sequence(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            (folder/'capture-01.png').write_bytes(b'a')
            (folder/'capture-03.png').write_bytes(b'b')
            with self.assertRaisesRegex(ValueError, '欠番'):
                inventory(folder)
            (folder/'capture-02.png').write_bytes(b'a')
            with self.assertRaisesRegex(ValueError, '重複'):
                inventory(folder)
            (folder/'capture-02.png').write_bytes(b'c')
            self.assertEqual(list(inventory(folder)), [1, 2, 3])

    def test_review(self):
        data = dict(paragraphs=[dict(order=2, contents='青'),dict(order=1, contents='空')], figures=[{}], tables=[], words=[])
        result = compare('空\n晴', data)
        self.assertEqual(result['yomi'], '空\n青')
        self.assertTrue(result['diff'])
        self.assertEqual(result['figures'], 1)
        self.assertFalse(compare('空青', data)['diff'])
        self.assertTrue(compare('', dict(paragraphs=[], figures=[], tables=[], words=[]))['empty'])

    def test_locate_book_matches_exact_and_date_prefix(self):
        from ocr import locate_book
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root/'books'/'20261216_架空の本').mkdir(parents=True)
            (root/'books'/'別名').mkdir(parents=True)
            self.assertEqual(locate_book(root, '20261216_架空の本').name, '20261216_架空の本')
            self.assertEqual(locate_book(root, '架空の本').name, '20261216_架空の本')
            self.assertEqual(locate_book(root, '別名').name, '別名')
            (root/'books'/'20261217_架空の本').mkdir(parents=True)
            with self.assertRaisesRegex(ValueError, '複数'):
                locate_book(root, '架空の本')
            with self.assertRaisesRegex(ValueError, '見つかりません'):
                locate_book(root, '存在しない本')

    def test_build_draft_strips_headers_joins_paragraphs_and_extracts_notes(self):
        from ocr import build_draft
        yomi = make_yomi(
            [
                dict(order=1, role='page_header', contents='第一章 テスト 12'),
                dict(order=2, role=None, contents='青い種は\n寒さに強い。'),
                dict(order=3, role='page_header', contents='これは四十文字を超える非常に長い本文でありヘッダ誤分類でも決して消してはいけない文章である。'),
                dict(order=4, role='page_footer', contents='12'),
            ],
            figures=[dict(order=1, box=[0, 0, 200, 200], paragraphs=[dict(order=1, contents='図のラベル')])],
            tables=[dict(order=1, box=[0, 0, 200, 200], cells=[
                dict(row=0, col=0, contents='種類'), dict(row=0, col=1, contents='耐寒'),
                dict(row=1, col=0, contents='青'), dict(row=1, col=1, contents='高'),
            ])],
        )
        ndl = make_ndl('第一章 テスト 12\n青い種は\n寒さに強い。\nこれは四十文字を超える非常に長い本文でありヘッダ誤分類でも決して消してはいけない文章である。\n12')
        draft = build_draft(ndl, yomi)
        self.assertEqual(
            draft['text'],
            '青い種は寒さに強い。\n\nこれは四十文字を超える非常に長い本文でありヘッダ誤分類でも決して消してはいけない文章である。',
        )
        self.assertTrue(any('図のラベル' in n for n in draft['notes']))
        self.assertTrue(any('種類' in n and '耐寒' in n for n in draft['notes']))
        self.assertLessEqual(draft['cross_diff_ratio'], 0.01)

    def test_triage_separates_clean_pages_from_risky_pages(self):
        from ocr import build_draft, triage_page
        # Punctuation-only difference should be auto-accepted
        y_clean = make_yomi([dict(order=1, role=None, contents='青い種は、寒さに強い。畑にまく。')])
        n_clean = make_ndl('青い種は寒さに強い。畑にまく')
        d_clean = build_draft(n_clean, y_clean)
        self.assertEqual(triage_page(n_clean, y_clean, d_clean), [])

        # High disagreement should be flagged
        y_bad = make_yomi([dict(order=1, role=None, contents='青い種は寒さに強い。')])
        n_bad = make_ndl('赤い実が夏に実る全く別の文章がここにある。')
        d_bad = build_draft(n_bad, y_bad)
        reasons_bad = triage_page(n_bad, y_bad, d_bad)
        self.assertTrue(any(r.startswith('high_diff') for r in reasons_bad))

        # Table page should be flagged
        y_tab = make_yomi(
            [dict(order=1, role=None, contents='表の説明。')],
            tables=[dict(order=1, cells=[dict(row=0, col=0, contents='A')])],
        )
        n_tab = make_ndl('表の説明。')
        d_tab = build_draft(n_tab, y_tab)
        self.assertTrue(any(r.startswith('table') for r in triage_page(n_tab, y_tab, d_tab)))

        # Empty page should be flagged
        y_emp = make_yomi([])
        n_emp = make_ndl('')
        d_emp = build_draft(n_emp, y_emp)
        self.assertIn('empty', triage_page(n_emp, y_emp, d_emp))

        # Overlap with previous page should be flagged
        shared = 'これは前のページ末尾と次のページ先頭で完全に重複している三十文字程度の文章です'
        y_ov = make_yomi([dict(order=1, role=None, contents=shared + '。続きの文章。')])
        n_ov = make_ndl(shared + '。続きの文章。')
        d_ov = build_draft(n_ov, y_ov)
        self.assertTrue(any(r.startswith('overlap') for r in triage_page(n_ov, y_ov, d_ov, prev_text='前の文章。' + shared)))

    def _setup_fake_book(self, cwd):
        subprocess.run(['git', 'init', '-q'], cwd=cwd, check=True)
        (cwd/'.gitignore').write_text('/books/\n', encoding='utf8')
        book = cwd/'books'/'20261216_架空'
        png_dir = book/'PNG'
        ndl_dir = book/'OCR'/'dual-v1'/'ndl'
        yomi_dir = book/'OCR'/'dual-v1'/'yomi'
        for p in (png_dir, ndl_dir, yomi_dir):
            p.mkdir(parents=True)

        pages_spec = [
            # Page 1: clean, ends mid-sentence (should join with page 2 via separator_before='')
            ('page-01.png', b'img1',
             make_ndl('第一章 1\n青い種は\n寒さに'),
             make_yomi([dict(order=1, role='page_header', contents='第一章 1'),
                        dict(order=2, role=None, contents='青い種は\n寒さに')])),
            # Page 2: clean, continues sentence and ends with '。'
            ('page-02.png', b'img2',
             make_ndl('第一章 2\n強い。'),
             make_yomi([dict(order=1, role='page_header', contents='第一章 2'),
                        dict(order=2, role=None, contents='強い。')])),
            # Page 3: high disagreement (flagged for review)
            ('page-03.png', b'img3',
             make_ndl('寒い畑には青い種をまく。'),
             make_yomi([dict(order=1, role=None, contents='誤認識された別の文字列です。')])),
            # Page 4: empty (flagged for review)
            ('page-04.png', b'img4',
             make_ndl(''),
             make_yomi([])),
        ]
        hashes = {}
        for name, content, ndl_d, yomi_d in pages_spec:
            (png_dir/name).write_bytes(content)
            h = hashlib.sha256(content).hexdigest()
            hashes[name] = h
            (ndl_dir/f'{h}.json').write_text(json.dumps(ndl_d, ensure_ascii=False), encoding='utf8')
            (yomi_dir/f'{h}.json').write_text(json.dumps(yomi_d, ensure_ascii=False), encoding='utf8')
        return book, hashes

    def test_default_completes_mechanically_preserves_manual_and_passes_downstream(self):
        with tempfile.TemporaryDirectory() as d:
            cwd = Path(d)
            book, hashes = self._setup_fake_book(cwd)

            # Pre-seed an existing hand-verified record for page 1; it must NOT be overwritten
            checked_dir = book/'OCR'/'checked'
            checked_dir.mkdir(parents=True)
            h1 = hashes['page-01.png']
            manual_record = dict(
                source='page-01.png', sha256=h1, text='青い種は寒さに',
                notes=['手修正メモ'], corrections=[], unresolved=[], status='checked',
            )
            (checked_dir/f'{h1}.json').write_text(json.dumps(manual_record, ensure_ascii=False), encoding='utf8')

            # Default run completes all pages mechanically and builds verified outputs in one pass
            r1 = subprocess.run([sys.executable, str(OCR_SCRIPT), '架空'], cwd=cwd, capture_output=True, text=True)
            self.assertEqual(r1.returncode, 0, r1.stderr)
            self.assertEqual(json.loads((checked_dir/f'{h1}.json').read_text(encoding='utf8'))['notes'], ['手修正メモ'])
            c2 = json.loads((checked_dir/f"{hashes['page-02.png']}.json").read_text(encoding='utf8'))
            self.assertEqual((c2['status'], c2['verification']), ('checked', 'auto'))
            c3 = json.loads((checked_dir/f"{hashes['page-03.png']}.json").read_text(encoding='utf8'))
            self.assertEqual((c3['status'], c3['verification']), ('checked', 'auto-flagged'))
            self.assertTrue(any('要確認理由' in n for n in c3['notes']))
            triage = json.loads((book/'OCR'/'dual-v1'/'triage.json').read_text(encoding='utf8'))
            self.assertEqual(triage['auto_flagged'], 2)
            self.assertEqual([it['number'] for it in triage['review_items']], [3, 4])
            self.assertTrue((book/'OCR'/'text.txt').exists())
            self.assertTrue((book/'OCR'/'source-map.json').exists())

            # Downstream run.mjs must pass OCR input validation and stop only at missing map.json
            r_down = subprocess.run(['node', str(STRUCTURE_SCRIPT), '架空'], cwd=cwd, capture_output=True, text=True)
            self.assertNotEqual(r_down.returncode, 0)
            self.assertIn('map.json', r_down.stderr + r_down.stdout)

            # Spot-fix flagged pages afterwards via --use-ndl, --blank, --apply - and --build
            r2 = subprocess.run(
                [sys.executable, str(OCR_SCRIPT), '架空', '--use-ndl', '3', '--blank', '4', '--build'],
                cwd=cwd, capture_output=True, text=True,
            )
            self.assertEqual(r2.returncode, 0, r2.stderr)
            self.assertEqual((book/'OCR'/'text.txt').read_text(encoding='utf8'), '青い種は寒さに強い。\n\n寒い畑には青い種をまく。')
            smap = json.loads((book/'OCR'/'source-map.json').read_text(encoding='utf8'))
            self.assertEqual(smap['unit'], 'Unicode code point')
            self.assertEqual([im['separator_before'] for im in smap['images']], ['', '', '\n\n', ''])

            patch = json.dumps([dict(number=3, text='寒い畑には青い種をまくのだ。', corrections=[dict(before='。', after='のだ。', reason='原画像')])], ensure_ascii=False)
            r3 = subprocess.run(
                [sys.executable, str(OCR_SCRIPT), '架空', '--apply', '-', '--build'],
                input=patch, cwd=cwd, capture_output=True, text=True,
            )
            self.assertEqual(r3.returncode, 0, r3.stderr)
            self.assertIn('まくのだ。', (book/'OCR'/'text.txt').read_text(encoding='utf8'))

    def test_strict_mode_pauses_flagged_pages_until_resolved(self):
        with tempfile.TemporaryDirectory() as d:
            cwd = Path(d)
            book, _ = self._setup_fake_book(cwd)
            r1 = subprocess.run([sys.executable, str(OCR_SCRIPT), '架空', '--strict'], cwd=cwd, capture_output=True, text=True)
            self.assertEqual(r1.returncode, 0, r1.stderr)
            self.assertFalse((book/'OCR'/'text.txt').exists())
            triage = json.loads((book/'OCR'/'dual-v1'/'triage.json').read_text(encoding='utf8'))
            self.assertEqual(triage['needs_review'], 2)
            self.assertEqual([it['number'] for it in triage['review_items']], [3, 4])

            # --build fails while pending pages remain
            r_fail = subprocess.run([sys.executable, str(OCR_SCRIPT), '架空', '--build'], cwd=cwd, capture_output=True, text=True)
            self.assertNotEqual(r_fail.returncode, 0)

            r_stat = subprocess.run([sys.executable, str(OCR_SCRIPT), '架空', '--status'], cwd=cwd, capture_output=True, text=True)
            self.assertEqual(r_stat.returncode, 0, r_stat.stderr)
            self.assertIn('要確認: 2', r_stat.stdout)

            # Resolving pending pages allows --build to succeed and pass downstream
            r2 = subprocess.run(
                [sys.executable, str(OCR_SCRIPT), '架空', '--approve', '3', '--blank', '4', '--build'],
                cwd=cwd, capture_output=True, text=True,
            )
            self.assertEqual(r2.returncode, 0, r2.stderr)
            self.assertIn('要確認: 0', r2.stdout)
            r_down = subprocess.run(['node', str(STRUCTURE_SCRIPT), '架空'], cwd=cwd, capture_output=True, text=True)
            self.assertNotEqual(r_down.returncode, 0)
            self.assertIn('map.json', r_down.stderr + r_down.stdout)

    def test_blank_page_between_text_pages_inserts_paragraph_separator_and_patch_keeps_sync(self):
        with tempfile.TemporaryDirectory() as d:
            cwd = Path(d)
            subprocess.run(['git', 'init', '-q'], cwd=cwd, check=True)
            (cwd/'.gitignore').write_text('/books/\n', encoding='utf8')
            book = cwd/'books'/'20261221_白紙挟み'
            png_dir = book/'PNG'
            ndl_dir = book/'OCR'/'dual-v1'/'ndl'
            yomi_dir = book/'OCR'/'dual-v1'/'yomi'
            for p in (png_dir, ndl_dir, yomi_dir):
                p.mkdir(parents=True)

            pages_spec = [
                ('page-01.PNG', b'p1', make_ndl('第一章の末尾。'), make_yomi([dict(order=1, role=None, contents='第一章の末尾。')])),
                ('page-02.PNG', b'p2', make_ndl(''), make_yomi([])),
                ('page-03.PNG', b'p3', make_ndl('第二章の冒頭。'), make_yomi([dict(order=1, role=None, contents='第二章の冒頭。')])),
            ]
            for name, content, ndl_d, yomi_d in pages_spec:
                (png_dir/name).write_bytes(content)
                h = hashlib.sha256(content).hexdigest()
                (ndl_dir/f'{h}.json').write_text(json.dumps(ndl_d, ensure_ascii=False), encoding='utf8')
                (yomi_dir/f'{h}.json').write_text(json.dumps(yomi_d, ensure_ascii=False), encoding='utf8')

            r1 = subprocess.run([sys.executable, str(OCR_SCRIPT), '白紙挟み'], cwd=cwd, capture_output=True, text=True)
            self.assertEqual(r1.returncode, 0, r1.stderr)
            self.assertEqual((book/'OCR'/'text.txt').read_text(encoding='utf8'), '第一章の末尾。\n\n第二章の冒頭。')
            smap = json.loads((book/'OCR'/'source-map.json').read_text(encoding='utf8'))
            self.assertEqual([im['separator_before'] for im in smap['images']], ['', '', '\n\n'])

            patch = json.dumps([dict(number=3, text='第二章の改訂冒頭。')], ensure_ascii=False)
            r2 = subprocess.run(
                [sys.executable, str(OCR_SCRIPT), '白紙挟み', '--apply', '-'],
                input=patch, cwd=cwd, capture_output=True, text=True,
            )
            self.assertEqual(r2.returncode, 0, r2.stderr)
            self.assertEqual((book/'OCR'/'text.txt').read_text(encoding='utf8'), '第一章の末尾。\n\n第二章の改訂冒頭。')

            bad_patch = json.dumps([dict(number=3, notes='not-a-list')], ensure_ascii=False)
            r_bad = subprocess.run(
                [sys.executable, str(OCR_SCRIPT), '白紙挟み', '--apply', '-'],
                input=bad_patch, cwd=cwd, capture_output=True, text=True,
            )
            self.assertNotEqual(r_bad.returncode, 0)

            ws_patch = json.dumps([
                dict(number=1, text='   '),
                dict(number=3, text='\n'),
            ], ensure_ascii=False)
            r_ws = subprocess.run(
                [sys.executable, str(OCR_SCRIPT), '白紙挟み', '--apply', '-', '--build'],
                input=ws_patch, cwd=cwd, capture_output=True, text=True,
            )
            self.assertNotEqual(r_ws.returncode, 0)

if __name__ == '__main__':
    unittest.main()
