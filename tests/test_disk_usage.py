"""Disk space scanner (disk_usage.py) on synthetic temp trees only."""

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from rog_monitor import disk_usage
from rog_monitor.disk_usage import (DiskScanner, ScanError, allocated_size, extension_of,
                                    is_virtual, prune_tree, scan)


def write(path: Path, size: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # contenido real (no sparse) para que st_blocks refleje el tamaño
    path.write_bytes(b'x' * size)


def find(node, name):
    for child in node.get('children', []):
        if child['name'] == name:
            return child
    return None


class Helpers(unittest.TestCase):
    def test_extension_rules(self):
        self.assertEqual(extension_of('a.TXT'), 'txt')
        self.assertEqual(extension_of('archive.tar.gz'), 'gz')
        for name in ('.bashrc', 'noext', 'trailing.', 'weird.ext-with-dash', 'x.' + 'a' * 11):
            with self.subTest(name=name):
                self.assertEqual(extension_of(name), '')

    def test_virtual_prefixes_match_whole_components(self):
        self.assertTrue(is_virtual('/proc'))
        self.assertTrue(is_virtual('/sys/class'))
        self.assertFalse(is_virtual('/process'))
        self.assertFalse(is_virtual('/home/run'))

    def test_allocated_size_prefers_blocks(self):
        self.assertEqual(allocated_size(mock.Mock(st_blocks=8, st_size=1)), 4096)
        st = mock.Mock(spec=['st_size'], st_size=123)
        self.assertEqual(allocated_size(st), 123)

    def test_prune_keeps_biggest_folders_expanded(self):
        tree = {'name': 'r', 'size': 100, 'kind': 'dir', 'children': [
            {'name': 'big', 'size': 70, 'kind': 'dir', 'children': [
                {'name': 'a', 'size': 40, 'kind': 'file'}, {'name': 'b', 'size': 30, 'kind': 'file'}]},
            {'name': 'small', 'size': 30, 'kind': 'dir', 'children': [
                {'name': 'c', 'size': 20, 'kind': 'file'}, {'name': 'd', 'size': 10, 'kind': 'file'}]},
        ]}
        self.assertEqual(prune_tree(tree, 5), 5)
        self.assertEqual(len(find(tree, 'big')['children']), 2)
        small = find(tree, 'small')
        self.assertEqual(small['children'], [])
        self.assertTrue(small['collapsed'])


class ScanTree(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / 'root'
        write(self.root / 'big.bin', 200_000)
        write(self.root / 'docs' / 'a.txt', 10_000)
        write(self.root / 'docs' / 'b.TXT', 20_000)
        write(self.root / 'docs' / 'deep' / 'deeper' / 'c.log', 50_000)
        (self.root / 'empty').mkdir()

    def test_sizes_are_allocated_bytes_and_match_lstat_sum(self):
        result = scan(str(self.root))
        expected = 0
        for dirpath, dirnames, filenames in os.walk(self.root):
            expected += allocated_size(os.lstat(dirpath))
            for name in filenames:
                expected += allocated_size(os.lstat(os.path.join(dirpath, name)))
        self.assertEqual(result['total_bytes'], expected)
        self.assertEqual(result['tree']['size'], expected)
        self.assertEqual(result['files'], 4)
        self.assertEqual(result['dirs'], 5)
        self.assertFalse(result['partial'])
        self.assertIsNone(result['stop_reason'])
        self.assertEqual(result['root'], os.path.realpath(self.root))
        docs = find(result['tree'], 'docs')
        self.assertEqual(docs['files'], 3)
        self.assertEqual(docs['dirs'], 2)
        self.assertEqual(result['top_files'][0]['path'], str(Path(os.path.realpath(self.root)) / 'big.bin'))
        exts = {row['ext']: row for row in result['extensions']}
        self.assertEqual(exts['txt']['count'], 2)
        self.assertEqual(exts['bin']['count'], 1)
        # el tamaño de cada carpeta es la suma de sus hijos más sus propios bloques
        self.assertGreaterEqual(docs['size'], sum(c['size'] for c in docs['children']))
        json.dumps(result)  # serializable

    def test_children_sorted_by_size(self):
        tree = scan(str(self.root))['tree']
        sizes = [c['size'] for c in tree['children'] if c['kind'] != 'other']
        self.assertEqual(sizes, sorted(sizes, reverse=True))
        self.assertEqual(tree['children'][0]['name'], 'big.bin')

    def test_symlink_loop_is_not_followed(self):
        os.symlink(self.root, self.root / 'docs' / 'loop')
        os.symlink(self.root / 'big.bin', self.root / 'link-to-big')
        os.symlink(self.root / 'missing', self.root / 'dangling')
        result = scan(str(self.root))
        self.assertFalse(result['partial'])
        self.assertEqual(result['files'], 7)  # 4 archivos + 3 enlaces contados como enlaces
        loop = find(find(result['tree'], 'docs'), 'loop')
        self.assertEqual(loop['kind'], 'file')
        self.assertLess(find(result['tree'], 'link-to-big')['size'], 200_000)

    def test_root_symlink_is_resolved_once(self):
        alias = self.root.parent / 'alias'
        os.symlink(self.root, alias)
        self.assertEqual(scan(str(alias))['root'], os.path.realpath(self.root))

    def test_hardlinks_count_once(self):
        os.link(self.root / 'big.bin', self.root / 'docs' / 'big-again.bin')
        result = scan(str(self.root))
        self.assertEqual(result['hardlinks_skipped'], 1)
        self.assertEqual([f['path'].endswith('big.bin') for f in result['top_files']].count(True), 1)

    def test_permission_error_is_counted_simulated(self):
        locked = str(self.root / 'docs' / 'deep')
        real_scandir = os.scandir

        def fake_scandir(path):
            if os.fspath(path) == locked:
                raise PermissionError(13, 'Permission denied', path)
            return real_scandir(path)

        with mock.patch.object(disk_usage.os, 'scandir', side_effect=fake_scandir):
            result = scan(str(self.root))
        self.assertEqual(result['errors']['permission'], 1)
        self.assertEqual(result['error_samples'][0]['path'], locked)
        self.assertEqual(result['files'], 3)  # c.log quedó dentro de la carpeta bloqueada
        self.assertFalse(result['partial'])

    @unittest.skipIf(hasattr(os, 'geteuid') and os.geteuid() == 0, 'root ignores directory permissions')
    def test_permission_error_is_counted_real_chmod(self):
        locked = self.root / 'docs' / 'deep'
        locked.chmod(0)
        self.addCleanup(locked.chmod, 0o755)
        result = scan(str(self.root))
        self.assertEqual(result['errors']['permission'], 1)

    def test_other_filesystem_is_skipped(self):
        other = os.path.join(os.path.realpath(self.root), 'docs')
        real = disk_usage._entry_stat

        def fake(entry):
            st = real(entry)
            if entry.path == other:
                values = list(st)
                values[2] = st.st_dev + 1  # st_dev
                return os.stat_result(values)
            return st

        with mock.patch.object(disk_usage, '_entry_stat', side_effect=fake):
            result = scan(str(self.root))
        self.assertEqual(result['skipped']['mount_count'], 1)
        self.assertEqual(result['skipped']['mounts'], [other])
        self.assertIsNone(find(result['tree'], 'docs'))
        self.assertEqual(result['files'], 1)

    def test_virtual_roots_are_skipped_inside_and_refused_as_root(self):
        real_root = os.path.realpath(self.root)
        result = scan(str(self.root), virtual_roots=(os.path.join(real_root, 'docs'),))
        self.assertEqual(result['skipped']['virtual'], [os.path.join(real_root, 'docs')])
        with self.assertRaises(ScanError) as ctx:
            scan('/proc')
        self.assertEqual(ctx.exception.reason, 'virtual_fs')

    def test_bad_roots(self):
        with self.assertRaises(ScanError) as ctx:
            scan(str(self.root / 'nope'))
        self.assertEqual(ctx.exception.reason, 'missing')
        with self.assertRaises(ScanError) as ctx:
            scan(str(self.root / 'big.bin'))
        self.assertEqual(ctx.exception.reason, 'not_directory')

    def test_top_n_groups_the_rest_as_other(self):
        many = self.root / 'many'
        for i in range(30):
            write(many / f'f{i:02d}.dat', 4096 * (i + 1))
        for i in range(3):
            write(many / f'sub{i}' / 'x.dat', 100)
        result = scan(str(self.root), top_n=5)
        node = find(result['tree'], 'many')
        self.assertEqual(len(node['children']), 6)
        other = node['children'][-1]
        self.assertEqual(other['kind'], 'other')
        kept = node['children'][:5]
        self.assertEqual([c['name'] for c in kept], ['f29.dat', 'f28.dat', 'f27.dat', 'f26.dat', 'f25.dat'])
        # 25 archivos + 3 carpetas (cada una con 1 archivo) caen en "other"
        self.assertEqual(other['count'], 25 + 3 * 2)
        self.assertEqual(node['size'], sum(c['size'] for c in node['children']) + os.lstat(many).st_blocks * 512)

    def test_max_depth_truncates_children(self):
        tree = scan(str(self.root), max_depth=2)['tree']
        deep = find(find(tree, 'docs'), 'deep')
        self.assertTrue(deep['truncated'])
        self.assertEqual(deep['children'], [])
        self.assertGreater(deep['size'], 50_000)

    def test_entry_budget_returns_partial_tree(self):
        many = self.root / 'many'
        for i in range(600):
            write(many / f'{i}.dat', 10)
        result = scan(str(self.root), max_entries=300)
        self.assertTrue(result['partial'])
        self.assertEqual(result['stop_reason'], 'entries')
        self.assertLess(result['entries'], 610)
        self.assertGreater(result['total_bytes'], 0)

    def test_time_budget(self):
        ticks = iter(range(0, 10_000, 5))
        result = scan(str(self.root), max_seconds=3, clock=lambda: next(ticks))
        self.assertTrue(result['partial'])
        self.assertEqual(result['stop_reason'], 'time')

    def test_cancel_and_progress(self):
        calls = {'n': 0}
        seen = []

        def cancel():
            calls['n'] += 1
            return calls['n'] > 2

        result = scan(str(self.root), cancel=cancel, progress=seen.append, progress_interval=0)
        self.assertTrue(result['partial'])
        self.assertEqual(result['stop_reason'], 'cancelled')
        self.assertTrue(seen)
        self.assertEqual(seen[-1]['type'], 'progress')
        self.assertIn('entries', seen[-1])

    def test_deep_tree_has_no_recursion_limit(self):
        # más profundo que el límite de recursión por defecto (1000)
        path = str(self.root / 'chain')
        try:
            os.mkdir(path)
            for _ in range(1100):
                path += '/d'
                os.mkdir(path)
        except OSError:
            self.skipTest('filesystem refuses very long paths')
        result = scan(str(self.root), max_depth=4)
        self.assertGreaterEqual(result['dirs'], 1100)
        self.assertFalse(result['partial'])

    def test_max_nodes_caps_output(self):
        for i in range(40):
            write(self.root / f'd{i}' / 'f.bin', 100 + i)
        result = scan(str(self.root), top_n=50, max_nodes=10)

        def count(node):
            return 1 + sum(count(c) for c in node.get('children', []))

        self.assertLessEqual(count(result['tree']), 10)


class Cli(unittest.TestCase):
    def test_cli_prints_result_and_error_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            write(Path(tmp) / 'a.bin', 5000)
            out = io.StringIO()
            with redirect_stdout(out):
                code = disk_usage.main(['--root', tmp, '--nice', '0'])
            self.assertEqual(code, 0)
            lines = [json.loads(line) for line in out.getvalue().splitlines()]
            self.assertEqual(lines[-1]['type'], 'result')
            self.assertTrue(all(line['type'] == 'progress' for line in lines[:-1]))
            out = io.StringIO()
            with redirect_stdout(out):
                code = disk_usage.main(['--root', os.path.join(tmp, 'missing'), '--nice', '0', '--no-progress'])
            self.assertEqual(code, 2)
            err = json.loads(out.getvalue())
            self.assertEqual((err['type'], err['reason']), ('error', 'missing'))

    def test_cli_signal_handler_cancels(self):
        captured = {}

        def grab(signum, handler):
            captured[signum] = handler

        def fake_scan(self):
            before = self.cancel()
            captured[disk_usage.signal.SIGTERM](disk_usage.signal.SIGTERM, None)
            return {'type': 'result', 'before': before, 'after': self.cancel()}

        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(disk_usage.signal, 'signal', side_effect=grab), \
                mock.patch.object(DiskScanner, 'scan', autospec=True, side_effect=fake_scan):
            out = io.StringIO()
            with redirect_stdout(out):
                disk_usage.main(['--root', tmp, '--nice', '0'])
        line = json.loads(out.getvalue())
        self.assertEqual((line['before'], line['after']), (False, True))
        self.assertIn(disk_usage.signal.SIGINT, captured)


if __name__ == '__main__':
    unittest.main()
