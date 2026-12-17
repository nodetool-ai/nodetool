import '../guest/env/webassembly.mjs';
function assert(value, message) { if (!value) throw new Error(message); }
const module = new WebAssembly.Module(globalThis.__wasmFixture);
// 10000 calls of an exported function.
const live = new WebAssembly.Instance(module, { env: { callback(v) { return v; } } });
const read = live.exports.read;
const start = Date.now();
for (let i = 0; i < 10000; i++) read();
console.log('wasm 10000 calls ms: ' + (Date.now() - start));
// The scalar sandbox call: each call used to compile the module again.
{
  const sandboxStart = Date.now();
  for (let i = 0; i < 500; i++) {
    const out = JSON.parse(globalThis.__sandboxWasm.wasm(globalThis.__wasmFixtureScalar, 'add', '[1,2]', '{}'));
    assert(out === 3, 'sandbox wasm add');
  }
  console.log('sandbox wasm 500 calls ms: ' + (Date.now() - sandboxStart));
}
// Instances made and dropped in a loop must not reach the store limits.
for (let i = 0; i < 200; i++) {
  const instance = new WebAssembly.Instance(module, { env: { callback(v) { return v + 1; } } });
  assert(instance.exports.invoke(1) === 2, 'instance ' + i + ' works');
  new Uint8Array(instance.exports.memory.buffer)[0] = 1;
}
// F49: instances whose import callbacks close over the instance/exports must
// still be collected by QuickJS GC, detaching their memory and freeing stores.
const cyclicBuffers = [];
(() => {
  for (let i = 0; i < 200; i++) {
    let instance;
    instance = new WebAssembly.Instance(module, { env: { callback(v) {
      new Uint32Array(instance.exports.memory.buffer)[1] = v + 1;
      return instance.exports.read() + v;
    } } });
    instance.exports.write(10);
    assert(instance.exports.invoke(5) === 15, 'cyclic instance ' + i + ' works');
    cyclicBuffers.push(instance.exports.memory.buffer);
  }
})();
if (typeof globalThis.__collectGarbage === 'function') {
  globalThis.__collectGarbage();
  let detachedCount = 0;
  for (const buf of cyclicBuffers) {
    if (buf.byteLength === 0) detachedCount++;
  }
  assert(detachedCount === cyclicBuffers.length,
    'cyclic WASM instances leaked: only ' + detachedCount + '/' + cyclicBuffers.length + ' detached after GC');
}
// A guest that does not end is still stopped.
let trapped = false;
try { live.exports.spin(); } catch { trapped = true; }
assert(trapped, 'Infinite WASM is interrupted');
assert(read() === 0, 'Store usable after trap');
globalThis.__wasmDone = true;
