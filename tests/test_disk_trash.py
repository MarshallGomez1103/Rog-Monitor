"""disk_trash.py: moves one item of the scanned folder to the trash, never deletes it."""

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from rog_monitor import disk_trash
from rog_monitor.disk_trash import TrashError, move_to_trash, validate


@unittest.skipIf(os.name == 'nt' or disk_trash.IS_MAC, 'freedesktop trash (Linux)')
class LinuxTrash(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(os.path.realpath(tmp.name))
        self.data = base / 'data'
        self.root = base / 'scan'
        (self.root / 'Videos').mkdir(parents=True)
        (self.root / 'Videos' / 'old movie.mkv').write_bytes(b'x' * 4096)
        (self.root / 'Videos' / 'keep.mkv').write_bytes(b'y')
        (self.root / 'Projects' / 'build').mkdir(parents=True)
        (self.root / 'Projects' / 'build' / 'a.o').write_bytes(b'z')
        env = mock.patch.dict(os.environ, {'XDG_DATA_HOME': str(self.data)})
        env.start()
        self.addCleanup(env.stop)

    def trash_dir(self):
        return self.data / 'Trash'

    def test_file_goes_to_the_home_trash_with_a_trashinfo(self):
        target = str(self.root / 'Videos' / 'old movie.mkv')
        out = move_to_trash(target, str(self.root))
        self.assertTrue(out['ok'])
        self.assertFalse(os.path.exists(target))
        moved = self.trash_dir() / 'files' / 'old movie.mkv'
        self.assertEqual(moved.read_bytes(), b'x' * 4096)
        info = (self.trash_dir() / 'info' / 'old movie.mkv.trashinfo').read_text()
        self.assertTrue(info.startswith('[Trash Info]\n'))
        self.assertIn('Path=' + target.replace(' ', '%20') + '\n', info)
        self.assertRegex(info, r'DeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n')
        self.assertTrue((self.root / 'Videos' / 'keep.mkv').exists())

    def test_folder_goes_whole_and_names_do_not_collide(self):
        move_to_trash(str(self.root / 'Projects' / 'build'), str(self.root))
        (self.root / 'Projects' / 'build').mkdir()
        move_to_trash(str(self.root / 'Projects' / 'build'), str(self.root))
        files = sorted(p.name for p in (self.trash_dir() / 'files').iterdir())
        self.assertEqual(files, ['build', 'build.2'])
        self.assertTrue((self.trash_dir() / 'files' / 'build' / 'a.o').exists())
        self.assertTrue((self.trash_dir() / 'info' / 'build.2.trashinfo').exists())

    def test_refusals(self):
        root = str(self.root)
        cases = {
            'outside_root': [root, os.path.dirname(root), '/etc/passwd'],
            'invalid_path': ['', root + '/Videos/../Videos/keep.mkv', root + '/Videos/', root + '/a\0b'],
            'not_absolute': ['Videos/keep.mkv'],
            'missing': [root + '/nope'],
        }
        for reason, paths in cases.items():
            for p in paths:
                with self.subTest(p=p):
                    with self.assertRaises(TrashError) as ctx:
                        validate(p, root)
                    self.assertEqual(ctx.exception.reason, reason)

    def test_symlinked_parent_is_refused(self):
        link = self.root / 'link'
        link.symlink_to(self.root / 'Videos')
        with self.assertRaises(TrashError) as ctx:
            validate(str(link / 'keep.mkv'), str(self.root))
        self.assertEqual(ctx.exception.reason, 'symlink_parent')
        # the link itself can go (rename moves the link, not its target)
        move_to_trash(str(link), str(self.root))
        self.assertTrue((self.root / 'Videos' / 'keep.mkv').exists())

    def test_system_folders_and_other_owners_are_refused(self):
        with self.assertRaises(TrashError) as ctx:
            validate('/usr/share/doc', '/')
        self.assertEqual(ctx.exception.reason, 'protected')
        with self.assertRaises(TrashError) as ctx:
            validate('/etc', '/')
        self.assertEqual(ctx.exception.reason, 'protected')
        with mock.patch.object(disk_trash.os, 'getuid', return_value=os.getuid() + 1):
            with self.assertRaises(TrashError) as ctx:
                validate(str(self.root / 'Videos' / 'keep.mkv'), str(self.root))
        self.assertEqual(ctx.exception.reason, 'not_mine')

    def test_files_on_disks_under_run_media_are_not_system_files(self):
        self.assertTrue(disk_trash._protected_tree('/run/user/1000/x'))
        self.assertTrue(disk_trash._protected_tree('/run/media'))
        self.assertTrue(disk_trash._protected_tree('/run/media/me'))
        self.assertFalse(disk_trash._protected_tree('/run/media/me/Data'))  # its mount point check still applies
        self.assertFalse(disk_trash._protected_tree('/run/media/me/Data/Games/old.iso'))
        with self.assertRaises(TrashError) as ctx:
            validate('/run/media/me', '/run/media')
        self.assertEqual(ctx.exception.reason, 'protected')

    def test_items_already_in_a_trash_are_refused(self):
        bad = self.root / '.Trash-1000' / 'files' / 'x'
        bad.parent.mkdir(parents=True)
        bad.write_bytes(b'1')
        with self.assertRaises(TrashError) as ctx:
            validate(str(bad), str(self.root))
        self.assertEqual(ctx.exception.reason, 'in_trash')

    def test_other_filesystem_uses_its_own_trash_and_never_deletes(self):
        target = self.root / 'Videos' / 'keep.mkv'
        real = os.stat

        def fake_stat(p, *a, **k):  # the home trash looks like another device
            st = real(p, *a, **k)
            if str(p).startswith(str(self.data)):
                values = list(st)
                values[2] = st.st_dev + 1
                return os.stat_result(values)
            return st

        self.data.mkdir()
        top = str(self.root)
        with mock.patch.object(disk_trash.os, 'stat', side_effect=fake_stat), \
                mock.patch.object(disk_trash, '_mount_point', return_value=top):
            out = move_to_trash(str(target), str(self.root))
        trash = Path(top) / f'.Trash-{os.getuid()}'
        self.assertEqual(out['trash'], str(trash))
        self.assertTrue((trash / 'files' / 'keep.mkv').exists())
        info = (trash / 'info' / 'keep.mkv.trashinfo').read_text()
        self.assertIn('Path=Videos/keep.mkv\n', info)  # relative to the top folder

    def test_failed_rename_leaves_the_file_and_no_trashinfo(self):
        target = self.root / 'Videos' / 'keep.mkv'
        with mock.patch.object(disk_trash.os, 'rename', side_effect=OSError(18, 'cross-device')):
            with self.assertRaises(TrashError) as ctx:
                move_to_trash(str(target), str(self.root))
        self.assertEqual(ctx.exception.reason, 'no_trash')
        self.assertTrue(target.exists())
        self.assertEqual(list((self.trash_dir() / 'info').iterdir()), [])

    def test_cli_prints_one_json_line_and_exits_zero(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = disk_trash.main(['--root', str(self.root), '--path', str(self.root / 'nope')])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(buf.getvalue()), {'ok': False, 'reason': 'missing'})


if __name__ == '__main__':
    unittest.main()
