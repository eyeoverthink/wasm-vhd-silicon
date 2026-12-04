# `@eyeoverthink/wasm-vhd-silicon`

Zero-dependency four-layer hardware-to-disk toolchain (IEEE VHDL-2008 RTL + deterministic silicon model, hand-assembled WebAssembly 1.0 compiler, 4-worker parallel XOR slab engine, and spec-compliant Microsoft Dynamic VHD / `vpc.c` builder & integrity verifier) with matching JavaScript ESM and Python 3 implementations.

**Live Interactive Studio:** https://eyeoverthink.github.io/wasm-vhd-silicon/

## Architecture & Hardening Fixes

| Layer | Module | Verified Behavior |
|---|---|---|
| **I. VHDL RTL & Silicon** | `rtl/fraymus_rtl_core.vhd`, `HardwareSingularityCore` | Synthesizable IEEE `std_logic_1164` clocked 16-bit XOR ALU + deterministic square-law gate model ($V_{th} = \phi^{-1} = 0.6180339887$, $I_d = 0$ below $V_{th}$, $I_d = 70(V_g - V_{th})^2$ above $V_{th}$). |
| **II. WebAssembly 1.0 Compiler** | `compileMemoryMappedWasm` | Emits byte-exact `106`-byte `transmuter.wasm` (`0xFFFFE957` one's-complement checksum) with valid SLEB128 `i32.const` encoding, optional `sharedMemory` (`flags=0x03`, `min=1, max=1`), `transmute(i32)->i32`, and exported `memory`. |
| **III. 4-Worker Slab Engine** | `runParallelXorSlab` + inline Web Workers | Partitions 64 KiB (`65536` B) WASM linear memory into 4 equal `16384`-byte spans (`0x5A..0x5D` involutive XOR); browser UI runs 4 real `Worker` threads via `SharedArrayBuffer` when `crossOriginIsolated` or automatic zero-copy `Transferable ArrayBuffer`. |
| **IV. Dynamic VHD (`vpc.c`)** | `buildDynamicVhdImage`, `verifyDynamicVhdImage` | Builds full spec-valid Dynamic VHD (`conectix` 512B header copy + `cxsparse` 1024B dynamic header + sector-aligned BAT[2048] + 512B sector bitmap + intact 64 KiB data blocks + `conectix` footer) with zero payload byte overwrite. |

### Key Prototype Bugs Resolved
1. **Zero 4-byte sector truncation:** Moved VHD one's-complement checksums strictly to the `conectix` footer/header copy and `cxsparse` dynamic header instead of overwriting bytes `[508..511]` of every 512B data sector.
2. **Unsigned 32-bit checksum formatting:** `computeOnesComplementChecksum` + `formatHex32` masks unsigned 32-bit arithmetic cleanly (`0xFFFFE957` instead of signed negative `0x000-16A9`).
3. **True linear memory packing:** Packs the instantiated 64 KiB WASM linear memory page (`[0..65535]`) into `BAT[0]` at sector `19` (`9728` B) alongside verifiable `.wasm` compilation.
4. **Full browser compatibility & Python parity:** Real 4-thread Web Worker runner works out of the box on static hosts (like GitHub Pages) without requiring COOP/COEP headers, and `docs/hardware_singularity_core.py` ships the complete Python core rather than a 6-line stub.

## Quick Start

```js
import {
  HardwareSingularityCore,
  compileMemoryMappedWasm,
  instantiateWasmModule,
  buildDynamicVhdImage,
  verifyDynamicVhdImage
} from "@eyeoverthink/wasm-vhd-silicon";

const core = new HardwareSingularityCore();
const tick = core.executeVhdlClockTick(1.25, 0x0f0f, 0xf0f0); // CLK=1, BUS_OUT=0xFFFF, ~27.9567A

const wasm = compileMemoryMappedWasm("FRAYMUS_HARDWARE_PERSISTENCE_VECTOR_OK");
const vm = await instantiateWasmModule(wasm, 100); // valid=true, transmute(100)=200

const { vhdBytes } = buildDynamicVhdImage(vm.memoryPage);
const check = verifyDynamicVhdImage(vhdBytes); // ok=true, BAT[0] -> sector 19
```

```bash
npm test
npm run test:py
python python/hardware_singularity_core.py
```

## License

Apache-2.0
