#!/usr/bin/env python3
"""Smoke a relocated package, or use --binary for local build verification.

Requires ffmpeg on the caller's PATH for fixture generation and pixel inspection.
The application runs with a separate environment that excludes development SDKs.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile


def run(args, **kwargs):
    return subprocess.run([str(x) for x in args], check=True, timeout=180,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, **kwargs).stdout


def check_image(path, ffmpeg):
    if not path.is_file() or not path.stat().st_size:
        raise ValueError(f"missing or empty still: {path}")
    pixels = run([ffmpeg, '-v', 'error', '-i', path, '-f', 'rawvideo',
                  '-pix_fmt', 'rgba', '-frames:v', '1', '-'])
    # Reject black, white, transparent and other uniform frames.
    colors = {tuple(pixels[i:i + 3]) for i in range(0, len(pixels), 4)
              if pixels[i + 3] > 0}
    if len(colors) < 16:
        raise ValueError(f"blank still: {path} ({len(colors)} colors)")


def package_paths(root, exe, platform=sys.platform):
    exe_ext = '.exe' if platform == 'win32' else ''
    if platform == 'darwin':
        contents = exe.parent.parent
        return {
            'helpers': contents / 'Helpers',
            'modules': contents / 'Resources' / 'modules',
            'backend': contents / 'Resources' / 'backend',
            'exe_ext': exe_ext,
        }
    if platform == 'win32':
        app_dir = exe.parent
        return {
            'helpers': app_dir,
            'modules': app_dir / 'modules',
            'backend': app_dir / 'backend',
            'exe_ext': exe_ext,
        }
    app_dir = (root / 'usr' / 'bin') if exe.name == 'AppRun' else exe.parent
    return {
        'helpers': app_dir,
        'modules': app_dir / 'modules',
        'backend': root / 'usr' / 'share' / 'nodetool-timeline' / 'backend',
        'exe_ext': exe_ext,
    }


def check_runtime_files(root, exe, platform=sys.platform):
    paths = package_paths(root, exe, platform)
    ext = paths['exe_ext']
    for helper in ('nodetool-daemon', 'nodetool-migrate', 'nodetool-scheduler', 'nodetool-mcp-relay', 'ffmpeg'):
        path = paths['helpers'] / f'{helper}{ext}'
        if not path.is_file() or not path.stat().st_size:
            raise ValueError(f'missing packaged helper: {path}')
    for module in ('documents.bin', 'documents.manifest.json', 'reads.bin', 'reads.manifest.json',
                   'migrate.bin', 'descriptors.json', 'provider-sidecar.mjs'):
        path = paths['modules'] / module
        if not path.is_file() or not path.stat().st_size:
            raise ValueError(f'missing packaged module: {path}')
    for rel in ('sidecar.mjs', f'runtime/node{ext}'):
        path = paths['backend'] / rel
        if not path.is_file() or not path.stat().st_size:
            raise ValueError(f'missing packaged backend file: {path}')
    return paths


def check_package(root, exe=None, platform=sys.platform):
    files = [p for p in root.rglob('*') if p.is_file()]
    for version in ('2.1', '3'):
        texts = [p for p in files if 'LGPL' in p.name and version in p.name]
        if not any('GNU LESSER GENERAL PUBLIC LICENSE' in p.read_text(errors='replace')
                   and p.stat().st_size > 4000 for p in texts):
            raise ValueError(f"missing full LGPL {version} notice")
    for library in ('avcodec', 'avformat', 'avutil', 'avfilter', 'swscale', 'swresample'):
        libs = [p for p in files if re.match(rf'(lib)?{library}[-.]', p.name)
                and ('.so' in p.name or p.suffix in ('.dll', '.dylib'))]
        if not libs:
            raise ValueError(f"missing packaged {library}")
        for lib in libs:
            data = lib.read_bytes()
            if b'--enable-gpl' in data or b'--enable-nonfree' in data:
                raise ValueError(f"GPL/nonfree FFmpeg in package: {lib}")
            if b'LGPL' not in data:
                raise ValueError(f"no LGPL license in packaged library: {lib}")
            if platform == 'win32':
                source = Path(os.environ['FFMPEG_LGPL_BIN']) / lib.name
                if hashlib.sha256(data).digest() != hashlib.sha256(source.read_bytes()).digest():
                    raise ValueError(f"DLL differs from checksum-verified LGPL archive: {lib}")
    wasmtime_found = any(
        (platform == 'win32' and p.name.lower() == 'wasmtime.dll')
        or (platform == 'darwin' and p.name == 'libwasmtime.dylib')
        or (platform not in ('win32', 'darwin') and (p.name == 'libwasmtime.so' or p.name.startswith('libwasmtime.so.')))
        for p in files
    )
    if not wasmtime_found:
        raise ValueError('missing packaged Wasmtime shared library')
    for lib in files:
        if lib.suffix in ('.dll', '.dylib') or '.so' in lib.name:
            data = lib.read_bytes()
            if b'--enable-gpl' in data or b'--enable-nonfree' in data:
                raise ValueError(f'GPL/nonfree library in package: {lib}')
    ffmpeg_name = 'ffmpeg.exe' if platform == 'win32' else 'ffmpeg'
    ffmpeg_bins = [p for p in files if p.name.lower() in ('ffmpeg', 'ffmpeg.exe')]
    if not any(p.name.lower() == ffmpeg_name for p in ffmpeg_bins):
        raise ValueError(f'missing packaged LGPL FFmpeg CLI helper ({ffmpeg_name})')
    for helper in ffmpeg_bins:
        data = helper.read_bytes()
        if b'--enable-gpl' in data or b'--enable-nonfree' in data:
            raise ValueError(f'GPL/nonfree FFmpeg CLI in package: {helper}')
        if platform == 'win32':
            source = Path(os.environ['FFMPEG_LGPL_BIN']) / helper.name
            if hashlib.sha256(data).digest() != hashlib.sha256(source.read_bytes()).digest():
                raise ValueError(f'FFmpeg CLI differs from checksum-verified LGPL archive: {helper}')
    if exe is not None:
        return check_runtime_files(root, exe, platform)
    return None


def _parse_json_stream(text):
    decoder = json.JSONDecoder()
    values = []
    idx = 0
    length = len(text)
    while idx < length:
        while idx < length and text[idx].isspace():
            idx += 1
        if idx >= length:
            break
        value, end = decoder.raw_decode(text, idx)
        values.append(value)
        idx = end
    return values


def smoke_daemon_read(paths, env, work):
    ext = paths['exe_ext']
    daemon = paths['helpers'] / f'nodetool-daemon{ext}'
    daemon_dir = work / 'daemon-smoke'
    daemon_dir.mkdir(parents=True, exist_ok=True)
    database = daemon_dir / 'nodetool.sqlite3'
    daemon_env = dict(env)
    daemon_env.setdefault('NODETOOL_DAEMON_TEST_KEY_STORE', 'none')
    params = json.dumps({'kind': 'script', 'columns': ['id', 'name']})
    started = False
    try:
        call_res = subprocess.run(
            [str(daemon), 'call', 'rows.list', '--start', '--database', str(database),
             '--daemon', str(daemon), '--params', params],
            timeout=120, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=daemon_env, cwd=work,
        )
        if call_res.returncode != 0:
            out = call_res.stdout.decode(errors='replace').strip()
            err = call_res.stderr.decode(errors='replace').strip()
            raise ValueError(
                f'packaged nodetool-daemon generic read failed (exit {call_res.returncode}): '
                f'{err or out}'
            )
        started = True
        stdout_text = call_res.stdout.decode(errors='replace')
        try:
            objects = _parse_json_stream(stdout_text)
        except json.JSONDecodeError as exc:
            raise ValueError(
                f'packaged nodetool-daemon returned non-JSON output: {stdout_text.strip()}'
            ) from exc
        payload = next((obj for obj in objects if isinstance(obj, dict) and 'rows' in obj), None)
        if payload is None or not isinstance(payload.get('rows'), list):
            raise ValueError(
                f'packaged nodetool-daemon generic read did not return a rows list: {stdout_text.strip()}'
            )
        trig_res = subprocess.run(
            [str(daemon), 'call', 'triggers.running', '--database', str(database)],
            timeout=120, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=daemon_env, cwd=work,
        )
        # The daemon serves triggers only when nodetool-graph-runner ships
        # beside it (SchedulerSupervisor::create). Without the runner the
        # bundled Node server keeps them, and the daemon refuses the method.
        if not (paths['helpers'] / f'nodetool-graph-runner{ext}').is_file():
            out = trig_res.stdout.decode(errors='replace').strip()
            err = trig_res.stderr.decode(errors='replace').strip()
            if trig_res.returncode == 0 or 'unknown method triggers.running' not in err + out:
                raise ValueError(
                    'packaged nodetool-daemon without nodetool-graph-runner did not refuse '
                    f'triggers.running (exit {trig_res.returncode}): {err or out}'
                )
            return
        if trig_res.returncode != 0:
            out = trig_res.stdout.decode(errors='replace').strip()
            err = trig_res.stderr.decode(errors='replace').strip()
            raise ValueError(
                f'packaged nodetool-daemon triggers.running failed (exit {trig_res.returncode}): '
                f'{err or out}'
            )
        trig_text = trig_res.stdout.decode(errors='replace')
        try:
            trig_objects = _parse_json_stream(trig_text)
        except json.JSONDecodeError as exc:
            raise ValueError(
                f'packaged nodetool-daemon triggers.running returned non-JSON output: {trig_text.strip()}'
            ) from exc
        trig_payload = next((obj for obj in trig_objects if isinstance(obj, dict) and 'triggers' in obj), None)
        if trig_payload is None or not isinstance(trig_payload.get('triggers'), list):
            raise ValueError(
                f'packaged nodetool-daemon triggers.running did not return a triggers list: {trig_text.strip()}'
            )
    finally:
        stop_res = subprocess.run(
            [str(daemon), 'stop', '--database', str(database)],
            timeout=60, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=daemon_env, cwd=work,
        )
        if started and stop_res.returncode != 0:
            err = stop_res.stderr.decode(errors='replace').strip()
            out = stop_res.stdout.decode(errors='replace').strip()
            raise ValueError(
                f'packaged nodetool-daemon stop failed (exit {stop_res.returncode}): {err or out}'
            )


def smoke_helpers(paths, env, work):
    ext = paths['exe_ext']
    for name in ('nodetool-daemon', 'nodetool-migrate', 'nodetool-scheduler'):
        helper = paths['helpers'] / f'{name}{ext}'
        result = subprocess.run([str(helper)], timeout=60, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, env=env, cwd=work)
        if result.returncode != 2:
            output = result.stdout.decode(errors='replace').strip()
            raise ValueError(f'{name} exited with {result.returncode}, expected usage status 2: {output}')
    relay = paths['helpers'] / f'nodetool-mcp-relay{ext}'
    relay_res = subprocess.run([str(relay), '--help'], timeout=60, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, env=env, cwd=work)
    if relay_res.returncode != 0:
        output = relay_res.stdout.decode(errors='replace').strip()
        raise ValueError(f'nodetool-mcp-relay --help exited with {relay_res.returncode}: {output}')
    ffmpeg_helper = paths['helpers'] / f'ffmpeg{ext}'
    ff_res = subprocess.run([str(ffmpeg_helper), '-L'], timeout=60, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, env=env, cwd=work)
    ff_out = ff_res.stdout.decode(errors='replace')
    if ff_res.returncode != 0:
        raise ValueError(f'packaged ffmpeg -L exited with {ff_res.returncode}: {ff_out.strip()}')
    if 'GNU Lesser General Public' not in ff_out:
        raise ValueError(f'packaged ffmpeg does not report LGPL: {ff_out.strip()}')
    if '--enable-gpl' in ff_out or '--enable-nonfree' in ff_out:
        raise ValueError(f'packaged ffmpeg reports GPL/nonfree configuration: {ff_out.strip()}')
    smoke_daemon_read(paths, env, work)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('executable', nargs='?', type=Path)
    parser.add_argument('--package', type=Path)
    parser.add_argument('--binary', action='store_true')
    parser.add_argument('--version')
    parser.add_argument('--check-image', type=Path)
    args = parser.parse_args()
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        raise ValueError('ffmpeg required for fixture generation and image inspection')
    if args.check_image:
        check_image(args.check_image, ffmpeg)
        return
    if not args.executable or not args.version or not (args.package or args.binary):
        parser.error('executable, --version and --package (or --binary) required')
    exe = args.executable.absolute()
    package_layout = None
    if args.package:
        package_layout = check_package(args.package.resolve(), exe)
    env = dict(os.environ)
    for key in list(env):
        if key.startswith(('QT_', 'QML_', 'QML2_', 'DYLD_', 'LD_LIBRARY_PATH')):
            env.pop(key)
    if sys.platform == 'win32':
        env['PATH'] = os.pathsep.join([os.environ['SystemRoot'], str(Path(os.environ['SystemRoot']) / 'System32')])
        env.update(QSG_RHI_BACKEND='d3d11', QSG_RHI_PREFER_SOFTWARE_RENDERER='1')
    else:
        env['PATH'] = '/usr/bin:/bin:/usr/sbin:/sbin'
        if sys.platform == 'linux':
            env.update(QT_QPA_PLATFORM='xcb', QSG_RHI_BACKEND='vulkan')
    with tempfile.TemporaryDirectory(prefix='timeline-smoke-') as directory:
        work = Path(directory)
        if package_layout is not None:
            smoke_helpers(package_layout, env, work)
        version = run([exe, '--version'], env=env, cwd=work).decode().strip()
        if version != f'nodetool-timeline {args.version}':
            raise ValueError(f'wrong version: {version!r}, expected {args.version}')
        print(version)
        run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
             '-t', '1', '-c:v', 'mpeg4', work / 'fixture.mp4'])
        template = Path(__file__).resolve().parents[1] / 'fixtures/video-cuts.json'
        doc = json.loads(template.read_text())
        doc.update(width=320, height=180, durationMs=1000)
        doc['clips'] = doc['clips'][:1]
        doc['clips'][0].update(width=320, height=180, durationMs=1000, mediaPath=str(work / 'fixture.mp4'))
        fixture = work / 'fixture.json'
        fixture.write_text(json.dumps(doc))
        run([exe, fixture, '--stills', work / 'stills', '--still-frames', '0', '--audio', 'none'], env=env, cwd=work)
        check_image(work / 'stills/frame_000000.png', ffmpeg)
        print('PASS: version and nonblank decoded still' +
              (' with packaged FFmpeg license checks' if args.package else ' (build binary only)'))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        print(f'FAIL: {error}', file=sys.stderr)
        if isinstance(error, subprocess.CalledProcessError):
            print(error.stderr.decode(errors='replace'), file=sys.stderr)
        sys.exit(1)
