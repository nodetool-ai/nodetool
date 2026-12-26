#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { root, bin, run, exportFile, duration, scratchBase, decodeAudio, resolveVideoExportFormat } from './check-export.mjs';

export function audioFormatsForRun({
  wavOnly = process.argv.includes('--wav-only'),
  binary = bin,
  platform = process.platform,
  probe
} = {}) {
  if (wavOnly) return ['wav'];
  return [resolveVideoExportFormat({ binary, platform, probe }), 'wav'];
}

export function decodeExportAudio(file, output, format) {
  if (format !== 'webm') {
    decodeAudio(file, output);
    return;
  }
  const streams = JSON.parse(run('ffprobe', ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=sample_rate', '-of', 'json', file]).stdout).streams;
  assert.equal(streams.length, 1, 'One exported audio stream');
  assert.equal(Number(streams[0].sample_rate), 48000, 'Exported audio sample rate');
  run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vn',
    '-f', 'f32le', '-ar', '48000', '-ac', '2', output]);
}

function floats(file) {
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.length % 8, 0, 'Whole stereo samples');
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}
function compare(reference, decoded, format) {
  assert.equal(decoded.length, reference.length, 'Exact decoded audio sample count');
  let signal = 0, noise = 0, max = 0;
  for (let i = 0; i < reference.length; i++) {
    signal += reference[i] ** 2;
    noise += (reference[i] - decoded[i]) ** 2;
    max = Math.max(max, Math.abs(reference[i] - decoded[i]));
  }
  assert.ok(signal > 0, 'Compared audible samples');
  // 16-bit WAV applies TPDF dither in (-1, 1) LSB before rounding, bounding error at 1.5 LSB.
  if (format === 'wav') assert.ok(max <= 1.5 / 32768 + 1e-7, `WAV quantization error ${max}`);
  else {
    const snr = 10 * Math.log10(signal / noise);
    const codec = format === 'webm' ? 'Opus' : 'AAC';
    // Lossy audio at 192 kbit/s should keep RMS error below 3.2% of the signal.
    assert.ok(snr >= 30, `${codec} SNR ${snr} < 30 dB`);
    let bestLag = 0, best = -Infinity;
    for (let lag = -64; lag <= 64; lag++) {
      let dot = 0;
      for (let i = 128; i < reference.length - 128; i += 2) dot += reference[i] * decoded[i + lag * 2];
      if (dot > best) { best = dot; bestLag = lag; }
    }
    assert.equal(bestLag, 0, 'Cross-correlation peak at lag 0');
    console.log(`${codec} SNR ${snr.toFixed(2)} dB, lag ${bestLag}`);
  }
}
function main() {
  const dir = fs.mkdtempSync(path.join(scratchBase, 'nt-export-audio-'));
  try {
    const fixture = path.join(root, 'fixtures/audio-mix.json');
    const ref = path.join(dir, 'range-reference.f32');
    run(bin, [fixture, '--render-audio', ref, '--from', '500', '--to', '1500']);
    const out = path.join(dir, 'range.wav');
    const result = exportFile(fixture, out, 'wav', ['--start-ms', '500', '--end-ms', '1500']);
    assert.equal(result.samples, 48000);
    const decoded = path.join(dir, 'range-decoded.f32');
    decodeExportAudio(out, decoded, 'wav');
    compare(floats(ref), floats(decoded), 'wav');
    console.log('audio-mix ranged WAV 500..1500 ms: PASS');
    const formats = audioFormatsForRun();
    for (const name of ['audio-mix', 'av-sync']) {
      const fixture = path.join(root, 'fixtures', `${name}.json`);
      const doc = JSON.parse(fs.readFileSync(fixture));
      for (const format of formats) {
        const ms = format === 'wav'
          ? duration(doc)
          : Math.max(1, Math.round(duration(doc) * doc.fps / 1000)) * 1000 / doc.fps;
        const ref = path.join(dir, 'reference.f32');
        run(bin, [fixture, '--render-audio', ref, '--to', String(ms)]);
        const file = path.join(dir, `${name}.${format}`);
        exportFile(fixture, file, format);
        const decoded = path.join(dir, 'decoded.f32');
        decodeExportAudio(file, decoded, format);
        compare(floats(ref), floats(decoded), format);
        console.log(`${name} ${format}: PASS`);
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
