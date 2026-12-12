#!/usr/bin/env python3
"""Exercise the shipped smoke validator with actual good, blank and missing PNGs."""
import importlib.util
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name('smoke-package.py')
spec = importlib.util.spec_from_file_location('smoke_package', SCRIPT)
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


class SmokeTest(unittest.TestCase):
    def test_real_image_outputs(self):
        ffmpeg = shutil.which('ffmpeg')
        self.assertIsNotNone(ffmpeg, 'ffmpeg required, do not skip smoke validation')
        with tempfile.TemporaryDirectory(prefix='timeline-smoke-test-') as directory:
            root = Path(directory)
            for name, source in [('good', 'testsrc2=size=64x64'), ('blank', 'color=black:size=64x64')]:
                subprocess.run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', source,
                                '-frames:v', '1', str(root / f'{name}.png')], check=True)
            smoke.check_image(root / 'good.png', ffmpeg)
            for name, message in [('blank', 'blank still'), ('missing', 'missing or empty still')]:
                result = subprocess.run(['python3', str(SCRIPT), '--check-image', str(root / f'{name}.png')],
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn(message, result.stderr)
                print(result.stderr.strip())

    def test_release_version(self):
        script = str(SCRIPT.with_name('release-version.py'))
        result = subprocess.run(['python3', script, 'timeline-v1.0.0'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn('Expected a release version', result.stderr)
        result = subprocess.run(['python3', script, 'v1.2.3-nightly.20261113.7'],
                                capture_output=True, text=True, check=True)
        lines = result.stdout.splitlines()
        self.assertEqual(lines[0], 'version=1.2.3-nightly.20261113.7')
        self.assertRegex(lines[1], r'^app_version=\d+\.\d+\.\d+$')


def _write_file(path, data=b'ok'):
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, str):
        path.write_text(data)
    else:
        path.write_bytes(data)


def _populate_package(root, platform):
    lgpl_text = 'GNU LESSER GENERAL PUBLIC LICENSE\n' + ('x' * 4100)
    if platform == 'darwin':
        app = root / 'NodeTool Timeline.app'
        exe = app / 'Contents/MacOS/nodetool-timeline'
        helpers = app / 'Contents/Helpers'
        modules = app / 'Contents/Resources/modules'
        backend = app / 'Contents/Resources/backend'
        libs = app / 'Contents/Frameworks'
        licenses = app / 'Contents/Resources/licenses'
        ext = ''
        lib_names = [f'lib{n}.1.dylib' for n in ('avcodec', 'avformat', 'avutil', 'avfilter', 'swscale', 'swresample')]
        wasmtime = 'libwasmtime.dylib'
    elif platform == 'win32':
        exe = root / 'nodetool-timeline.exe'
        helpers = root
        modules = root / 'modules'
        backend = root / 'backend'
        libs = root
        licenses = root / 'licenses'
        ext = '.exe'
        lib_names = [f'{n}-1.dll' for n in ('avcodec', 'avformat', 'avutil', 'avfilter', 'swscale', 'swresample')]
        wasmtime = 'wasmtime.dll'
    else:
        exe = root / 'AppRun'
        helpers = root / 'usr/bin'
        modules = root / 'usr/bin/modules'
        backend = root / 'usr/share/nodetool-timeline/backend'
        libs = root / 'usr/lib'
        licenses = root / 'usr/share/licenses/nodetool-timeline'
        ext = ''
        lib_names = [f'lib{n}.so.1' for n in ('avcodec', 'avformat', 'avutil', 'avfilter', 'swscale', 'swresample')]
        wasmtime = 'libwasmtime.so'

    _write_file(exe)
    _write_file(licenses / 'LGPL-2.1.txt', lgpl_text)
    _write_file(licenses / 'LGPL-3.0.txt', lgpl_text)
    for name in lib_names:
        _write_file(libs / name, b'LGPL shared library')
    _write_file(libs / wasmtime, b'wasmtime')
    for helper in ('nodetool-daemon', 'nodetool-migrate', 'nodetool-scheduler', 'nodetool-mcp-relay', 'ffmpeg'):
        _write_file(helpers / f'{helper}{ext}', b'LGPL helper binary')
    for module in ('documents.bin', 'documents.manifest.json', 'reads.bin', 'reads.manifest.json',
                   'migrate.bin', 'descriptors.json', 'provider-sidecar.mjs'):
        _write_file(modules / module, b'module')
    _write_file(backend / 'sidecar.mjs', b'export {};')
    _write_file(backend / f'runtime/node{ext}', b'node')
    return exe, helpers, modules, backend, libs


class PackageLayoutTest(unittest.TestCase):
    def test_complete_packages_pass_on_all_platforms(self):
        for platform in ('darwin', 'win32', 'linux'):
            with self.subTest(platform=platform), tempfile.TemporaryDirectory() as directory:
                root = Path(directory) / 'pkg'
                exe, _, _, _, libs = _populate_package(root, platform)
                if platform == 'win32':
                    ff_src = Path(directory) / 'ffmpeg-lgpl-bin'
                    ff_src.mkdir()
                    for item in libs.glob('*.dll'):
                        if item.name != 'wasmtime.dll':
                            shutil.copy2(item, ff_src / item.name)
                    shutil.copy2(libs / 'ffmpeg.exe', ff_src / 'ffmpeg.exe')
                    with patch.dict(os.environ, {'FFMPEG_LGPL_BIN': str(ff_src)}):
                        smoke.check_package(root, exe, platform=platform)
                else:
                    smoke.check_package(root, exe, platform=platform)

    def test_rejects_missing_or_gpl_ffmpeg_and_missing_runtime_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'pkg'
            exe, helpers, modules, _, libs = _populate_package(root, 'linux')

            (helpers / 'ffmpeg').write_bytes(b'built with --enable-gpl')
            with self.assertRaisesRegex(ValueError, 'GPL/nonfree FFmpeg CLI'):
                smoke.check_package(root, exe, platform='linux')

            (helpers / 'ffmpeg').unlink()
            with self.assertRaisesRegex(ValueError, 'missing packaged LGPL FFmpeg CLI helper'):
                smoke.check_package(root, exe, platform='linux')
            _write_file(helpers / 'ffmpeg', b'LGPL helper binary')

            (libs / 'libavfilter.so.1').unlink()
            with self.assertRaisesRegex(ValueError, 'missing packaged avfilter'):
                smoke.check_package(root, exe, platform='linux')
            _write_file(libs / 'libavfilter.so.1', b'LGPL shared library')

            (libs / 'libwasmtime.so').unlink()
            with self.assertRaisesRegex(ValueError, 'missing packaged Wasmtime'):
                smoke.check_package(root, exe, platform='linux')
            _write_file(libs / 'libwasmtime.so', b'wasmtime')

            (helpers / 'nodetool-mcp-relay').unlink()
            with self.assertRaisesRegex(ValueError, 'missing packaged helper'):
                smoke.check_package(root, exe, platform='linux')
            _write_file(helpers / 'nodetool-mcp-relay', b'LGPL helper binary')

            (helpers / 'nodetool-scheduler').unlink()
            with self.assertRaisesRegex(ValueError, 'missing packaged helper'):
                smoke.check_package(root, exe, platform='linux')
            _write_file(helpers / 'nodetool-scheduler', b'LGPL helper binary')

            (modules / 'migrate.bin').unlink()
            with self.assertRaisesRegex(ValueError, 'missing packaged module'):
                smoke.check_package(root, exe, platform='linux')
            _write_file(modules / 'migrate.bin', b'module')

            (modules / 'descriptors.json').unlink()
            with self.assertRaisesRegex(ValueError, 'missing packaged module'):
                smoke.check_package(root, exe, platform='linux')

    def test_smoke_helpers_executes_helpers_and_checks_ffmpeg_license(self):
        if os.name == 'nt':
            self.skipTest('POSIX shell helper stubs')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            helpers = root / 'helpers'
            helpers.mkdir()
            def make_script(name, body):
                path = helpers / name
                path.write_text('#!/bin/sh\n' + body)
                path.chmod(path.stat().st_mode | stat.S_IXUSR)
                return path
            log_file = root / 'daemon-calls.log'
            daemon = make_script(
                'nodetool-daemon',
                f'if [ "$#" -eq 0 ]; then echo "usage" >&2; exit 2; fi\n'
                f'echo "$@" >> "{log_file}"\n'
                f'if [ "$1" = "call" ] && [ "$2" = "rows.list" ]; then printf \'{{"cursor":0}}\\n{{"rows":[],"next":null}}\\n\'; exit 0; fi\n'
                f'if [ "$1" = "call" ] && [ "$2" = "triggers.running" ]; then printf \'{{"triggers":[]}}\\n\'; exit 0; fi\n'
                f'if [ "$1" = "stop" ]; then printf \'{{"stopping":true}}\\n\'; exit 0; fi\n'
                f'exit 1\n',
            )
            make_script('nodetool-migrate', 'echo "usage" >&2\nexit 2\n')
            make_script('nodetool-scheduler', 'echo "usage" >&2\nexit 2\n')
            make_script('nodetool-mcp-relay', 'exit 0\n')
            runner = make_script('nodetool-graph-runner', 'exit 0\n')
            ff = make_script('ffmpeg', 'echo "configuration: --enable-shared"\necho "GNU Lesser General Public License"\nexit 0\n')
            paths = {'helpers': helpers, 'exe_ext': ''}
            smoke.smoke_helpers(paths, dict(os.environ), root)
            calls = log_file.read_text().splitlines()
            self.assertEqual(len(calls), 3, calls)
            self.assertTrue(calls[0].startswith('call rows.list --start --database '), calls[0])
            self.assertTrue(calls[1].startswith('call triggers.running --database '), calls[1])
            self.assertTrue(calls[2].startswith('stop --database '), calls[2])

            # Incompatible descriptor / failed daemon startup must fail smoke_helpers (N28).
            daemon.write_text(
                '#!/bin/sh\n'
                'if [ "$#" -eq 0 ]; then echo "usage" >&2; exit 2; fi\n'
                'if [ "$1" = "call" ]; then echo "descriptors.json invalid" >&2; exit 1; fi\n'
                'exit 0\n'
            )
            with self.assertRaisesRegex(ValueError, 'generic read failed'):
                smoke.smoke_helpers(paths, dict(os.environ), root)

            # Non-rows output must fail smoke_helpers.
            daemon.write_text(
                '#!/bin/sh\n'
                'if [ "$#" -eq 0 ]; then echo "usage" >&2; exit 2; fi\n'
                'if [ "$1" = "call" ]; then printf \'{}\\n\'; exit 0; fi\n'
                'exit 0\n'
            )
            with self.assertRaisesRegex(ValueError, 'did not return a rows list'):
                smoke.smoke_helpers(paths, dict(os.environ), root)

            # Broken scheduler forwarding must fail smoke_helpers (W2-13).
            daemon.write_text(
                '#!/bin/sh\n'
                'if [ "$#" -eq 0 ]; then echo "usage" >&2; exit 2; fi\n'
                'if [ "$1" = "call" ] && [ "$2" = "rows.list" ]; then printf \'{"rows":[],"next":null}\\n\'; exit 0; fi\n'
                'if [ "$1" = "call" ] && [ "$2" = "triggers.running" ]; then echo "scheduler launch failed" >&2; exit 1; fi\n'
                'exit 0\n'
            )
            with self.assertRaisesRegex(ValueError, 'triggers.running failed'):
                smoke.smoke_helpers(paths, dict(os.environ), root)

            daemon.write_text(
                '#!/bin/sh\n'
                'if [ "$#" -eq 0 ]; then echo "usage" >&2; exit 2; fi\n'
                'if [ "$1" = "call" ] && [ "$2" = "rows.list" ]; then printf \'{"rows":[],"next":null}\\n\'; exit 0; fi\n'
                'if [ "$1" = "call" ] && [ "$2" = "triggers.running" ]; then printf \'{}\\n\'; exit 0; fi\n'
                'exit 0\n'
            )
            with self.assertRaisesRegex(ValueError, 'did not return a triggers list'):
                smoke.smoke_helpers(paths, dict(os.environ), root)

            # Without nodetool-graph-runner the daemon serves no triggers, and
            # the smoke expects its refusal instead of a list.
            runner.unlink()
            refusing = (
                '#!/bin/sh\n'
                'if [ "$#" -eq 0 ]; then echo "usage" >&2; exit 2; fi\n'
                'if [ "$1" = "call" ] && [ "$2" = "rows.list" ]; then printf \'{"rows":[],"next":null}\\n\'; exit 0; fi\n'
                'if [ "$1" = "call" ] && [ "$2" = "triggers.running" ]; then '
                'echo \'nodetool-daemon: unknown method triggers.running ({"capability":null})\' >&2; exit 1; fi\n'
                'exit 0\n'
            )
            daemon.write_text(refusing)
            smoke.smoke_helpers(paths, dict(os.environ), root)

            daemon.write_text(
                '#!/bin/sh\n'
                'if [ "$#" -eq 0 ]; then echo "usage" >&2; exit 2; fi\n'
                'if [ "$1" = "call" ] && [ "$2" = "rows.list" ]; then printf \'{"rows":[],"next":null}\\n\'; exit 0; fi\n'
                'if [ "$1" = "call" ] && [ "$2" = "triggers.running" ]; then printf \'{"triggers":[]}\\n\'; exit 0; fi\n'
                'exit 0\n'
            )
            with self.assertRaisesRegex(ValueError, 'did not refuse triggers.running'):
                smoke.smoke_helpers(paths, dict(os.environ), root)
            daemon.write_text(refusing)

            ff.write_text('#!/bin/sh\necho "configuration: --enable-gpl"\necho "GNU Lesser General Public License"\nexit 0\n')
            with self.assertRaisesRegex(ValueError, 'GPL/nonfree'):
                smoke.smoke_helpers(paths, dict(os.environ), root)


if __name__ == '__main__':
    unittest.main()
