import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  V_TH,
  K_EFF,
  WASM_PAGE_SIZE,
  DEFAULT_PAYLOAD,
  HardwareSingularityCore,
  compileMemoryMappedWasm,
  instantiateWasmModule,
  buildLinearMemoryPage,
  runParallelXorSlab,
  buildDynamicVhdImage,
  verifyDynamicVhdImage,
  readVhdBlock,
  computeOnesComplementChecksum,
  formatHex32,
  generateVhdlRtlSource,
  calculateVhdChs,
  calculateVhdGeometry,
  sha256Hex
} from "../src/hardware-singularity-core.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("Layer I: VHDL deterministic silicon gate model and IEEE RTL parity", () => {
  const core = new HardwareSingularityCore();
  const sat = core.executeVhdlClockTick(1.25, 0x0f0f, 0xf0f0);
  assert.equal(sat.CLK, 1);
  assert.equal(sat.REGIME, "CONDUCTION_SATURATED");
  assert.equal(sat.BUS_OUT, 0xffff);
  const expectedId = K_EFF * ((1.25 - V_TH) ** 2);
  assert.ok(Math.abs(sat.CONDUCT_I - expectedId) < 1e-9);

  const locked1 = core.executeVhdlClockTick(0.4, 0xaaaa, 0x5555);
  const locked2 = core.executeVhdlClockTick(0.4, 0xaaaa, 0x5555);
  assert.equal(locked1.CLK, 0);
  assert.equal(locked1.CONDUCT_I, 0);
  assert.equal(locked1.BUS_OUT, 0);
  assert.equal(locked1.REGIME, "VALENCE_LOCKED");
  assert.equal(locked2.CONDUCT_I, 0);

  const rst = core.executeVhdlClockTick(1.25, 0x0f0f, 0xf0f0, { reset: true });
  assert.equal(rst.CLK, 0);
  assert.equal(rst.RST, 1);
  assert.equal(rst.BUS_OUT, 0);

  const diskRtl = fs.readFileSync(path.join(ROOT, "rtl", "fraymus_rtl_core.vhd"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(generateVhdlRtlSource(), diskRtl);
});

test("Layer II: 106-byte transmuter.wasm exact binary, SLEB128 multiplier, and shared memory", async () => {
  const wasm = compileMemoryMappedWasm(DEFAULT_PAYLOAD);
  assert.equal(wasm.length, 106);
  assert.equal(formatHex32(computeOnesComplementChecksum(wasm)), "0xFFFFE957");

  const report = await instantiateWasmModule(wasm, 100);
  assert.equal(report.valid, true);
  assert.deepEqual(report.exports, ["transmute", "memory"]);
  assert.equal(report.transmuteResult, 200);
  assert.equal(report.memoryPage.length, WASM_PAGE_SIZE);
  assert.equal(report.payloadText, DEFAULT_PAYLOAD);

  // Multiplier 64 requires multi-byte SLEB128 [0xC0, 0x00] (not [0x40] which decodes as -64)
  const wasm64 = compileMemoryMappedWasm("SLEB_TEST", { multiplier: 64 });
  const rep64 = await instantiateWasmModule(wasm64, 3);
  assert.equal(rep64.transmuteResult, 192);

  // Shared memory section emits flags=0x03 min=1 max=1 and remains spec-valid
  const wasmShared = compileMemoryMappedWasm("SHARED", { sharedMemory: true });
  assert.equal(WebAssembly.validate(wasmShared), true);
  const memSecIdx = wasmShared.indexOf(0x05);
  assert.ok(memSecIdx > 0);
  assert.equal(wasmShared[memSecIdx + 3], 0x03);
});

test("Layer III: 4-partition involutive XOR slab recovers exact 64 KiB page", () => {
  const page = buildLinearMemoryPage(DEFAULT_PAYLOAD);
  page[65535] = 0xab;
  const pass1 = runParallelXorSlab(page, 4, 0x5a);
  assert.equal(pass1.workers.length, 4);
  assert.deepEqual(
    pass1.workers.map((w) => [w.start, w.end, w.keyHex]),
    [
      [0, 16384, "0x5A"],
      [16384, 32768, "0x5B"],
      [32768, 49152, "0x5C"],
      [49152, 65536, "0x5D"]
    ]
  );
  const pass2 = runParallelXorSlab(pass1.output, 4, 0x5a);
  assert.deepEqual(pass2.output, page);
});

test("Layer IV: Dynamic VHD builder preserves all 65536 bytes (zero 512B trailer loss) and rejects 1-byte tamper", () => {
  const page = buildLinearMemoryPage(DEFAULT_PAYLOAD);
  // Put distinct sentinel bytes at every 512B sector's last 4 bytes [508..511] to prove zero checksum overwrite
  for (let s = 0; s < 128; s++) {
    const base = s * 512 + 508;
    page[base] = 0xde;
    page[base + 1] = 0xad;
    page[base + 2] = 0xbe;
    page[base + 3] = s & 0xff;
  }

  const { vhdBytes, metadata } = buildDynamicVhdImage(page, { timestamp: 0 });
  // BAT has 2049 entries (disk rounded up to a whole CHS geometry), so data starts at sector 20.
  assert.equal(metadata.firstDataSector, 20);
  assert.equal(metadata.truncatedBytesPerSector, 0);
  assert.equal(vhdBytes.length, 76800);

  const check = verifyDynamicVhdImage(vhdBytes);
  assert.equal(check.ok, true);
  assert.equal(check.allocatedBlocks.length, 1);
  assert.equal(check.allocatedBlocks[0].startSector, 20);

  const recovered = readVhdBlock(vhdBytes, 0);
  assert.deepEqual(recovered, page);

  // 1-byte tamper rejection on footer & dynamic header
  const tamperedFooter = new Uint8Array(vhdBytes);
  tamperedFooter[tamperedFooter.length - 12] ^= 0x01;
  assert.equal(verifyDynamicVhdImage(tamperedFooter).ok, false);

  const tamperedDyn = new Uint8Array(vhdBytes);
  tamperedDyn[520] ^= 0x01;
  assert.equal(verifyDynamicVhdImage(tamperedDyn).ok, false);
});

test("Cross-language parity: Python and JS emit identical .wasm and .vhd binaries", () => {
  const pyCmd = process.platform === "win32" ? "python" : "python3";
  const pyScript = [
    "import json, sys",
    `sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "python"))})`,
    "from hardware_singularity_core import FraymusHardwareSingularity, DEFAULT_PAYLOAD",
    "core = FraymusHardwareSingularity()",
    "wasm = core.compile_memory_mapped_wasm(DEFAULT_PAYLOAD)",
    "page = core.build_linear_memory_page(DEFAULT_PAYLOAD)",
    "vhd, _ = core.build_dynamic_vhd_image(page)",
    "print(json.dumps({'wasm': wasm.hex(), 'vhd': vhd.hex()}))"
  ].join("; ");

  const out = JSON.parse(execFileSync(pyCmd, ["-c", pyScript], { encoding: "utf8" }));
  const jsWasm = Buffer.from(compileMemoryMappedWasm(DEFAULT_PAYLOAD)).toString("hex");
  const jsPage = buildLinearMemoryPage(DEFAULT_PAYLOAD);
  const { vhdBytes: jsVhd } = buildDynamicVhdImage(jsPage, { timestamp: 0 });

  assert.equal(out.wasm, jsWasm);
  assert.equal(out.vhd, Buffer.from(jsVhd).toString("hex"));
});

test("Repo parity: src/ <-> docs/ JS and python/ <-> docs/ Python copies match", (t) => {
  const docsJsPath = path.join(ROOT, "docs", "hardware-singularity-core.js");
  const docsPyPath = path.join(ROOT, "docs", "hardware_singularity_core.py");
  if (!fs.existsSync(docsJsPath) || !fs.existsSync(docsPyPath)) {
    t.skip("docs/ not included in published npm tarball");
    return;
  }
  const srcJs = fs.readFileSync(path.join(ROOT, "src", "hardware-singularity-core.js"), "utf8");
  const docsJs = fs.readFileSync(docsJsPath, "utf8");
  assert.equal(docsJs, srcJs);

  const srcPy = fs.readFileSync(path.join(ROOT, "python", "hardware_singularity_core.py"), "utf8");
  const docsPy = fs.readFileSync(docsPyPath, "utf8");
  assert.equal(docsPy, srcPy);
});

// ---------------------------------------------------------------------------
// Regression tests for the 2026-12-04 review.
// ---------------------------------------------------------------------------

function refreshFooter(vhd) {
  // recompute the footer checksum and copy it to both ends
  const f = vhd.slice(vhd.length - 512);
  f.fill(0, 64, 68);
  new DataView(f.buffer).setUint32(64, computeOnesComplementChecksum(f), false);
  vhd.set(f, 0);
  vhd.set(f, vhd.length - 512);
}

function refreshDynHeader(vhd) {
  const d = vhd.slice(512, 1536);
  d.fill(0, 36, 40);
  new DataView(d.buffer).setUint32(36, computeOnesComplementChecksum(d), false);
  vhd.set(d, 512);
}

test("Review: the disk size follows the CHS geometry and covers every requested block", () => {
  const page = new Uint8Array(65536).fill(7);
  const { vhdBytes, metadata } = buildDynamicVhdImage([{ batIndex: 0, data: page }, { batIndex: 2047, data: page }]);
  const v = new DataView(vhdBytes.buffer);
  const footerOff = vhdBytes.length - 512;
  const cyl = v.getUint16(footerOff + 56, false), heads = vhdBytes[footerOff + 58], spt = vhdBytes[footerOff + 59];
  const chsBytes = cyl * heads * spt * 512;
  assert.equal(Number(v.getBigUint64(footerOff + 48, false)), chsBytes); // current size == CHS size
  assert.equal(Number(v.getBigUint64(footerOff + 40, false)), chsBytes); // original size too
  assert.ok(chsBytes >= 2048 * 65536);
  assert.ok(2048 * 65536 <= chsBytes, "block 2047 ends inside the CHS disk");
  assert.equal(metadata.requestedTableEntries, 2048);
  assert.ok(metadata.maxTableEntries * 65536 >= chsBytes, "BAT covers the disk");
  const check = verifyDynamicVhdImage(vhdBytes);
  assert.equal(check.ok, true);
  assert.equal(check.diskBytes, chsBytes);
  assert.deepEqual(readVhdBlock(vhdBytes, 2047), page);

  for (const req of [512, 65536, 3 * 1024 * 1024, 2 ** 30, 2 ** 40, 300 * 2 ** 30]) {
    const g = calculateVhdGeometry(req);
    const product = BigInt(g.chs.cylinders * g.chs.heads * g.chs.sectorsPerTrack) * 512n;
    const max = g.chs.cylinders === 65535 && g.chs.heads === 16 && g.chs.sectorsPerTrack === 255;
    if (max) assert.equal(g.currentSize, BigInt(req));
    else { assert.equal(g.currentSize, product); assert.ok(product >= BigInt(req)); }
  }
});

test("Review: a block beyond the CHS disk (the 1.0.0 layout) is reported unreachable", () => {
  const page = new Uint8Array(65536).fill(1);
  const { vhdBytes } = buildDynamicVhdImage([{ batIndex: 2047, data: page }]);
  const vhd = new Uint8Array(vhdBytes);
  // Rewrite the footer as 1.0.0 did: size 2048 * 64 KiB, CHS rounded down (963/16/17).
  const chs = calculateVhdChs(2048 * 65536);
  const f = vhd.length - 512;
  const v = new DataView(vhd.buffer);
  v.setBigUint64(f + 40, BigInt(2048 * 65536), false);
  v.setBigUint64(f + 48, BigInt(2048 * 65536), false);
  v.setUint16(f + 56, chs.cylinders, false);
  vhd[f + 58] = chs.heads;
  vhd[f + 59] = chs.sectorsPerTrack;
  refreshFooter(vhd);
  const r = verifyDynamicVhdImage(vhd);
  assert.equal(r.ok, false);
  assert.match(r.error, /BAT\[2047\] is beyond/);
});

test("Review: blockSize 2^32 is refused by the builder and blockSize 0 by the verifier", () => {
  assert.throws(() => buildDynamicVhdImage([], { blockSize: 2 ** 32 }), RangeError);
  const { vhdBytes } = buildDynamicVhdImage(buildLinearMemoryPage(DEFAULT_PAYLOAD));
  const bad = new Uint8Array(vhdBytes);
  new DataView(bad.buffer).setUint32(512 + 32, 0, false);
  refreshDynHeader(bad);
  assert.equal(verifyDynamicVhdImage(bad).ok, false);
});

test("Review: duplicate BAT entries, cleared bitmaps and (with hashes) changed data are detected", () => {
  const page = new Uint8Array(65536);
  page.set(new TextEncoder().encode("HELLO-VHD"), 0);
  const base = buildDynamicVhdImage([{ batIndex: 0, data: page }, { batIndex: 1, data: page }]);
  const md = base.metadata;
  assert.equal(verifyDynamicVhdImage(base.vhdBytes, { blockSha256: md.blockSha256 }).ok, true);
  assert.equal(verifyDynamicVhdImage(base.vhdBytes, { blockSha256: md.blockSha256 }).blockHashesChecked, 2);
  assert.equal(md.blockSha256[0], sha256Hex(page));

  const dup = new Uint8Array(base.vhdBytes);
  const dv = new DataView(dup.buffer);
  dv.setUint32(md.tableOffset + 4, dv.getUint32(md.tableOffset, false), false);
  const rDup = verifyDynamicVhdImage(dup);
  assert.equal(rDup.ok, false);
  assert.match(rDup.error, /overlap/);

  const nobm = new Uint8Array(base.vhdBytes);
  nobm.fill(0, md.batMap[0].byteOffset, md.batMap[0].byteOffset + md.bitmapPaddedSize);
  const rBm = verifyDynamicVhdImage(nobm);
  assert.equal(rBm.ok, false);
  assert.match(rBm.error, /bitmap bit is clear/);

  // A cleared bit over an all-zero sector is legal (unwritten sector).
  const partial = buildDynamicVhdImage(new Uint8Array(65536));
  const pv = new Uint8Array(partial.vhdBytes);
  pv[partial.metadata.batMap[0].byteOffset] = 0x7f;
  const rPartial = verifyDynamicVhdImage(pv);
  assert.equal(rPartial.ok, true);
  assert.equal(rPartial.allocatedBlocks[0].writtenSectors, 127);

  // VHD has no data checksum: a flipped data byte passes the structural check and is caught by the hashes.
  const flip = new Uint8Array(base.vhdBytes);
  flip[md.batMap[0].dataOffset] ^= 0xff;
  assert.equal(verifyDynamicVhdImage(flip).ok, true);
  const rFlip = verifyDynamicVhdImage(flip, { blockSha256: md.blockSha256 });
  assert.equal(rFlip.ok, false);
  assert.match(rFlip.error, /SHA-256 mismatch/);
  assert.equal(verifyDynamicVhdImage(base.vhdBytes, { blockSha256: { 5: md.blockSha256[0] } }).ok, false);
});

test("Review: sha256Hex matches node:crypto", async () => {
  const { createHash, randomBytes } = await import("node:crypto");
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 65536]) {
    const b = randomBytes(n);
    assert.equal(sha256Hex(b), createHash("sha256").update(b).digest("hex"), `n=${n}`);
  }
});

test("Review: QEMU exposes every requested block (skipped when qemu-img is absent)", (t) => {
  const candidates = ["qemu-img", "C:/Program Files/qemu/qemu-img.exe"];
  let qemu = null;
  for (const c of candidates) {
    try { execFileSync(c, ["--version"], { stdio: "ignore" }); qemu = c; break; } catch { /* not here */ }
  }
  if (!qemu) { t.skip("qemu-img not installed"); return; }
  const page = new Uint8Array(65536);
  for (let i = 0; i < page.length; i++) page[i] = (i * 31) & 0xff;
  const { vhdBytes } = buildDynamicVhdImage([{ batIndex: 0, data: page }, { batIndex: 2047, data: page }]);
  const dir = fs.mkdtempSync(path.join(ROOT, ".qemu-test-"));
  try {
    const vhdPath = path.join(dir, "t.vhd");
    const rawPath = path.join(dir, "t.raw");
    fs.writeFileSync(vhdPath, vhdBytes);
    const info = JSON.parse(execFileSync(qemu, ["info", "--output=json", vhdPath], { encoding: "utf8" }));
    assert.equal(info.format, "vpc");
    assert.ok(info["virtual-size"] >= 2048 * 65536);
    execFileSync(qemu, ["convert", "-f", "vpc", "-O", "raw", vhdPath, rawPath]);
    const fd = fs.openSync(rawPath, "r");
    const got = Buffer.alloc(65536);
    fs.readSync(fd, got, 0, 65536, 2047 * 65536);
    fs.closeSync(fd);
    assert.deepEqual(new Uint8Array(got), page);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
