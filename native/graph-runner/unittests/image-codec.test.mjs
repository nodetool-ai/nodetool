import { Buffer } from 'buffer';
import { loadSharp } from '../guest/host/sharp.mjs';
import { encodeRawRgbaToPng, extractImageRegion } from '../guest/host/runtime.mjs';
import { LIB_IMAGE_DRAW_NODES } from '@nodetool-ai/image-nodes/nodes/lib-image-draw';
globalThis.Buffer = Buffer;
let checks = 0;
function equal(a,b,label) {
  checks++;
  if (a.length !== b.length || a.some((v,i) => v !== b[i])) throw new Error(`${label}: ${JSON.stringify([...a])} != ${JSON.stringify(b)}`);
}
function check(value, label) { checks++; if (!value) throw new Error(label); }
try {
  const sharp = await loadSharp();
  for (const f of JSON.parse(fixtureJson)) {
    if (f.textBase && !globalThis.skipText) {
      const Text = LIB_IMAGE_DRAW_NODES.find(c => c.nodeType === 'lib.image.draw.RenderText');
      const node = new Text({id:'text'});
      node.image = {type:'image',data:new Uint8Array(f.textBase),mimeType:'image/png'};
      node.text = 'Ab<&'; node.size = 12;
      const output = await node.process();
      equal(await sharp(Buffer.from(output.output.data,'base64')).ensureAlpha().raw().toBuffer(),f.textExpected,'real RenderText');
    }
    const base = new Uint8Array(f.base), foreground = new Uint8Array(f.foreground), mask = new Uint8Array(f.mask);
    const Mask = LIB_IMAGE_DRAW_NODES.find(c => c.nodeType === 'lib.image.Mask');
    const node = new Mask({id:'mask'});
    const ref = data => ({type:'image',data,mimeType:'image/png'});
    node.image1 = ref(base); node.image2 = ref(foreground); node.mask = ref(mask);
    const result = await node.process();
    equal((await sharp(Buffer.from(result.output.data,'base64')).ensureAlpha().raw().toBuffer()), f.expected, 'real Mask');
    equal(await sharp(mask).resize(f.w,f.h,{fit:'fill'}).greyscale().raw().toBuffer(),f.grey,'greyscale resize');
    equal(await sharp(foreground).resize(f.w,f.h,{fit:'fill'}).ensureAlpha().raw().toBuffer(),f.resized,'alpha resize');
    const webp = new Uint8Array(f.webp);
    equal(__host.image.decode(webp).rgba, f.webpRaw,'WebP decode');
    equal(__host.image.decode(new Uint8Array(f.lossy)).rgba, f.lossyRaw, 'lossy WebP decode');
    const meta = await sharp(webp).metadata();
    check(meta.width === f.w && meta.height === f.h && meta.format === 'webp' && meta.channels === 4,'WebP metadata');
    const encoded = await sharp(base).webp({lossless:true}).toBuffer();
    equal(await sharp(encoded).ensureAlpha().raw().toBuffer(), f.webpRaw, 'WebP encode');
    const tile = await sharp(base).extract({left:0,top:0,width:1,height:1}).ensureAlpha().raw().toBuffer();
    equal(tile, (await sharp(base).ensureAlpha().raw().toBuffer()).slice(0,4), 'tile');
  }
  const opaque = new Uint8Array([255,0,12,255, 2,255,90,255]);
  const rgbPng = await sharp(opaque,{raw:{width:2,height:1,channels:4}}).removeAlpha().png().toBuffer();
  check((await sharp(rgbPng).metadata()).channels === 3,'opaque RGB channel contract');
  equal(await sharp(rgbPng).ensureAlpha().raw().toBuffer(), opaque, 'opaque alpha insertion');
  const blank = await sharp({create:{width:2,height:3,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer();
  equal(await sharp(blank).ensureAlpha().raw().toBuffer(), new Uint8Array(24), 'transparent blank');
  let fileError;
  try { const meta = await sharp(fixturePath).metadata(); check(granted && meta.width === 3, 'granted metadata'); } catch (error) { fileError = error; }
  check(granted ? !fileError : fileError?.code === 'EACCES', 'file metadata default deny');
  for (const path of ['/etc/passwd', '../outside.png', 'escape.png']) {
    let denied = false; try { await sharp(path).metadata(); } catch (error) { denied = error.code === 'EACCES'; } check(denied,'path escape denied');
  }
  for (const run of [
    () => sharp(new Uint8Array()).raw().toBuffer(),
    () => sharp(new Uint8Array([1,2,3])).raw().toBuffer(),
    () => sharp({create:{width:65535,height:65535,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer(),
    () => sharp(new Uint8Array([1]),{raw:{width:1,height:1,channels:4}}).raw().toBuffer(),
    () => sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>')).png().toBuffer(),
    () => sharp(rgbPng).resize({}).png().toBuffer()
  ]) {
    let failed = false; try { await run(); } catch { failed = true; } check(failed,'invalid image rejected');
  }

  // I1: all 5 sharp fits, withoutEnlargement, withoutReduction, single-axis resize.
  const img40x20 = await sharp({create:{width:40,height:20,channels:4,background:{r:200,g:40,b:10,alpha:1}}}).png().toBuffer();
  const img8x4 = await sharp({create:{width:8,height:4,channels:4,background:{r:20,g:180,b:60,alpha:1}}}).png().toBuffer();
  for (const [label, src, opts, ew, eh] of [
    ['fit fill', img40x20, {width:10,height:10,fit:'fill'}, 10, 10],
    ['fit contain', img40x20, {width:10,height:10,fit:'contain'}, 10, 10],
    ['fit cover', img40x20, {width:10,height:10,fit:'cover'}, 10, 10],
    ['fit inside', img40x20, {width:10,height:10,fit:'inside'}, 10, 5],
    ['fit outside', img40x20, {width:10,height:10,fit:'outside'}, 20, 10],
    ['inside withoutEnlargement', img8x4, {width:20,height:20,fit:'inside',withoutEnlargement:true}, 8, 4],
    ['cover withoutEnlargement', img8x4, {width:20,height:20,fit:'cover',withoutEnlargement:true}, 8, 4],
    ['contain withoutEnlargement', img8x4, {width:20,height:20,fit:'contain',withoutEnlargement:true}, 20, 20],
    ['fill withoutEnlargement', img8x4, {width:20,height:20,fit:'fill',withoutEnlargement:true}, 8, 4],
    ['outside withoutEnlargement', img8x4, {width:20,height:20,fit:'outside',withoutEnlargement:true}, 8, 4],
    ['inside withoutReduction', img40x20, {width:10,height:10,fit:'inside',withoutReduction:true}, 40, 20],
    ['cover withoutReduction', img40x20, {width:10,height:10,fit:'cover',withoutReduction:true}, 10, 10],
    ['contain withoutReduction', img40x20, {width:10,height:10,fit:'contain',withoutReduction:true}, 40, 20],
    ['fill withoutReduction', img40x20, {width:10,height:10,fit:'fill',withoutReduction:true}, 40, 20],
    ['outside withoutReduction', img40x20, {width:10,height:10,fit:'outside',withoutReduction:true}, 40, 20],
    ['single-axis width', img40x20, {width:10}, 10, 5],
    ['single-axis height', img40x20, {height:10}, 20, 10],
    ['single-axis fill', img40x20, {width:10,fit:'fill'}, 10, 20]
  ]) {
    const out = await sharp(src).resize(opts).png().toBuffer({resolveWithObject:true});
    check(out.info.width === ew && out.info.height === eh, `${label}: got ${out.info.width}x${out.info.height}, expected ${ew}x${eh}`);
  }
  const posSingleW = await sharp(img40x20).resize(10).png().toBuffer({resolveWithObject:true});
  check(posSingleW.info.width === 10 && posSingleW.info.height === 5, 'positional single-axis width');
  const posSingleH = await sharp(img40x20).resize(null, 10).png().toBuffer({resolveWithObject:true});
  check(posSingleH.info.width === 20 && posSingleH.info.height === 10, 'positional single-axis height');
  const img2x5 = await sharp({create:{width:2,height:5,channels:4,background:{r:10,g:20,b:30,alpha:1}}}).png().toBuffer();
  const roundedSingle = await sharp(img2x5).resize({width:1}).png().toBuffer({resolveWithObject:true});
  check(roundedSingle.info.width === 1 && roundedSingle.info.height === 3, 'Math.round half-integer single-axis');

  // I1: gravity/position alignment for cover crop and contain embed.
  const grid5x5 = new Uint8Array(5 * 5 * 4);
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      const idx = (y * 5 + x) * 4;
      grid5x5[idx] = (x + 1) * 40;
      grid5x5[idx + 1] = (y + 1) * 40;
      grid5x5[idx + 2] = 0;
      grid5x5[idx + 3] = 255;
    }
  }
  for (const [pos, expectX, expectY] of [
    ['centre', 2, 2], ['center', 2, 2],
    ['top', 2, 0], ['north', 2, 0],
    ['right top', 3, 0], ['northeast', 3, 0],
    ['right', 3, 2], ['east', 3, 2],
    ['right bottom', 3, 3], ['southeast', 3, 3],
    ['bottom', 2, 3], ['south', 2, 3],
    ['left bottom', 0, 3], ['southwest', 0, 3],
    ['left', 0, 2], ['west', 0, 2],
    ['left top', 0, 0], ['northwest', 0, 0]
  ]) {
    const cropped = await sharp(grid5x5, {raw:{width:5,height:5,channels:4}})
      .resize({width:2,height:2,fit:'cover',position:pos,withoutReduction:true,kernel:'nearest'})
      .raw().toBuffer();
    equal(cropped.slice(0, 4), [(expectX + 1) * 40, (expectY + 1) * 40, 0, 255], `cover position ${pos}`);
  }
  const red2x2 = new Uint8Array(2 * 2 * 4);
  for (let i = 0; i < red2x2.length; i += 4) { red2x2[i] = 255; red2x2[i + 3] = 255; }
  for (const [pos, ex, ey] of [
    ['centre', 1, 1], ['top', 1, 0], ['right top', 3, 0], ['right', 3, 1],
    ['right bottom', 3, 3], ['bottom', 1, 3], ['left bottom', 0, 3], ['left', 0, 1], ['left top', 0, 0]
  ]) {
    const embedded = await sharp(red2x2, {raw:{width:2,height:2,channels:4}})
      .resize({width:5,height:5,fit:'contain',position:pos,withoutEnlargement:true,background:{r:0,g:0,b:255,alpha:1}})
      .ensureAlpha().raw().toBuffer();
    const hit = (ey * 5 + ex) * 4;
    equal(embedded.slice(hit, hit + 4), [255, 0, 0, 255], `contain position ${pos} foreground`);
    const bgX = ex === 0 ? 4 : 0;
    const bgY = ey === 0 ? 4 : 0;
    const bgIdx = (bgY * 5 + bgX) * 4;
    equal(embedded.slice(bgIdx, bgIdx + 4), [0, 0, 255, 255], `contain position ${pos} background`);
  }

  // I1: extractBeforeResize ordering (extract->resize vs resize->extract).
  const split20x10 = new Uint8Array(20 * 10 * 4);
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 20; x++) {
      const idx = (y * 20 + x) * 4;
      if (x < 10) { split20x10[idx] = 255; } else { split20x10[idx + 1] = 255; }
      split20x10[idx + 3] = 255;
    }
  }
  const splitPng = await sharp(split20x10, {raw:{width:20,height:10,channels:4}}).png().toBuffer();
  const extractThenResize = await sharp(splitPng)
    .extract({left:10,top:0,width:10,height:10})
    .resize({width:4,height:4,fit:'inside',kernel:'nearest'})
    .ensureAlpha().raw().toBuffer({resolveWithObject:true});
  check(extractThenResize.info.width === 4 && extractThenResize.info.height === 4, 'extract then resize dims');
  equal(extractThenResize.data.slice(0, 4), [0, 255, 0, 255], 'extract then resize pixel is green');
  const resizeThenExtract = await sharp(splitPng)
    .resize({width:10,height:10,fit:'fill',kernel:'nearest'})
    .extract({left:0,top:0,width:4,height:4})
    .ensureAlpha().raw().toBuffer({resolveWithObject:true});
  check(resizeThenExtract.info.width === 4 && resizeThenExtract.info.height === 4, 'resize then extract dims');
  equal(resizeThenExtract.data.slice(0, 4), [255, 0, 0, 255], 'resize then extract pixel is red');

  // ASTRA-R2-GR-27: dual extract (extract -> resize -> extract) preserves BOTH crops.
  // Top-left 10x10 is red, top-right 10x10 is green. Extract right half (green 10x10),
  // resize to 8x8, then extract center 4x4: must be 4x4 green, NOT red from full image.
  const dualExtract = await sharp(splitPng)
    .extract({left:10,top:0,width:10,height:10})
    .resize({width:8,height:8,fit:'fill',kernel:'nearest'})
    .extract({left:2,top:2,width:4,height:4})
    .ensureAlpha().raw().toBuffer({resolveWithObject:true});
  check(dualExtract.info.width === 4 && dualExtract.info.height === 4, 'dual extract dims');
  equal(dualExtract.data.slice(0, 4), [0, 255, 0, 255], 'dual extract preserves pre-resize crop');
  // Verify post-resize crop actually took effect on a quadrant-colored pre-resize region.
  const quad10x10 = new Uint8Array(10 * 10 * 4);
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 10; x++) {
      const idx = (y * 10 + x) * 4;
      quad10x10[idx] = x < 5 ? 255 : 0;
      quad10x10[idx + 1] = y < 5 ? 255 : 0;
      quad10x10[idx + 2] = 100;
      quad10x10[idx + 3] = 255;
    }
  }
  const dualQuad = await sharp(quad10x10, {raw:{width:10,height:10,channels:4}})
    .extract({left:0,top:0,width:10,height:10})
    .resize({width:10,height:10,fit:'fill',kernel:'nearest'})
    .extract({left:6,top:6,width:4,height:4})
    .ensureAlpha().raw().toBuffer({resolveWithObject:true});
  check(dualQuad.info.width === 4 && dualQuad.info.height === 4, 'dual extract post crop dims');
  equal(dualQuad.data.slice(0, 4), [0, 0, 100, 255], 'dual extract applies post-resize crop');
  if (typeof globalThis.Buffer === 'function') {
    const rawBuf = await sharp(quad10x10, {raw:{width:10,height:10,channels:4}}).ensureAlpha().raw().toBuffer();
    const copyDst = globalThis.Buffer.alloc(4);
    check(globalThis.Buffer.isBuffer(rawBuf) && typeof rawBuf.copy === 'function', 'sharp toBuffer returns Buffer when Buffer exists');
    rawBuf.copy(copyDst, 0, 0, 4);
    equal(Array.from(copyDst), [255, 255, 100, 255], 'sharp Buffer.copy works zero-copy');
  }

  // I1: linear/lanczos2 kernels, png options, and jpeg output.
  for (const kernel of ['linear', 'lanczos2']) {
    const kOut = await sharp(img40x20).resize(10, 5, {fit:'fill',kernel}).png({compressionLevel:9,palette:false,progressive:false}).toBuffer({resolveWithObject:true});
    check(kOut.info.width === 10 && kOut.info.height === 5 && kOut.data[0] === 0x89 && kOut.data[1] === 0x50, `kernel ${kernel} + png options`);
  }
  // ASTRA-R2-GR-26: exact byte-for-byte parity with pinned npm sharp (pipeline.cc:425-430,718-721)
  // across nearest, linear, and lanczos3 for BOTH alpha=1 and alpha=128.
  // Expected RGBA bytes generated directly by node_modules/sharp on constant (100,160,220,a) 20x20 -> 10x10.
  for (const [alphaVal, expectedRgba] of [
    [1, [0, 0, 0, 1]],
    [128, [99, 159, 219, 128]]
  ]) {
    const constAlpha = new Uint8Array(20 * 20 * 4);
    for (let i = 0; i < constAlpha.length; i += 4) {
      constAlpha[i] = 100;
      constAlpha[i + 1] = 160;
      constAlpha[i + 2] = 220;
      constAlpha[i + 3] = alphaVal;
    }
    const constAlphaPng = await sharp(constAlpha, {raw:{width:20,height:20,channels:4}}).png().toBuffer();
    for (const kernel of ['nearest', 'linear', 'lanczos3']) {
      const resized = await sharp(constAlphaPng)
        .resize(10, 10, {fit:'fill',kernel})
        .ensureAlpha().raw().toBuffer({resolveWithObject:true});
      const center = ((5 * 10) + 5) * 4;
      equal(resized.data.slice(0, 4), expectedRgba, `alpha=${alphaVal} ${kernel} top-left matches pinned sharp`);
      equal(resized.data.slice(center, center + 4), expectedRgba, `alpha=${alphaVal} ${kernel} center matches pinned sharp`);
    }
  }
  const jpgOut = await sharp(img40x20).jpeg({quality:85,mozjpeg:true}).toBuffer({resolveWithObject:true});
  check(jpgOut.data[0] === 0xff && jpgOut.data[1] === 0xd8 && jpgOut.info.format === 'jpeg' && jpgOut.info.channels === 3 && jpgOut.info.hasAlpha === false, 'jpeg encode');
  const jpgMeta = await sharp(jpgOut.data).metadata();
  check(jpgMeta.format === 'jpeg' && jpgMeta.width === 40 && jpgMeta.height === 20 && jpgMeta.channels === 3, 'jpeg metadata round-trip');

  // I2: encodeRawRgbaToPng and extractImageRegion from guest/host/runtime.mjs.
  const emptyPng = await encodeRawRgbaToPng(new Uint8Array(), 0, 0);
  check(emptyPng instanceof Uint8Array && emptyPng.length === 0, 'encodeRawRgbaToPng empty');
  const encoded2x1 = await encodeRawRgbaToPng(opaque, 2, 1);
  check(encoded2x1 instanceof Uint8Array && encoded2x1[0] === 0x89 && encoded2x1[1] === 0x50, 'encodeRawRgbaToPng signature');
  equal(await sharp(encoded2x1).ensureAlpha().raw().toBuffer(), opaque, 'encodeRawRgbaToPng pixel round-trip');
  let badEncode = false;
  try { await encodeRawRgbaToPng(opaque, 2, 2); } catch { badEncode = true; }
  check(badEncode, 'encodeRawRgbaToPng rejects mismatched byte length');

  const fullRegion = await extractImageRegion(img40x20);
  check(fullRegion.mimeType === 'image/png' && fullRegion.width === 40 && fullRegion.height === 20 && fullRegion.data[0] === 0x89, 'extractImageRegion full');
  const clampedRegion = await extractImageRegion(img40x20, {region:{x:35,y:15,width:100,height:100}});
  check(clampedRegion.width === 5 && clampedRegion.height === 5, 'extractImageRegion clamped');
  const scaledRegion = await extractImageRegion(img40x20, {maxSide:10});
  check(scaledRegion.width === 10 && scaledRegion.height === 5, 'extractImageRegion maxSide downscale');
  const noEnlargeRegion = await extractImageRegion(img40x20, {maxSide:100});
  check(noEnlargeRegion.width === 40 && noEnlargeRegion.height === 20, 'extractImageRegion withoutEnlargement');
  const croppedAndScaled = await extractImageRegion(splitPng, {region:{x:10,y:0,width:10,height:10},maxSide:4});
  check(croppedAndScaled.mimeType === 'image/png' && croppedAndScaled.width === 4 && croppedAndScaled.height === 4, 'extractImageRegion crop+maxSide dims');
  equal((await sharp(croppedAndScaled.data).ensureAlpha().raw().toBuffer()).slice(0, 4), [0, 255, 0, 255], 'extractImageRegion crop+maxSide pixel');

  globalThis.testResult = `PASS ${checks} checks`;
} catch (error) { globalThis.testResult = String(error) + "\n" + error.stack; }
