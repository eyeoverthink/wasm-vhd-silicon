/**
 * Fraymus Hardware Singularity Core (JavaScript / Browser / Node ESM)
 * Zero-dependency 4-layer stack:
 *   I.   IEEE VHDL RTL source generator & deterministic silicon gate model
 *   II.  Hand-assembled WebAssembly 1.0 binary compiler (standard & shared memory)
 *   III. 4-partition involutive XOR slab engine (SharedArrayBuffer or Transferable)
 *   IV.  Spec-compliant Microsoft Dynamic VHD (vpc.c) builder & integrity verifier
 */

export const PHI = 1.618033988749895;
export const V_TH = 0.6180339887;
export const K_EFF = 1400.0 * 0.05;
export const WASM_PAGE_SIZE = 65536;
export const SECTOR_SIZE = 512;
export const BAT_ENTRIES_MAX = 2048;
export const DEFAULT_PAYLOAD = "FRAYMUS_HARDWARE_PERSISTENCE_VECTOR_OK";
export const VHD_UNALLOCATED_ENTRY = 0xFFFFFFFF;
export const VHD_DEFAULT_UNIQUE_ID = Uint8Array.from([
  0x46, 0x52, 0x41, 0x59, 0x4d, 0x55, 0x53, 0x2d,
  0x47, 0x45, 0x4e, 0x31, 0x31, 0x32, 0x00, 0x01
]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Normalize ArrayBuffer or ArrayBufferView input to Uint8Array.
 * @param {Uint8Array|ArrayBuffer|Array<number>} input
 * @returns {Uint8Array}
 */
export function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (Array.isArray(input)) return Uint8Array.from(input);
  throw new TypeError("Expected Uint8Array, ArrayBuffer, TypedArray, or byte array");
}

/**
 * Encode a non-negative integer as unsigned LEB128.
 * @param {number} value
 * @returns {number[]}
 */
export function encodeUleb128(value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`ULEB128 requires non-negative integer, got ${value}`);
  }
  const out = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

/**
 * Encode a signed 32-bit integer as signed LEB128 (for WASM i32.const).
 * @param {number} value
 * @returns {number[]}
 */
export function encodeSleb128(value) {
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) {
    throw new RangeError(`SLEB128 requires 32-bit signed integer, got ${value}`);
  }
  const out = [];
  let v = value | 0;
  while (true) {
    const byte = v & 0x7f;
    v >>= 7;
    const signBit = (byte & 0x40) !== 0;
    if ((v === 0 && !signBit) || (v === -1 && signBit)) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

/**
 * Compute unsigned 32-bit one's-complement checksum (~sum(bytes) & 0xFFFFFFFF).
 * Fixes signed bitwise-NOT negative display bugs.
 * @param {Uint8Array|ArrayBuffer|Array<number>} data
 * @returns {number}
 */
export function computeOnesComplementChecksum(data) {
  const bytes = toUint8Array(data);
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    sum = (sum + bytes[i]) >>> 0;
  }
  return (~sum) >>> 0;
}

/**
 * Format an unsigned 32-bit integer as canonical uppercase 0xXXXXXXXX hex.
 * @param {number} value
 * @returns {string}
 */
export function formatHex32(value) {
  return "0x" + (value >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

/**
 * Emit synthesizable IEEE VHDL-2008 RTL source matching the Layer I clocked XOR ALU.
 * @returns {string}
 */
export function generateVhdlRtlSource() {
  return [
    "-- Synthesizable IEEE VHDL-2008 RTL Core for Fraymus Hardware Singularity",
    "-- Synchronous clock toggle, active-high reset, gate-qualified 16-bit XOR ALU.",
    "",
    "library ieee;",
    "use ieee.std_logic_1164.all;",
    "use ieee.numeric_std.all;",
    "",
    "entity fraymus_rtl_core is",
    "    port (",
    "        clk       : in  std_logic;",
    "        rst       : in  std_logic;",
    "        gate_en   : in  std_logic; -- '1' when Vg >= Vth (phi^-1 = 0.6180339887V)",
    "        reg_a     : in  std_logic_vector(15 downto 0);",
    "        reg_b     : in  std_logic_vector(15 downto 0);",
    "        bus_out   : out std_logic_vector(15 downto 0);",
    "        clk_phase : out std_logic",
    "    );",
    "end entity fraymus_rtl_core;",
    "",
    "architecture rtl of fraymus_rtl_core is",
    "    signal phase_reg : std_logic := '0';",
    "    signal out_reg   : std_logic_vector(15 downto 0) := (others => '0');",
    "begin",
    "    process (clk) is",
    "    begin",
    "        if rising_edge(clk) then",
    "            if rst = '1' then",
    "                phase_reg <= '0';",
    "                out_reg   <= (others => '0');",
    "            else",
    "                phase_reg <= not phase_reg;",
    "                if gate_en = '1' then",
    "                    out_reg <= reg_a xor reg_b;",
    "                else",
    "                    out_reg <= (others => '0');",
    "                end if;",
    "            end if;",
    "        end if;",
    "    end process;",
    "",
    "    clk_phase <= phase_reg;",
    "    bus_out   <= out_reg;",
    "end architecture rtl;",
    ""
  ].join("\n");
}

/**
 * Layer I + IV stateful hardware & vpc.c block driver model.
 */
export class HardwareSingularityCore {
  constructor() {
    this.phi = PHI;
    this.vTh = V_TH;
    this.wasmPageSize = WASM_PAGE_SIZE;
    this.sectorSize = SECTOR_SIZE;
    this.batEntriesMax = BAT_ENTRIES_MAX;

    this.vhdlRegisters = {
      CLK: 0,
      RST: 0,
      GATE_V: 0.0,
      ELECTRIC_FIELD: 0.0,
      CONDUCT_I: 0.0,
      REG_A: 0x0000,
      REG_B: 0x0000,
      BUS_OUT: 0x0000,
      REGIME: "VALENCE_LOCKED",
      TICK_COUNT: 0
    };

    this.bdrvVpcState = {
      bat_offset: 1536,
      free_data_block_offset: 1536 + BAT_ENTRIES_MAX * 4,
      max_table_entries: BAT_ENTRIES_MAX,
      block_size: 0x200000,
      pagetable: new Array(BAT_ENTRIES_MAX).fill(VHD_UNALLOCATED_ENTRY)
    };
  }

  /**
   * Step the deterministic VHDL register + square-law transistor conduction model.
   * @param {number} gateVInput
   * @param {number} dataA
   * @param {number} dataB
   * @param {{ leakageMode?: "zero" | "subthreshold", reset?: boolean }} [options]
   */
  executeVhdlClockTick(gateVInput, dataA, dataB, options = {}) {
    const leakageMode = options.leakageMode ?? "zero";
    const reset = Boolean(options.reset);

    if (reset) {
      this.vhdlRegisters.CLK = 0;
      this.vhdlRegisters.RST = 1;
      this.vhdlRegisters.GATE_V = 0.0;
      this.vhdlRegisters.ELECTRIC_FIELD = 0.0;
      this.vhdlRegisters.CONDUCT_I = 0.0;
      this.vhdlRegisters.REG_A = 0;
      this.vhdlRegisters.REG_B = 0;
      this.vhdlRegisters.BUS_OUT = 0;
      this.vhdlRegisters.REGIME = "RESET";
      return { ...this.vhdlRegisters };
    }

    const vg = Number(gateVInput);
    if (!Number.isFinite(vg)) {
      throw new RangeError(`gateVInput must be finite, got ${gateVInput}`);
    }

    this.vhdlRegisters.CLK ^= 1;
    this.vhdlRegisters.RST = 0;
    this.vhdlRegisters.GATE_V = vg;
    this.vhdlRegisters.REG_A = dataA & 0xffff;
    this.vhdlRegisters.REG_B = dataB & 0xffff;
    this.vhdlRegisters.TICK_COUNT += 1;

    if (vg >= this.vTh) {
      const electricField = vg - this.vTh;
      this.vhdlRegisters.ELECTRIC_FIELD = electricField;
      this.vhdlRegisters.CONDUCT_I = K_EFF * (electricField ** 2);
      this.vhdlRegisters.BUS_OUT = this.vhdlRegisters.REG_A ^ this.vhdlRegisters.REG_B;
      this.vhdlRegisters.REGIME = "CONDUCTION_SATURATED";
    } else {
      this.vhdlRegisters.ELECTRIC_FIELD = 0.0;
      if (leakageMode === "subthreshold") {
        // Deterministic sub-threshold Boltzmann tail capped well below threshold
        this.vhdlRegisters.CONDUCT_I = 1e-6 * Math.exp((vg - this.vTh) / 0.05);
      } else {
        this.vhdlRegisters.CONDUCT_I = 0.0;
      }
      this.vhdlRegisters.BUS_OUT = 0x0000;
      this.vhdlRegisters.REGIME = "VALENCE_LOCKED";
    }

    return { ...this.vhdlRegisters };
  }
}

function makeWasmSection(sectionId, bodyBytes) {
  return [sectionId, ...encodeUleb128(bodyBytes.length), ...bodyBytes];
}

/**
 * Layer II: Compile a standalone valid WebAssembly 1.0 module with exported
 * `transmute(i32) -> i32`, 1-page (64 KiB) exported `memory`, and active data segment at offset 0.
 * @param {string|Uint8Array} payload
 * @param {{ multiplier?: number, sharedMemory?: boolean }} [options]
 * @returns {Uint8Array}
 */
export function compileMemoryMappedWasm(payload = DEFAULT_PAYLOAD, options = {}) {
  const multiplier = options.multiplier ?? 2;
  const sharedMemory = Boolean(options.sharedMemory);
  const stringBytes = typeof payload === "string" ? textEncoder.encode(payload) : toUint8Array(payload);

  if (stringBytes.length > WASM_PAGE_SIZE) {
    throw new RangeError(`Payload exceeds 64 KiB linear memory page (${stringBytes.length} > ${WASM_PAGE_SIZE})`);
  }

  const magic = [0x00, 0x61, 0x73, 0x6d];
  const version = [0x01, 0x00, 0x00, 0x00];

  // Type section: 1 type (i32) -> (i32)
  const typeSec = makeWasmSection(0x01, [0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f]);
  // Function section: 1 func of type 0
  const funcSec = makeWasmSection(0x03, [0x01, 0x00]);
  // Memory section: flags=0x00 min=1 (standard) OR flags=0x03 min=1 max=1 (shared)
  const memBody = sharedMemory ? [0x01, 0x03, 0x01, 0x01] : [0x01, 0x00, 0x01];
  const memSec = makeWasmSection(0x05, memBody);

  // Export section: "transmute" (func 0), "memory" (mem 0)
  const funcName = textEncoder.encode("transmute");
  const memName = textEncoder.encode("memory");
  const exportSec = makeWasmSection(0x07, [
    0x02,
    funcName.length, ...funcName, 0x00, 0x00,
    memName.length, ...memName, 0x02, 0x00
  ]);

  // Code section: local.get 0, i32.const <multiplier>, i32.mul, end
  const funcBody = [0x00, 0x20, 0x00, 0x41, ...encodeSleb128(multiplier), 0x6c, 0x0b];
  const codeSec = makeWasmSection(0x0a, [0x01, ...encodeUleb128(funcBody.length), ...funcBody]);

  // Data section: active segment on mem 0 at i32.const 0
  const dataSec = makeWasmSection(0x0b, [
    0x01, 0x00, 0x41, 0x00, 0x0b, ...encodeUleb128(stringBytes.length), ...stringBytes
  ]);

  return Uint8Array.from([
    ...magic,
    ...version,
    ...typeSec,
    ...funcSec,
    ...memSec,
    ...exportSec,
    ...codeSec,
    ...dataSec
  ]);
}

/**
 * Expand a payload into a zero-padded 64 KiB linear memory page image.
 * @param {string|Uint8Array} payload
 * @returns {Uint8Array}
 */
export function buildLinearMemoryPage(payload = DEFAULT_PAYLOAD) {
  const bytes = typeof payload === "string" ? textEncoder.encode(payload) : toUint8Array(payload);
  if (bytes.length > WASM_PAGE_SIZE) {
    throw new RangeError(`Payload exceeds 64 KiB linear memory page (${bytes.length} > ${WASM_PAGE_SIZE})`);
  }
  const page = new Uint8Array(WASM_PAGE_SIZE);
  page.set(bytes, 0);
  return page;
}

/**
 * Validate and instantiate a compiled WASM module in the host VM, inspecting exported linear memory.
 * @param {Uint8Array} wasmBytes
 * @param {number} [testInput=100]
 */
export async function instantiateWasmModule(wasmBytes, testInput = 100) {
  const bytes = toUint8Array(wasmBytes);
  const valid = WebAssembly.validate(bytes);
  const checksum = computeOnesComplementChecksum(bytes);
  if (!valid) {
    return {
      valid: false,
      byteLength: bytes.length,
      checksum,
      checksumHex: formatHex32(checksum),
      exports: [],
      transmuteResult: null,
      payloadText: "",
      memoryPage: new Uint8Array(0)
    };
  }

  const { instance } = await WebAssembly.instantiate(bytes);
  const exportKeys = Object.keys(instance.exports);
  const transmuteResult =
    typeof instance.exports.transmute === "function"
      ? instance.exports.transmute(testInput)
      : null;

  let memoryPage = new Uint8Array(0);
  let payloadText = "";
  if (instance.exports.memory instanceof WebAssembly.Memory) {
    const view = new Uint8Array(instance.exports.memory.buffer);
    memoryPage = new Uint8Array(view.length);
    memoryPage.set(view);
    const nullIdx = view.indexOf(0);
    const end = nullIdx >= 0 ? nullIdx : Math.min(view.length, 512);
    payloadText = textDecoder.decode(view.slice(0, end));
  }

  return {
    valid: true,
    byteLength: bytes.length,
    checksum,
    checksumHex: formatHex32(checksum),
    exports: exportKeys,
    transmuteResult,
    payloadText,
    memoryPage
  };
}

/**
 * Layer III: Partition a buffer into `workerCount` equal spans and apply key `(baseKey + tId) & 0xFF`.
 * The transform is an involution: running twice with identical options recovers the exact original bytes.
 * @param {Uint8Array} pageBytes
 * @param {number} [workerCount=4]
 * @param {number} [baseKey=0x5A]
 */
export function runParallelXorSlab(pageBytes, workerCount = 4, baseKey = 0x5a) {
  const input = toUint8Array(pageBytes);
  if (!Number.isInteger(workerCount) || workerCount < 1 || input.length % workerCount !== 0) {
    throw new RangeError(`Buffer length (${input.length}) must divide evenly by workerCount (${workerCount})`);
  }

  const chunkSize = input.length / workerCount;
  const output = new Uint8Array(input.length);
  const workers = [];

  for (let tId = 0; tId < workerCount; tId++) {
    const start = tId * chunkSize;
    const end = start + chunkSize;
    const key = (baseKey + tId) & 0xff;
    let sum = 0;
    for (let i = start; i < end; i++) {
      const val = input[i] ^ key;
      output[i] = val;
      sum = (sum + val) >>> 0;
    }
    const checksum = (~sum) >>> 0;
    workers.push({
      tId,
      start,
      end,
      key,
      keyHex: "0x" + key.toString(16).toUpperCase().padStart(2, "0"),
      checksum,
      checksumHex: formatHex32(checksum)
    });
  }

  return { output, workers };
}

/**
 * Compute Microsoft VHD CHS geometry per the VHD Image Format Specification / QEMU vpc.c.
 * @param {number|bigint} currentSizeBytes
 * @returns {{ cylinders: number, heads: number, sectorsPerTrack: number }}
 */
export function calculateVhdChs(currentSizeBytes) {
  const maxTotalSectors = 65535 * 16 * 255;
  let totalSectors = Number(BigInt(currentSizeBytes) / 512n);
  if (totalSectors > maxTotalSectors) totalSectors = maxTotalSectors;

  let sectorsPerTrack;
  let heads;
  let cylindersTimesHeads;

  if (totalSectors >= 65535 * 16 * 63) {
    sectorsPerTrack = 255;
    heads = 16;
    cylindersTimesHeads = Math.floor(totalSectors / sectorsPerTrack);
  } else {
    sectorsPerTrack = 17;
    cylindersTimesHeads = Math.floor(totalSectors / sectorsPerTrack);
    heads = Math.floor((cylindersTimesHeads + 1023) / 1024);
    if (heads < 4) heads = 4;
    if (cylindersTimesHeads >= heads * 1024 || heads > 16) {
      sectorsPerTrack = 31;
      heads = 16;
      cylindersTimesHeads = Math.floor(totalSectors / sectorsPerTrack);
    }
    if (cylindersTimesHeads >= heads * 1024) {
      sectorsPerTrack = 63;
      heads = 16;
      cylindersTimesHeads = Math.floor(totalSectors / sectorsPerTrack);
    }
  }

  const cylinders = Math.min(0xffff, Math.floor(cylindersTimesHeads / heads));
  return { cylinders, heads, sectorsPerTrack };
}

/**
 * Disk geometry and size for a requested capacity, rounded UP so that every requested byte is addressable.
 * Readers such as Virtual PC and QEMU (for creator "fray") take the disk size from the CHS fields, not the
 * "current size" field, so the current size is set to cylinders * heads * sectorsPerTrack * 512. Only at the
 * maximum geometry (65535/16/255) do readers fall back to the current size field, which is then the request.
 * @param {number|bigint} requestedBytes
 * @returns {{ chs: { cylinders: number, heads: number, sectorsPerTrack: number }, currentSize: bigint }}
 */
export function calculateVhdGeometry(requestedBytes) {
  const requested = BigInt(requestedBytes);
  const chs = calculateVhdChs(requested);
  const maxGeometry = { cylinders: 65535, heads: 16, sectorsPerTrack: 255 };
  if (chs.cylinders === 65535 && chs.heads === 16 && chs.sectorsPerTrack === 255) {
    return { chs, currentSize: requested };
  }
  const perCylinder = BigInt(chs.heads * chs.sectorsPerTrack * SECTOR_SIZE);
  const cylinders = (requested + perCylinder - 1n) / perCylinder;
  if (cylinders > 65535n) return { chs: maxGeometry, currentSize: requested };
  return {
    chs: { cylinders: Number(cylinders), heads: chs.heads, sectorsPerTrack: chs.sectorsPerTrack },
    currentSize: cylinders * perCylinder
  };
}

/** Bytes a CHS-based reader exposes for this footer (current size at the maximum geometry). */
function addressableDiskBytes(chs, currentSize) {
  if (chs.cylinders === 65535 && chs.heads === 16 && chs.sectorsPerTrack === 255) return currentSize;
  const chsBytes = BigInt(chs.cylinders) * BigInt(chs.heads) * BigInt(chs.sectorsPerTrack) * 512n;
  return chsBytes < currentSize ? chsBytes : currentSize;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

/**
 * Synchronous SHA-256 (FIPS 180-4), so the VHD builder and verifier can stay synchronous.
 * @param {Uint8Array} bytes
 * @returns {string} lowercase hex digest
 */
export function sha256Hex(bytes) {
  const data = toUint8Array(bytes);
  const bitLen = data.length * 8;
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const pv = new DataView(padded.buffer);
  pv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  pv.setUint32(padded.length - 4, bitLen >>> 0, false);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = pv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  let hex = "";
  for (let i = 0; i < 8; i++) hex += h[i].toString(16).padStart(8, "0");
  return hex;
}

function alignUp(value, alignment) {
  return Math.ceil(value / alignment) * alignment;
}

function normalizeAllocatedBlocks(blocksInput) {
  const entries = [];
  if (blocksInput instanceof Map) {
    for (const [idx, data] of blocksInput.entries()) {
      entries.push([idx, toUint8Array(data)]);
    }
  } else if (Array.isArray(blocksInput)) {
    for (let i = 0; i < blocksInput.length; i++) {
      const item = blocksInput[i];
      if (item && typeof item === "object" && "batIndex" in item && "data" in item) {
        entries.push([item.batIndex, toUint8Array(item.data)]);
      } else {
        entries.push([i, toUint8Array(item)]);
      }
    }
  } else if (blocksInput instanceof Uint8Array || blocksInput instanceof ArrayBuffer) {
    entries.push([0, toUint8Array(blocksInput)]);
  } else {
    throw new TypeError("blocksInput must be Uint8Array, ArrayBuffer, Map, or Array");
  }
  return entries.sort((a, b) => a[0] - b[0]);
}

function buildVhdFooterBytes({
  totalVirtualSize,
  chs,
  timestamp,
  uniqueId
}) {
  const footer = new Uint8Array(SECTOR_SIZE);
  const view = new DataView(footer.buffer);
  footer.set(textEncoder.encode("conectix"), 0); // cookie
  view.setUint32(8, 0x00000002, false);  // features: reserved bit 1 set
  view.setUint32(12, 0x00010000, false); // file format version 1.0
  view.setBigUint64(16, 512n, false);    // data offset -> Dynamic Disk Header at 512
  view.setUint32(24, timestamp >>> 0, false);
  footer.set(textEncoder.encode("fray"), 28); // creator application
  view.setUint32(32, 0x00010000, false); // creator version 1.0
  footer.set(textEncoder.encode("Wi2k"), 36); // creator host OS
  view.setBigUint64(40, totalVirtualSize, false);
  view.setBigUint64(48, totalVirtualSize, false);
  view.setUint16(56, chs.cylinders, false);
  footer[58] = chs.heads;
  footer[59] = chs.sectorsPerTrack;
  view.setUint32(60, 3, false);          // disk type 3 = Dynamic
  view.setUint32(64, 0, false);          // checksum zeroed while summing
  footer.set(uniqueId, 68);
  footer[84] = 0;                        // saved state

  const checksum = computeOnesComplementChecksum(footer);
  view.setUint32(64, checksum, false);
  return { footer, checksum };
}

function buildVhdDynamicHeaderBytes({ maxTableEntries, blockSize, tableOffset }) {
  const dyn = new Uint8Array(1024);
  const view = new DataView(dyn.buffer);
  dyn.set(textEncoder.encode("cxsparse"), 0);
  view.setBigUint64(8, 0xffffffffffffffffn, false); // unused data offset
  view.setBigUint64(16, BigInt(tableOffset), false); // BAT offset = 1536
  view.setUint32(24, 0x00010000, false);             // header version 1.0
  view.setUint32(28, maxTableEntries >>> 0, false);
  view.setUint32(32, blockSize >>> 0, false);
  view.setUint32(36, 0, false);                      // checksum zeroed while summing

  const checksum = computeOnesComplementChecksum(dyn);
  view.setUint32(36, checksum, false);
  return { dynamicHeader: dyn, checksum };
}

/**
 * Layer IV: Build a real Microsoft Dynamic VHD image with header copy, cxsparse dynamic header,
 * sector-aligned BAT, per-block sector bitmaps, full uncorrupted data spans, and trailing footer.
 * Zero payload bytes are overwritten by checksums.
 * The disk size is rounded up to a whole CHS geometry so every requested block is addressable; the BAT may
 * therefore hold one entry more than `maxTableEntries` (see metadata.requestedTableEntries).
 * VHD has no checksum over data blocks: metadata.blockSha256 holds a SHA-256 per allocated block, which
 * verifyDynamicVhdImage(bytes, { blockSha256 }) checks. Keep it outside the image (or sign it) if you need it.
 * @param {Uint8Array|ArrayBuffer|Map<number, Uint8Array>|Array<{batIndex: number, data: Uint8Array}|Uint8Array>} blocksInput
 * @param {{ maxTableEntries?: number, blockSize?: number, timestamp?: number, uniqueId?: Uint8Array }} [options]
 */
export function buildDynamicVhdImage(blocksInput, options = {}) {
  const maxTableEntries = options.maxTableEntries ?? BAT_ENTRIES_MAX;
  const blockSize = options.blockSize ?? WASM_PAGE_SIZE;
  const timestamp = options.timestamp ?? 0;
  const uniqueId = options.uniqueId ? toUint8Array(options.uniqueId) : VHD_DEFAULT_UNIQUE_ID;

  if (!Number.isInteger(maxTableEntries) || maxTableEntries < 1) {
    throw new RangeError(`maxTableEntries must be positive integer, got ${maxTableEntries}`);
  }
  if (!Number.isInteger(blockSize) || blockSize < SECTOR_SIZE || blockSize % SECTOR_SIZE !== 0 || blockSize > 0x80000000) {
    throw new RangeError(`blockSize must be a multiple of 512 between 512 and 2^31, got ${blockSize}`);
  }
  if (uniqueId.length !== 16) {
    throw new RangeError(`uniqueId must be exactly 16 bytes, got ${uniqueId.length}`);
  }

  const allocatedBlocks = normalizeAllocatedBlocks(blocksInput);
  const seenIndices = new Set();
  for (const [batIndex, data] of allocatedBlocks) {
    if (!Number.isInteger(batIndex) || batIndex < 0 || batIndex >= maxTableEntries) {
      throw new RangeError(`BAT index ${batIndex} out of range [0, ${maxTableEntries - 1}]`);
    }
    if (seenIndices.has(batIndex)) {
      throw new RangeError(`Duplicate BAT index ${batIndex}`);
    }
    seenIndices.add(batIndex);
    if (data.length > blockSize) {
      throw new RangeError(`Block ${batIndex} data (${data.length} B) exceeds blockSize (${blockSize} B)`);
    }
  }

  // The disk size is rounded up to a whole CHS geometry (see calculateVhdGeometry), and the BAT is made long
  // enough to cover it, so that every requested block lies inside the disk that readers expose.
  const requestedVirtualSize = BigInt(maxTableEntries) * BigInt(blockSize);
  const { chs, currentSize: totalVirtualSize } = calculateVhdGeometry(requestedVirtualSize);
  const batEntries = Number((totalVirtualSize + BigInt(blockSize) - 1n) / BigInt(blockSize));
  if (batEntries > 0xffffffff / 4) {
    throw new RangeError(`Disk of ${totalVirtualSize} bytes needs ${batEntries} BAT entries, too many`);
  }

  const tableOffset = 1536;
  const batByteSize = alignUp(batEntries * 4, SECTOR_SIZE);
  const firstDataOffset = tableOffset + batByteSize;

  const sectorsPerBlock = blockSize / SECTOR_SIZE;
  const bitmapByteCount = Math.ceil(sectorsPerBlock / 8);
  const bitmapPaddedSize = alignUp(bitmapByteCount, SECTOR_SIZE);
  const physicalBlockSpan = bitmapPaddedSize + blockSize;

  const totalImageBytes = firstDataOffset + allocatedBlocks.length * physicalBlockSpan + SECTOR_SIZE;
  const vhd = new Uint8Array(totalImageBytes);
  const vhdView = new DataView(vhd.buffer);

  const { footer, checksum: footerChecksum } = buildVhdFooterBytes({
    totalVirtualSize,
    chs,
    timestamp,
    uniqueId
  });
  const { dynamicHeader, checksum: dynamicHeaderChecksum } = buildVhdDynamicHeaderBytes({
    maxTableEntries: batEntries,
    blockSize,
    tableOffset
  });

  // 1. Header copy at 0..511 and Dynamic Header at 512..1535
  vhd.set(footer, 0);
  vhd.set(dynamicHeader, SECTOR_SIZE);

  // 2. Initialize BAT entries to 0xFFFFFFFF
  for (let i = 0; i < batEntries; i++) {
    vhdView.setUint32(tableOffset + i * 4, VHD_UNALLOCATED_ENTRY, false);
  }

  // 3. Emit each allocated block: sector bitmap + exact full payload block
  const batMap = [];
  const blockSha256 = {};
  let cursor = firstDataOffset;
  for (const [batIndex, data] of allocatedBlocks) {
    const startSector = cursor / SECTOR_SIZE;
    vhdView.setUint32(tableOffset + batIndex * 4, startSector, false);

    // Populate sector bitmap MSB-first
    for (let s = 0; s < sectorsPerBlock; s++) {
      const byteIdx = s >> 3;
      const bitMask = 1 << (7 - (s & 7));
      vhd[cursor + byteIdx] |= bitMask;
    }

    // Write full payload right after padded bitmap without overwriting any payload byte
    const dataOffset = cursor + bitmapPaddedSize;
    vhd.set(data, dataOffset);
    const sha = sha256Hex(vhd.subarray(dataOffset, dataOffset + blockSize));
    blockSha256[batIndex] = sha;

    batMap.push({
      batIndex,
      startSector,
      byteOffset: cursor,
      dataOffset,
      dataChecksumHex: formatHex32(computeOnesComplementChecksum(vhd.slice(dataOffset, dataOffset + blockSize))),
      sha256Hex: sha
    });

    cursor += physicalBlockSpan;
  }

  // 4. Trailing footer copy
  vhd.set(footer, cursor);

  return {
    vhdBytes: vhd,
    metadata: {
      totalBytes: vhd.length,
      virtualBytes: Number(totalVirtualSize),
      requestedVirtualBytes: Number(requestedVirtualSize),
      tableOffset,
      batByteSize,
      firstDataOffset,
      firstDataSector: firstDataOffset / SECTOR_SIZE,
      maxTableEntries: batEntries,
      requestedTableEntries: maxTableEntries,
      blockSize,
      sectorsPerBlock,
      bitmapPaddedSize,
      allocatedCount: allocatedBlocks.length,
      truncatedBytesPerSector: 0,
      footerChecksumHex: formatHex32(footerChecksum),
      dynamicHeaderChecksumHex: formatHex32(dynamicHeaderChecksum),
      chs,
      batMap,
      blockSha256
    }
  };
}

/**
 * Layer IV: Verify VHD header copy, cxsparse dynamic header, BAT bounds, sector bitmaps,
 * and trailing footer equality + all one's-complement checksums.
 *
 * Also checked: the block size; that the BAT covers the disk; that no allocated block lies beyond the disk
 * size a CHS-based reader exposes; that no two BAT entries share or overlap a block; and that no sector
 * holds data while its bitmap bit is clear (readers would return zeros for it).
 *
 * VHD itself has no checksum over data. A changed data byte is detected only when the caller passes
 * `options.blockSha256` ({ [batIndex]: sha256 hex }, e.g. metadata.blockSha256 from the builder).
 * @param {Uint8Array|ArrayBuffer} vhdInput
 * @param {{ blockSha256?: Record<number, string> | Map<number, string> }} [options]
 */
export function verifyDynamicVhdImage(vhdInput, options = {}) {
  const vhd = toUint8Array(vhdInput);
  if (vhd.length < 1536 + SECTOR_SIZE * 2) {
    return { ok: false, error: `Image too small (${vhd.length} bytes)` };
  }

  const headerCopy = vhd.slice(0, SECTOR_SIZE);
  const footer = vhd.slice(vhd.length - SECTOR_SIZE);

  if (textDecoder.decode(headerCopy.slice(0, 8)) !== "conectix") {
    return { ok: false, error: "Invalid header cookie (expected 'conectix')" };
  }
  if (textDecoder.decode(footer.slice(0, 8)) !== "conectix") {
    return { ok: false, error: "Invalid footer cookie (expected 'conectix')" };
  }

  for (let i = 0; i < SECTOR_SIZE; i++) {
    if (headerCopy[i] !== footer[i]) {
      return { ok: false, error: `Header copy and trailing footer diverge at byte ${i}` };
    }
  }

  const footerView = new DataView(footer.buffer, footer.byteOffset, footer.byteLength);
  const footerCopyForChecksum = new Uint8Array(footer);
  const storedFooterChecksum = footerView.getUint32(64, false);
  footerCopyForChecksum.fill(0, 64, 68);
  const expectedFooterChecksum = computeOnesComplementChecksum(footerCopyForChecksum);
  if (storedFooterChecksum !== expectedFooterChecksum) {
    return {
      ok: false,
      error: `Footer checksum mismatch: stored ${formatHex32(storedFooterChecksum)} !== expected ${formatHex32(expectedFooterChecksum)}`
    };
  }

  const dyn = vhd.slice(SECTOR_SIZE, 1536);
  if (textDecoder.decode(dyn.slice(0, 8)) !== "cxsparse") {
    return { ok: false, error: "Invalid dynamic header cookie (expected 'cxsparse')" };
  }

  const dynView = new DataView(dyn.buffer, dyn.byteOffset, dyn.byteLength);
  const storedDynChecksum = dynView.getUint32(36, false);
  const dynCopyForChecksum = new Uint8Array(dyn);
  dynCopyForChecksum.fill(0, 36, 40);
  const expectedDynChecksum = computeOnesComplementChecksum(dynCopyForChecksum);
  if (storedDynChecksum !== expectedDynChecksum) {
    return {
      ok: false,
      error: `Dynamic header checksum mismatch: stored ${formatHex32(storedDynChecksum)} !== expected ${formatHex32(expectedDynChecksum)}`
    };
  }

  const tableOffset = Number(dynView.getBigUint64(16, false));
  const maxTableEntries = dynView.getUint32(28, false);
  const blockSize = dynView.getUint32(32, false);
  const batByteSize = alignUp(maxTableEntries * 4, SECTOR_SIZE);
  if (tableOffset < 1536 || tableOffset + batByteSize > vhd.length - SECTOR_SIZE) {
    return { ok: false, error: "BAT extends beyond VHD image bounds" };
  }
  if (blockSize < SECTOR_SIZE || blockSize % SECTOR_SIZE !== 0) {
    return { ok: false, error: `Invalid blockSize ${blockSize}` };
  }

  const currentSize = footerView.getBigUint64(48, false);
  const chs = { cylinders: footerView.getUint16(56, false), heads: footer[58], sectorsPerTrack: footer[59] };
  const diskBytes = addressableDiskBytes(chs, currentSize);
  if (BigInt(maxTableEntries) * BigInt(blockSize) < diskBytes) {
    return { ok: false, error: `BAT (${maxTableEntries} x ${blockSize} B) is smaller than the disk (${diskBytes} B)` };
  }

  const sectorsPerBlock = blockSize / SECTOR_SIZE;
  const bitmapPaddedSize = alignUp(Math.ceil(sectorsPerBlock / 8), SECTOR_SIZE);
  const physicalBlockSpan = bitmapPaddedSize + blockSize;

  const vhdView = new DataView(vhd.buffer, vhd.byteOffset, vhd.byteLength);
  const allocatedIndices = [];
  for (let i = 0; i < maxTableEntries; i++) {
    const entrySector = vhdView.getUint32(tableOffset + i * 4, false);
    if (entrySector === VHD_UNALLOCATED_ENTRY) continue;
    const blockByteOffset = entrySector * SECTOR_SIZE;
    if (blockByteOffset < tableOffset + batByteSize || blockByteOffset + physicalBlockSpan > vhd.length - SECTOR_SIZE) {
      return { ok: false, error: `BAT[${i}] points out of bounds (sector ${entrySector})` };
    }
    if (BigInt(i) * BigInt(blockSize) >= diskBytes) {
      return {
        ok: false,
        error: `BAT[${i}] is beyond the ${diskBytes}-byte disk that CHS-based readers expose (unreachable)`
      };
    }
    allocatedIndices.push({ batIndex: i, startSector: entrySector, byteOffset: blockByteOffset });
  }

  // No two BAT entries may share or overlap a block on disk.
  const byOffset = [...allocatedIndices].sort((a, b) => a.byteOffset - b.byteOffset);
  for (let k = 1; k < byOffset.length; k++) {
    if (byOffset[k - 1].byteOffset + physicalBlockSpan > byOffset[k].byteOffset) {
      return {
        ok: false,
        error: `BAT[${byOffset[k - 1].batIndex}] and BAT[${byOffset[k].batIndex}] overlap on disk`
      };
    }
  }

  // A sector whose bitmap bit is clear reads as zeros; data stored there would be silently lost.
  for (const blk of allocatedIndices) {
    const dataStart = blk.byteOffset + bitmapPaddedSize;
    let written = 0;
    for (let s = 0; s < sectorsPerBlock; s++) {
      const bit = (vhd[blk.byteOffset + (s >> 3)] >> (7 - (s & 7))) & 1;
      if (bit) {
        written++;
        continue;
      }
      const sectorStart = dataStart + s * SECTOR_SIZE;
      for (let j = sectorStart; j < sectorStart + SECTOR_SIZE; j++) {
        if (vhd[j] !== 0) {
          return {
            ok: false,
            error: `BAT[${blk.batIndex}] sector ${s} holds data but its bitmap bit is clear (readers see zeros)`
          };
        }
      }
    }
    blk.writtenSectors = written;
  }

  // Optional data hashes (VHD has no data checksum of its own).
  const expected = options.blockSha256;
  let blockHashesChecked = 0;
  if (expected) {
    const pairs = expected instanceof Map ? [...expected.entries()] : Object.entries(expected);
    for (const [key, hex] of pairs) {
      const idx = Number(key);
      const blk = allocatedIndices.find((b) => b.batIndex === idx);
      if (!blk) return { ok: false, error: `BAT[${idx}] has an expected hash but is not allocated` };
      const dataStart = blk.byteOffset + bitmapPaddedSize;
      const actual = sha256Hex(vhd.subarray(dataStart, dataStart + blockSize));
      if (actual !== String(hex).toLowerCase()) {
        return { ok: false, error: `BAT[${idx}] data SHA-256 mismatch (block contents changed)` };
      }
      blockHashesChecked++;
    }
  }

  return {
    ok: true,
    tableOffset,
    maxTableEntries,
    blockSize,
    sectorsPerBlock,
    bitmapPaddedSize,
    diskBytes: Number(diskBytes),
    allocatedBlocks: allocatedIndices,
    blockHashesChecked,
    footerChecksumHex: formatHex32(storedFooterChecksum),
    dynamicHeaderChecksumHex: formatHex32(storedDynChecksum)
  };
}

/**
 * Extract an allocated block's exact `blockSize` payload from a verified Dynamic VHD image.
 * @param {Uint8Array|ArrayBuffer} vhdInput
 * @param {number} [batIndex=0]
 * @returns {Uint8Array}
 */
export function readVhdBlock(vhdInput, batIndex = 0) {
  const vhd = toUint8Array(vhdInput);
  const check = verifyDynamicVhdImage(vhd);
  if (!check.ok) {
    throw new Error(`Invalid VHD image: ${check.error}`);
  }
  const hit = check.allocatedBlocks.find((b) => b.batIndex === batIndex);
  if (!hit) {
    throw new RangeError(`BAT[${batIndex}] is unallocated`);
  }
  const dataStart = hit.byteOffset + check.bitmapPaddedSize;
  return vhd.slice(dataStart, dataStart + check.blockSize);
}
