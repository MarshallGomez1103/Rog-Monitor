"""What the scanner groups as "other" is listed, so that it can be seen and opened."""
import tempfile
import unittest
from pathlib import Path

from rog_monitor.disk_usage import scan


def write(path: Path, blocks: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b'x' * 4096 * blocks)


def other_of(node: dict) -> dict:
    return next(c for c in node['children'] if c['kind'] == 'other')


class OtherItemsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        write(self.root / 'games' / 'world.pak', 60)
        write(self.root / 'videos' / 'trip.mkv', 40)
        write(self.root / 'mods' / 'a.pak', 9)
        write(self.root / 'mods' / 'b.pak', 8)
        for i in range(6):
            write(self.root / f'note{i}.pdf', 2 + i)

    def test_other_lists_what_it_groups_and_its_folders_can_be_opened(self):
        tree = scan(str(self.root), top_n=2)['tree']
        other = other_of(tree)
        items = other['items']
        self.assertEqual([i['name'] for i in items],
                         ['mods', 'note5.pdf', 'note4.pdf', 'note3.pdf', 'note2.pdf', 'note1.pdf',
                          'note0.pdf'])
        self.assertEqual(sum(i['size'] for i in items), other['size'])
        self.assertEqual(sum(i['mine'] for i in items), other['mine'])
        self.assertEqual(items[0]['kind'], 'dir')
        self.assertEqual([c['name'] for c in items[0]['children']], ['a.pak', 'b.pak'])
        # "count" keeps counting every entry inside: mods, its two files and the six notes
        self.assertEqual(other['count'], 9)

    def test_a_cut_list_keeps_the_biggest_of_the_whole_scan(self):
        other = other_of(scan(str(self.root), top_n=2, max_listed=2)['tree'])
        self.assertEqual([i['name'] for i in other['items']], ['mods', 'note5.pdf'])
        self.assertEqual(other['count'], 9)
        self.assertGreater(other['size'], sum(i['size'] for i in other['items']))


if __name__ == '__main__':
    unittest.main()
