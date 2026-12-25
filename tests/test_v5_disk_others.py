"""What the scanner groups as "other" is listed, so that it can be seen and opened."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor.disk_usage import DiskScanner, _Frame, prune_tree, scan


def write(path: Path, blocks: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b'x' * 4096 * blocks)


def other_of(node: dict) -> dict:
    return next(c for c in node['children'] if c['kind'] == 'other')


def explained(node: dict):
    """(name, % of the folder that has a name, items listed) of every folder with an "other"."""
    kids = node.get('children') or []
    for group in (c for c in kids if c['kind'] == 'other'):
        items = group.get('items', [])
        hidden = group['size'] - sum(i['size'] for i in items)
        yield node['name'], 100 * (node['size'] - hidden) / node['size'], len(items)
        kids = kids + items
    for kid in kids:
        if kid['kind'] == 'dir':
            yield from explained(kid)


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

    def many(self, folders: dict[str, int], **limits) -> dict:
        """{folder: (% explained, items listed)} of folders with that many files of 4 KiB."""
        with tempfile.TemporaryDirectory() as tmp:
            for name, files in folders.items():
                (Path(tmp) / name).mkdir()
                for i in range(files):
                    (Path(tmp) / name / f'{i}.jpg').touch()
            with mock.patch('rog_monitor.disk_usage.allocated_size', return_value=4096):
                tree = scan(tmp, **limits)['tree']
        return {name: (share, listed) for name, share, listed in explained(tree)}

    def test_folders_of_small_files_are_explained_on_a_full_disk(self):
        # over 20 000 grouped files, all of one size
        folders = {f'album{i:03}': 120 for i in range(205)}
        got = self.many({**folders, 'notes': 60})
        self.assertGreater(len(got), 20)
        self.assertEqual({k: v for k, v in got.items() if v[0] < 95}, {})

    def test_a_long_list_stops_once_95_percent_has_a_name(self):
        share, listed = self.many({'cache': 1000})['cache']
        self.assertGreaterEqual(share, 95)
        self.assertLess(listed, 980)

    def test_past_the_limit_the_smallest_folders_lose_their_list(self):
        for limit, small in ((120, 10), (115, 0)):
            got = self.many({'large': 90, 'middle': 60, 'small': 30}, max_listed=limit)
            self.assertEqual({k: v[1] for k, v in got.items()},
                             {'large': 70, 'middle': 40, 'small': small})

    def test_one_huge_folder_keeps_the_start_of_its_list(self):
        with mock.patch('rog_monitor.disk_usage.OTHER_ITEMS_BYTES', 40_000):  # its whole list weighs more
            _share, listed = self.many({'cache': 1000})['cache']
        self.assertGreater(listed, 400)

    def full_disk(self, name_length: int) -> dict:
        """300 folders with 1 000 files of 4 KiB each, closed by the scanner without a real disk."""
        scanner = DiskScanner('/')
        root = _Frame('/', '/', 0, 0)
        for d in range(300):
            frame = _Frame('/d', f'folder{d:03}', 1, 0)
            frame.files, frame.total_files = 1000 * 4096, 1000
            frame.heap = [(4096, i, f'{i:0{name_length}}', True) for i in range(1000)]
            node = scanner._finish(frame)
            root.dirs += node['size']
            root.children.append(node)
        tree = scanner._finish(root)
        prune_tree(tree, scanner.max_nodes)
        return tree

    def test_folders_are_explained_when_a_scan_lists_far_more_than_100_000(self):
        rows = list(explained(self.full_disk(14)))
        self.assertEqual(len(rows), 286)  # the root itself stops at 95 % of its 300 folders
        self.assertEqual([r for r in rows if r[1] < 95], [])

    def test_long_names_never_make_the_result_too_large_to_read(self):
        tree = self.full_disk(120)
        weight = len(json.dumps(tree, separators=(',', ':')))
        self.assertLess(weight, 32 * 1024 * 1024)  # the app drops a longer line and loses the scan
        self.assertGreater(weight, 20 * 1024 * 1024)


if __name__ == '__main__':
    unittest.main()
