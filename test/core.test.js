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
  generateVhdlRtlSource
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
  assert.equal(metadata.firstDataSector, 19);
  assert.equal(metadata.truncatedBytesPerSector, 0);
  assert.equal(vhdBytes.length, 76288);

  const check = verifyDynamicVhdImage(vhdBytes);
  assert.equal(check.ok, true);
  assert.equal(check.allocatedBlocks.length, 1);
  assert.equal(check.allocatedBlocks[0].startSector, 19);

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
