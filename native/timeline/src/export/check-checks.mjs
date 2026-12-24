#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { goldenOutputBase, psnr, psnrYuv, requireFrames, requireFixtureCoverage, resolveVideoExportFormat, root, run, scratchBase, shardOf } from './check-export.mjs';
const dir = fs.mkdtempSync(path.join(scratchBase, 'nt-export-checks-'));
try {
  const build = path.join(root, 'build');
  const repo = path.resolve(root, '../..');
  // Mirror golden-import's repository/build guard without clearing its shared scratch store.
  const inside = (child, parent) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  const acceptsGoldenOutput = output => inside(output, build)
    || (!inside(output, repo) && !inside(repo, output));
  assert.equal(acceptsGoldenOutput(path.join(root, 'build-sanitize', 'fixture-gold')), false);
  assert.equal(goldenOutputBase(path.join(build, 'nodetool-timeline')), build,
    'Release golden output stays beside the binary');
  for (const folder of ['build-sanitize', 'build-debug']) {
    const base = goldenOutputBase(path.join(root, folder, 'nodetool-timeline'));
    const output = path.join(base, 'nt-export-golden-guard', 'fixture-gold');
    assert.ok(acceptsGoldenOutput(output), `${folder} golden output must pass golden-import's path guard: ${output}`);
    assert.ok(inside(output, build), `${folder} golden output must be inside build/`);
  }
  const external = path.join(path.parse(repo).root, 'nt-export-external-build');
  assert.equal(goldenOutputBase(path.join(external, 'nodetool-timeline')), external,
    'External golden output stays beside the binary');
  console.log('Golden output paths accepted: build-sanitize and build-debug use build/; build and external paths unchanged');
  const covered = [{ fixture: 'compared.json', frame: 0, psnr: Infinity }];
  assert.throws(() => requireFixtureCoverage(['compared.json', 'missing.json'], covered), /Missing fixture missing.json/);
  assert.throws(() => requireFixtureCoverage([], covered), /Expected no media fixtures/);
  assert.throws(() => requireFixtureCoverage(['missing.json'], [], ['missing.json']), /Unknown unsupported fixture missing.json/);
  assert.throws(() => requireFixtureCoverage(['compared.json'], covered, ['video-rejections.json']), /Unexpected unmet fixture/);
  requireFixtureCoverage(['compared.json'], covered);
  requireFixtureCoverage(['compared.json', 'video-rejections.json'], covered, ['video-rejections.json']);
  console.log('Planted missing fixture rejected; empty fixture set and unlisted exclusions rejected');
  const names = ['a.json', 'b.json', 'c.json', 'd.json', 'e.json'];
  assert.deepEqual(shardOf(names, null), names);
  assert.deepEqual(shardOf(names, '2/2'), ['b.json', 'd.json']);
  const shards = [1, 2, 3, 4].map(k => shardOf(names, `${k}/4`));
  assert.deepEqual(shards.flat().sort(), names, 'The golden shards together hold every fixture once');
  assert.throws(() => shardOf(names, '0/4'), /out of range/);
  assert.throws(() => shardOf(names, '5/4'), /out of range/);
  assert.throws(() => shardOf(names, 'two'), /needs k\/n/);
  console.log('Golden shards cover every fixture exactly once; bad shard specs rejected');
  const keys = ['QT_QPA_PLATFORM', 'QSG_RHI_BACKEND', 'QT_QUICK_BACKEND'];
  const inherited = JSON.parse(run(process.execPath, ['-e',
    `process.stdout.write(JSON.stringify(${JSON.stringify(keys)}.map(key => process.env[key] ?? null)))`]).stdout);
  assert.deepEqual(inherited, keys.map(key => process.env[key] ?? null), 'Child processes inherit the Qt environment unchanged');
  const pictures = ['red', 'blue'].map(color => {
    const file = path.join(dir, `${color}.png`);
    run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:size=64x64`, '-frames:v', '1', file]);
    return file;
  });
  const compare = path.join(root, 'scripts/compare-frame-dirs.mjs');
  const left = path.join(dir, 'left');
  const right = path.join(dir, 'right');
  fs.mkdirSync(left);
  fs.mkdirSync(right);
  fs.copyFileSync(pictures[0], path.join(left, 'frame_000000.png'));
  fs.copyFileSync(pictures[0], path.join(right, 'frame_000000.png'));
  const identicalDiff = path.join(dir, 'identical-diff');
  assert.match(run(process.execPath, [compare, left, right, identicalDiff]).stdout, /PSNR Infinity/);
  assert.ok(fs.existsSync(path.join(identicalDiff, 'frame_000000.png')));
  fs.copyFileSync(pictures[1], path.join(right, 'frame_000000.png'));
  const changedDiff = path.join(dir, 'changed-diff');
  assert.doesNotMatch(run(process.execPath, [compare, left, right, changedDiff]).stdout, /Infinity/);
  assert.notDeepEqual(fs.readFileSync(path.join(identicalDiff, 'frame_000000.png')),
    fs.readFileSync(path.join(changedDiff, 'frame_000000.png')));
  fs.unlinkSync(path.join(right, 'frame_000000.png'));
  assert.throws(() => run(process.execPath, [compare, left, right, path.join(dir, 'missing-diff')]), /Missing counterpart/);
  assert.throws(() => run(process.execPath, [compare, right, left, path.join(dir, 'empty-diff')]), /No PNGs/);
  console.log('Directory comparison: identical and changed frames measured; missing and empty inputs rejected');
  const value = psnr(...pictures);
  assert.throws(() => requireFrames([{ fixture: 'deliberately shifted red/blue cut', frame: 0, psnr: value }]), /PSNR .* < 40 dB/);
  console.log(`Planted shifted frame rejected: PSNR ${value} < 40 dB`);
  assert.throws(() => requireFrames([
    { fixture: 'first.json', frame: 150, psnr: 37.66 },
    { fixture: 'second.json', frame: 0, psnr: 38.94 }
  ]), error => error.message.includes('first.json frame 150')
    && error.message.includes('second.json frame 0'));
  assert.equal(psnrYuv(pictures[0], pictures[0], 0, 64, 64, true), Infinity);
  assert.ok(psnrYuv(pictures[0], pictures[1], 0, 64, 64, true) < 40);
  assert.throws(() => requireFrames([]), /Compared no frames/);
  assert.throws(() => psnr(pictures[0], path.join(dir, 'missing.png')), /Missing frame/);
  requireFrames([{ fixture: 'identical', frame: 0, psnr: psnr(pictures[0], pictures[0]) }]);
  // The 4:2:0 measure: a red-then-blue movie against the red still.
  const movie = path.join(dir, 'cut.mp4');
  run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:size=64x64:rate=1:duration=1',
    '-f', 'lavfi', '-i', 'color=c=blue:size=64x64:rate=1:duration=1', '-filter_complex',
    '[0:v][1:v]concat=n=2,scale=in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_range', 'tv', movie]);
  const own = psnrYuv(pictures[0], movie, 0, 64, 64);
  requireFrames([{ fixture: 'yuv same frame', frame: 0, psnr: own }]);
  const shifted = psnrYuv(pictures[0], movie, 1, 64, 64);
  assert.throws(() => requireFrames([{ fixture: 'yuv shifted frame', frame: 1, psnr: shifted }]), /PSNR .* < 40 dB/);
  assert.throws(() => psnrYuv(pictures[0], movie, 5, 64, 64), /Missing frame 5/);
  console.log(`4:2:0 measure: same frame ${own} dB, shifted frame ${shifted} dB rejected, missing frame rejected`);

  // OP56-1 guards: macOS/Windows stay strict on MP4; Linux falls back to WebM only when
  // the binary reports "Requested export encoder is unavailable", across all export checks.
  let probeCalls = 0;
  for (const platform of ['darwin', 'win32']) {
    assert.equal(resolveVideoExportFormat({
      platform,
      probe: () => { probeCalls += 1; return { status: 1, stderr: 'Requested export encoder is unavailable' }; }
    }), 'mp4', `${platform} must stay strict on mp4 without probing`);
  }
  assert.equal(probeCalls, 0, 'Non-Linux platforms must not probe');
  assert.equal(resolveVideoExportFormat({
    platform: 'linux',
    probe: () => ({ status: 0, stderr: '' })
  }), 'mp4', 'Linux with H.264 encoder keeps mp4');
  assert.equal(resolveVideoExportFormat({
    platform: 'linux',
    probe: () => ({ status: 1, stderr: 'Export failed: Requested export encoder is unavailable\n' })
  }), 'webm', 'Clean LGPL Linux falls back to webm');
  assert.throws(() => resolveVideoExportFormat({
    platform: 'linux',
    probe: () => ({ status: 1, stderr: 'Export failed: Cannot create Vulkan instance\n' })
  }), /MP4 export capability probe failed/, 'Unexpected Linux probe failure must throw');

  const exportDir = path.dirname(fileURLToPath(import.meta.url));
  const audioSrc = fs.readFileSync(path.join(exportDir, 'check-audio.mjs'), 'utf8');
  const timingSrc = fs.readFileSync(path.join(exportDir, 'check-timing.mjs'), 'utf8');
  const cancelSrc = fs.readFileSync(path.join(exportDir, 'check-cancel.mjs'), 'utf8');
  const precisionSrc = fs.readFileSync(path.join(exportDir, 'check-precision.py'), 'utf8');

  assert.match(audioSrc, /\bresolveVideoExportFormat\b/, 'check-audio.mjs must use resolveVideoExportFormat');
  assert.doesNotMatch(audioSrc, /\['mp4',\s*'wav'\]/, 'check-audio.mjs must not hardcode [mp4, wav]');
  assert.match(timingSrc, /\bresolveVideoExportFormat\b/, 'check-timing.mjs must use resolveVideoExportFormat');
  assert.doesNotMatch(timingSrc, /exportFile\(fixture,\s*out,\s*'mp4'/, 'check-timing.mjs must not hardcode mp4 in ranged export');
  assert.doesNotMatch(timingSrc, /exportFile\(fixture,\s*out\)/, 'check-timing.mjs must pass resolved format to exportFile');
  assert.match(cancelSrc, /\bresolveVideoExportFormat\b/, 'check-cancel.mjs must use resolveVideoExportFormat');
  assert.doesNotMatch(cancelSrc, /bounded\.mp4/, 'check-cancel.mjs must not hardcode bounded.mp4');
  assert.match(precisionSrc, /\bdef resolve_video_export_format\b/, 'check-precision.py must define resolve_video_export_format');
  assert.doesNotMatch(precisionSrc, /for fmt in \('png_sequence',\s*'mp4'\):/, 'check-precision.py must not hardcode mp4 loop');

  const [audioMod, timingMod, cancelMod] = await Promise.all([
    import('./check-audio.mjs'),
    import('./check-timing.mjs'),
    import('./check-cancel.mjs')
  ]);
  let audioProbeCalls = 0;
  assert.deepEqual(audioMod.audioFormatsForRun({
    wavOnly: true,
    platform: 'linux',
    probe: () => { audioProbeCalls += 1; return { status: 1, stderr: 'Requested export encoder is unavailable' }; }
  }), ['wav']);
  assert.equal(audioProbeCalls, 0, '--wav-only must skip MP4 probe');
  assert.deepEqual(audioMod.audioFormatsForRun({
    wavOnly: false,
    platform: 'linux',
    probe: () => ({ status: 1, stderr: 'Requested export encoder is unavailable' })
  }), ['webm', 'wav']);
  assert.deepEqual(audioMod.audioFormatsForRun({
    wavOnly: false,
    platform: 'darwin',
    probe: () => { throw new Error('darwin must not probe'); }
  }), ['mp4', 'wav']);

  assert.equal(cancelMod.cleanupErrorPattern('mp4', 'cancel', 'webm').test('Requested export encoder is unavailable'), true);
  assert.equal(cancelMod.cleanupErrorPattern('mp4', 'cancel', 'mp4').test('Export cancelled'), true);
  assert.equal(cancelMod.cleanupErrorPattern('webm', 'cancel', 'webm').test('Export cancelled'), true);
  assert.equal(cancelMod.cleanupErrorPattern('mp4', 'alpha', 'webm').test('Export with transparency is unavailable'), true);

  // Verify WebM (VP9 + Opus) audio decode and timing checks work without stream.duration_ts.
  const webmFile = path.join(dir, 'probe.webm');
  run('ffmpeg', ['-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:size=64x48:rate=30:duration=0.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.5',
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p',
    '-c:a', 'libopus', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    webmFile]);
  const decodedWebmAudio = path.join(dir, 'probe-webm.f32');
  audioMod.decodeExportAudio(webmFile, decodedWebmAudio, 'webm');
  assert.equal(fs.statSync(decodedWebmAudio).size / 8, 24000, 'WebM Opus audio decodes exact sample count');
  const webmProbe = JSON.parse(run('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', webmFile]).stdout);
  const webmVideo = webmProbe.streams.find(s => s.codec_type === 'video');
  timingMod.assertVideoDuration(webmVideo, 15, 30, 'webm', webmProbe.format);
  assert.throws(() => timingMod.assertVideoDuration(webmVideo, 30, 30, 'webm', webmProbe.format), /duration/i);

  run('python3', ['-c', `
import importlib.util, types
spec = importlib.util.spec_from_file_location('check_precision', ${JSON.stringify(path.join(exportDir, 'check-precision.py'))})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
calls = [0]
def fail_probe(_):
    calls[0] += 1
    return types.SimpleNamespace(returncode=1, stderr='Requested export encoder is unavailable')
for plat in ('darwin', 'win32'):
    assert mod.resolve_video_export_format('/bin/false', platform=plat, probe=fail_probe) == 'mp4'
assert calls[0] == 0
assert mod.resolve_video_export_format('/bin/false', platform='linux', probe=lambda _: types.SimpleNamespace(returncode=0, stderr='')) == 'mp4'
assert mod.resolve_video_export_format('/bin/false', platform='linux', probe=fail_probe) == 'webm'
try:
    mod.resolve_video_export_format('/bin/false', platform='linux', probe=lambda _: types.SimpleNamespace(returncode=1, stderr='boom'))
    raise AssertionError('Expected RuntimeError')
except RuntimeError as err:
    assert 'MP4 export capability probe failed' in str(err)
`]);
  console.log('OP56-1 Linux MP4->WebM fallback guards: PASS (check-audio, check-timing, check-cancel, check-precision)');
  console.log('export_check_guards: PASS (shifted, missing, empty rejected; identical accepted)');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
