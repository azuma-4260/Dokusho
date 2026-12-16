import tempfile
import unittest
from pathlib import Path
from ocr import inventory, compare

class BookTest(unittest.TestCase):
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

if __name__ == '__main__':
    unittest.main()
