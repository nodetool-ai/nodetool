R"JS((async () => {
  const assert=(x,m)=>{if(!x) throw new Error(m);};
  const rejects=async(f,m)=>{try{await f();}catch(e){assert(e instanceof Error,m+' error identity');return;}throw new Error(m+' accepted');};
  const ap=navigator.gpu.requestAdapter(); assert(ap instanceof Promise,'adapter promise');
  const a=await ap, dp=a.requestDevice(); assert(dp instanceof Promise,'device promise');
  const d=await dp;
  await rejects(()=>d.createShaderModule({code:'this is not valid WGSL'}),'WGSL');
  const s=d.createShaderModule({code:`@group(0) @binding(0) var<storage,read_write> data: array<u32>;
    @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
      data[id.x] = data[id.x] * 3u + 7u;
    }`});
  const p=d.createComputePipeline({layout:'auto',compute:{module:s,entryPoint:'main'}});
  const input=new Uint32Array([0,1,17,255,65535,123456789,0xffffffff,42]);
  const expected=Array.from(input,x=>(Math.imul(x,3)+7)>>>0);
  for(let repeat=0;repeat<8;repeat++) {
    const b=d.createBuffer({size:input.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
    const read=d.createBuffer({size:input.byteLength,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    const group=d.createBindGroup({layout:p.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:b}}]});
    d.queue.writeBuffer(b,0,input);
    const enc=d.createCommandEncoder(), pass=enc.beginComputePass(); pass.setPipeline(p); pass.setBindGroup(0,group); pass.dispatchWorkgroups(input.length); pass.end();
    enc.copyBufferToBuffer(b,0,read,0,input.byteLength);
    const cmd=enc.finish(); d.queue.submit([cmd]);
    await rejects(()=>d.queue.submit([cmd]),'double submit');
    const fence=d.queue.onSubmittedWorkDone(); assert(fence instanceof Promise,'fence promise'); await fence;
    const map=read.mapAsync(GPUMapMode.READ); assert(map instanceof Promise,'map promise'); assert(read.mapState==='pending','nonblocking map'); await map;
    const range=read.getMappedRange(); assert(range instanceof ArrayBuffer,'ArrayBuffer');
    assert(range.byteLength===input.byteLength,'readback byte length');
    const expectedBytes=new Uint8Array(new Uint32Array(expected).buffer);
    assert(new Uint8Array(range).every((x,i)=>x===expectedBytes[i]),'exact expected bytes');
    assert(Array.from(new Uint32Array(range)).every((x,i)=>x===expected[i]),'compute bytes');
    read.unmap(); await rejects(()=>read.getMappedRange(),'unmapped'); read.destroy(); read.destroy(); b.destroy();
    await rejects(()=>d.queue.writeBuffer(b,0,input),'destroyed');
  }
  for(const size of [NaN,Infinity,-1,1.5,67108868]) await rejects(()=>d.createBuffer({size,usage:128}),'bad size');
  await rejects(()=>d.queue.writeBuffer({},0,input),'unknown');
  const d2=await a.requestDevice(); const other=d2.createBuffer({size:32,usage:8});
  await rejects(()=>d.queue.writeBuffer(other,0,input),'wrong device'); other.destroy();
  const pending=d.createBuffer({size:32,usage:1|8}); const m=pending.mapAsync(1); pending.destroy(); await rejects(()=>m,'cancel map');
  await rejects(()=>d.pushErrorScope('validation'),'unsupported scopes');

  // F5: Dynamic offsets on uniform buffer bindings.
  {
    const dynShader = d.createShaderModule({code:`
      struct Params { addend: u32 };
      @group(0) @binding(0) var<uniform> params: Params;
      @group(0) @binding(1) var<storage, read_write> outBuf: array<u32>;
      @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
        outBuf[id.x] = outBuf[id.x] + params.addend;
      }
    `});
    const bgl = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 4 } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }
      ]
    });
    const pl = d.createPipelineLayout({ bindGroupLayouts: [bgl] });
    const pipe = d.createComputePipeline({ layout: pl, compute: { module: dynShader, entryPoint: 'main' } });
    const uni = d.createBuffer({ size: 512, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const dst = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const read = d.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(uni, 0, new Uint32Array([10]));
    d.queue.writeBuffer(uni, 256, new Uint32Array([100]));
    d.queue.writeBuffer(dst, 0, new Uint32Array([1, 2, 3, 4]));
    const bg = d.createBindGroup({
      layout: bgl,
      entries: [
        { binding: 0, resource: { buffer: uni, offset: 0, size: 16 } },
        { binding: 1, resource: { buffer: dst } }
      ]
    });
    const enc = d.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg, [0]);
    pass.dispatchWorkgroups(4);
    pass.setBindGroup(0, bg, new Uint32Array([999, 256, 512]), 1, 1);
    pass.dispatchWorkgroups(4);
    pass.end();
    enc.copyBufferToBuffer(dst, 0, read, 0, 16);
    d.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const got = Array.from(new Uint32Array(read.getMappedRange()));
    assert(got.join(',') === '111,112,113,114', 'dynamic offset compute got ' + got.join(','));
    read.unmap(); read.destroy(); dst.destroy(); uni.destroy();
  }

  // F5: 3D textures, 2D array textures, mipLevelCount > 1, view dimensions, and byte budget.
  {
    // 3D texture write/copy/readback on slice z=1.
    const tex3d = d.createTexture({
      size: [2, 2, 2],
      dimension: '3d',
      format: 'rgba8unorm',
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING
    });
    assert(tex3d.dimension === '3d' && tex3d.depthOrArrayLayers === 2 && tex3d.mipLevelCount === 1, '3d texture props');
    const v3d = tex3d.createView({ dimension: '3d' });
    assert(!!v3d, '3d view');
    const sliceData = new Uint8Array([
      1,2,3,4,  5,6,7,8,  9,10,11,12,  13,14,15,16,
      21,22,23,24, 25,26,27,28, 29,30,31,32, 33,34,35,36
    ]);
    d.queue.writeTexture({ texture: tex3d }, sliceData, { bytesPerRow: 8, rowsPerImage: 2 }, [2, 2, 2]);
    const rb3d = d.createBuffer({ size: 512, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc3d = d.createCommandEncoder();
    enc3d.copyTextureToBuffer({ texture: tex3d, origin: [0, 0, 1] }, { buffer: rb3d, bytesPerRow: 256, rowsPerImage: 2 }, [2, 2, 1]);
    d.queue.submit([enc3d.finish()]);
    await rb3d.mapAsync(GPUMapMode.READ);
    const slice1 = new Uint8Array(rb3d.getMappedRange());
    assert(Array.from(slice1.slice(0, 4)).join(',') === '21,22,23,24', '3d slice z=1 pixel 0');
    assert(Array.from(slice1.slice(256, 260)).join(',') === '29,30,31,32', '3d slice z=1 row 1');
    // ASTRA-F-CPP-12: copying between distinct Z slices of the same 3D mip still overlaps the single 3D mip subresource.
    await rejects(() => d.createCommandEncoder().copyTextureToTexture(
      { texture: tex3d, origin: [0, 0, 0] }, { texture: tex3d, origin: [0, 0, 1] }, [2, 2, 1]
    ), '3d same-mip copy must reject');
    rb3d.unmap(); rb3d.destroy(); tex3d.destroy();

    // 2D array texture with mipLevelCount = 3 and 2d-array / 2d views.
    const arrTex = d.createTexture({
      size: [4, 4, 3],
      mipLevelCount: 3,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING
    });
    assert(arrTex.depthOrArrayLayers === 3 && arrTex.mipLevelCount === 3, '2d array mip props');
    assert(!!arrTex.createView({ dimension: '2d-array', baseArrayLayer: 1, arrayLayerCount: 2, baseMipLevel: 0, mipLevelCount: 2 }), '2d-array view');
    assert(!!arrTex.createView({ dimension: '2d', baseArrayLayer: 2, arrayLayerCount: 1, baseMipLevel: 1, mipLevelCount: 1 }), 'single-layer 2d mip view');
    // ASTRA-F-CPP-11: omitting `dimension` on a multi-layer 2D texture defaults to "2d-array" even for arrayLayerCount: 1.
    const defaultSingleLayerView = arrTex.createView({ baseArrayLayer: 2, arrayLayerCount: 1, baseMipLevel: 1, mipLevelCount: 1 });
    const arrBgl = d.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float', viewDimension: '2d-array' } }]
    });
    assert(!!d.createBindGroup({ layout: arrBgl, entries: [{ binding: 0, resource: defaultSingleLayerView }] }),
           'single-layer default view binds as 2d-array');
    const mip1Bytes = new Uint8Array([41,42,43,44, 45,46,47,48, 49,50,51,52, 53,54,55,56]);
    d.queue.writeTexture({ texture: arrTex, mipLevel: 1, origin: [0, 0, 2] }, mip1Bytes, { bytesPerRow: 8, rowsPerImage: 2 }, [2, 2, 1]);
    // ASTRA-F-CPP-12: copying between distinct array layers of the same mip is valid; overlapping layers reject.
    {
      const encLayerCopy = d.createCommandEncoder();
      encLayerCopy.copyTextureToTexture(
        { texture: arrTex, mipLevel: 1, origin: [0, 0, 2] },
        { texture: arrTex, mipLevel: 1, origin: [0, 0, 0] },
        [2, 2, 1]
      );
      const rbCopy = d.createBuffer({ size: 512, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      encLayerCopy.copyTextureToBuffer({ texture: arrTex, mipLevel: 1, origin: [0, 0, 0] }, { buffer: rbCopy, bytesPerRow: 256, rowsPerImage: 2 }, [2, 2, 1]);
      d.queue.submit([encLayerCopy.finish()]);
      await rbCopy.mapAsync(GPUMapMode.READ);
      const copied = new Uint8Array(rbCopy.getMappedRange());
      assert(Array.from(copied.slice(0, 4)).join(',') === '41,42,43,44', 'distinct array layer copy pixel 0');
      rbCopy.unmap(); rbCopy.destroy();
      await rejects(() => d.createCommandEncoder().copyTextureToTexture(
        { texture: arrTex, mipLevel: 0, origin: [0, 0, 0] },
        { texture: arrTex, mipLevel: 0, origin: [0, 0, 1] },
        [4, 4, 2]
      ), 'overlapping array layer copy must reject');
    }
    const rbMip = d.createBuffer({ size: 512, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encMip = d.createCommandEncoder();
    encMip.copyTextureToBuffer({ texture: arrTex, mipLevel: 1, origin: [0, 0, 2] }, { buffer: rbMip, bytesPerRow: 256, rowsPerImage: 2 }, [2, 2, 1]);
    d.queue.submit([encMip.finish()]);
    await rbMip.mapAsync(GPUMapMode.READ);
    const gotMip = new Uint8Array(rbMip.getMappedRange());
    assert(Array.from(gotMip.slice(0, 4)).join(',') === '41,42,43,44', 'mip 1 layer 2 pixel 0');
    rbMip.unmap(); rbMip.destroy(); arrTex.destroy();

    // Validation: excessive mipLevelCount and byte budget across layers/mips are rejected.
    await rejects(() => d.createTexture({ size: [4, 4, 1], mipLevelCount: 4, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST }), 'too many mips');
    await rejects(() => d.createTexture({ size: [2048, 2048, 5], format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST }), '3d/array budget exceeded');
    await rejects(() => d.createTexture({ size: [4096, 4096, 1], mipLevelCount: 2, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST }), 'mip budget exceeded');
  }

  // F5: Additional storage texture formats (r32float read-write, rgba32float write-only, bgra8unorm texture).
  {
    const bgra = d.createTexture({ size: [2, 2], format: 'bgra8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC });
    bgra.destroy();

    const r32 = d.createTexture({
      size: [4, 1],
      format: 'r32float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC
    });
    d.queue.writeTexture({ texture: r32 }, new Uint8Array(new Float32Array([1.5, 2.5, 3.5, 4.5]).buffer), { bytesPerRow: 16 }, [4, 1]);
    const rwShader = d.createShaderModule({code:`
      @group(0) @binding(0) var tex: texture_storage_2d<r32float, read_write>;
      @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
        let p = vec2i(i32(id.x), 0);
        let v = textureLoad(tex, p);
        textureStore(tex, p, vec4f(v.x * 2.0 + 1.0, 0.0, 0.0, 1.0));
      }
    `});
    const rwBgl = d.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'read-write', format: 'r32float', viewDimension: '2d' } }]
    });
    const rwPipe = d.createComputePipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [rwBgl] }),
      compute: { module: rwShader, entryPoint: 'main' }
    });
    const rwBg = d.createBindGroup({ layout: rwBgl, entries: [{ binding: 0, resource: r32.createView() }] });
    const rbR32 = d.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(rwPipe);
    pass.setBindGroup(0, rwBg);
    pass.dispatchWorkgroups(4);
    pass.end();
    enc.copyTextureToBuffer({ texture: r32 }, { buffer: rbR32, bytesPerRow: 256 }, [4, 1]);
    d.queue.submit([enc.finish()]);
    await rbR32.mapAsync(GPUMapMode.READ);
    const floats = Array.from(new Float32Array(rbR32.getMappedRange(), 0, 4));
    assert(floats.join(',') === '4,6,8,10', 'r32float read-write storage texture got ' + floats.join(','));
    rbR32.unmap(); rbR32.destroy(); r32.destroy();

    // rgba32float write-only storage texture + read-only storage texture copy.
    const src32 = d.createTexture({ size: [2, 1], format: 'rgba32float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST });
    const dst32 = d.createTexture({ size: [2, 1], format: 'rgba32float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC });
    d.queue.writeTexture({ texture: src32 }, new Uint8Array(new Float32Array([1,2,3,4, 5,6,7,8]).buffer), { bytesPerRow: 32 }, [2, 1]);
    const roShader = d.createShaderModule({code:`
      @group(0) @binding(0) var srcTex: texture_storage_2d<rgba32float, read>;
      @group(0) @binding(1) var dstTex: texture_storage_2d<rgba32float, write>;
      @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
        let p = vec2i(i32(id.x), 0);
        textureStore(dstTex, p, textureLoad(srcTex, p) * 2.0);
      }
    `});
    const roBgl = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'read-only', format: 'rgba32float', viewDimension: '2d' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } }
      ]
    });
    const roPipe = d.createComputePipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [roBgl] }),
      compute: { module: roShader, entryPoint: 'main' }
    });
    const roBg = d.createBindGroup({
      layout: roBgl,
      entries: [
        { binding: 0, resource: src32.createView() },
        { binding: 1, resource: dst32.createView() }
      ]
    });
    const rb32 = d.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc2 = d.createCommandEncoder();
    const pass2 = enc2.beginComputePass();
    pass2.setPipeline(roPipe);
    pass2.setBindGroup(0, roBg);
    pass2.dispatchWorkgroups(2);
    pass2.end();
    enc2.copyTextureToBuffer({ texture: dst32 }, { buffer: rb32, bytesPerRow: 256 }, [2, 1]);
    d.queue.submit([enc2.finish()]);
    await rb32.mapAsync(GPUMapMode.READ);
    const out32 = Array.from(new Float32Array(rb32.getMappedRange(), 0, 8));
    assert(out32.join(',') === '2,4,6,8,10,12,14,16', 'rgba32float read-only/write-only got ' + out32.join(','));
    rb32.unmap(); rb32.destroy(); src32.destroy(); dst32.destroy();
  }

  d2.destroy(); d.destroy();
  globalThis.computeResult='ok';
})().catch(e=>{globalThis.computeResult=String(e)+' '+String(e.stack??'');}))JS"
