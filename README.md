<!-- status-badge:start -->
[![Status: Maintained](https://img.shields.io/badge/status-Maintained-blue)](#current-status-dec-14-2026) [![ci.yml](https://github.com/eyeoverthink/wasm-vhd-silicon/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/eyeoverthink/wasm-vhd-silicon/actions/workflows/ci.yml)
<!-- status-badge:end -->

# `@eyeoverthink/wasm-vhd-silicon`

Zero-dependency four-layer hardware-to-disk toolchain (IEEE VHDL-2008 RTL + deterministic silicon model, hand-assembled WebAssembly 1.0 compiler, 4-worker parallel XOR slab engine, and spec-compliant Microsoft Dynamic VHD / `vpc.c` builder & integrity verifier) with matching JavaScript ESM and Python 3 implementations.

<!-- status-2026-12-14:start -->
## Current status (Dec 14, 2026)

- **What it is:** A zero-dependency hardware-to-disk toolchain: VHDL RTL model, hand-assembled WebAssembly compiler, 4-worker XOR slab and a spec-valid Dynamic VHD builder and verifier.
- **Live / maintained:** Live and maintained: https://eyeoverthink.github.io/wasm-vhd-silicon/
- **Just merged:** #1, addressable disk size, stricter VHD verifier and optional block hashes (version 1.1.0, not published to npm).
- **Open PRs pending:** None.
<!-- status-2026-12-14:end -->

**Live Interactive Studio:** https://eyeoverthink.github.io/wasm-vhd-silicon/

## Architecture & Hardening Fixes

| Layer | Module | Verified Behavior |
|---|---|---|
| **I. VHDL RTL & Silicon** | `rtl/fraymus_rtl_core.vhd`, `HardwareSingularityCore` | Synthesizable IEEE `std_logic_1164` clocked 16-bit XOR ALU + deterministic square-law gate model ($V_{th} = \phi^{-1} = 0.6180339887$, $I_d = 0$ below $V_{th}$, $I_d = 70(V_g - V_{th})^2$ above $V_{th}$). |
| **II. WebAssembly 1.0 Compiler** | `compileMemoryMappedWasm` | Emits byte-exact `106`-byte `transmuter.wasm` (`0xFFFFE957` one's-complement checksum) with valid SLEB128 `i32.const` encoding, optional `sharedMemory` (`flags=0x03`, `min=1, max=1`), `transmute(i32)->i32`, and exported `memory`. |
| **III. 4-Worker Slab Engine** | `runParallelXorSlab` + inline Web Workers | Partitions 64 KiB (`65536` B) WASM linear memory into 4 equal `16384`-byte spans (`0x5A..0x5D` involutive XOR); browser UI runs 4 real `Worker` threads via `SharedArrayBuffer` when `crossOriginIsolated` or automatic zero-copy `Transferable ArrayBuffer`. |
| **IV. Dynamic VHD (`vpc.c`)** | `buildDynamicVhdImage`, `verifyDynamicVhdImage` | Builds full spec-valid Dynamic VHD (`conectix` 512B header copy + `cxsparse` 1024B dynamic header + sector-aligned BAT[2049] + 512B sector bitmap + intact 64 KiB data blocks + `conectix` footer) with zero payload byte overwrite. |

### Key Prototype Bugs Resolved
1. **Zero 4-byte sector truncation:** Moved VHD one's-complement checksums strictly to the `conectix` footer/header copy and `cxsparse` dynamic header instead of overwriting bytes `[508..511]` of every 512B data sector.
2. **Unsigned 32-bit checksum formatting:** `computeOnesComplementChecksum` + `formatHex32` masks unsigned 32-bit arithmetic cleanly (`0xFFFFE957` instead of signed negative `0x000-16A9`).
3. **True linear memory packing:** Packs the instantiated 64 KiB WASM linear memory page (`[0..65535]`) into `BAT[0]` at sector `20` (`10240` B) alongside verifiable `.wasm` compilation.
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
const check = verifyDynamicVhdImage(vhdBytes); // ok=true, BAT[0] -> sector 20
```

```bash
npm test
npm run test:py
python python/hardware_singularity_core.py
```

## License

Apache-2.0

## Disk size, geometry and integrity (1.1.0)

- **Every requested block is addressable.** Virtual PC and QEMU (for this package's creator `fray`) read the disk size from the CHS fields, not the "current size" field. 1.0.0 wrote 2048 × 64 KiB as the size, but the CHS geometry only covers 134,111,232 bytes, so QEMU could not reach BAT[2047]. The builder now rounds the size **up** to a whole geometry (`calculateVhdGeometry`; default 964/16/17 = 134,250,496 bytes), writes that size in both size fields, and makes the BAT long enough to cover it (2049 entries by default, so data now starts at sector 20). Only at the maximum geometry (65535/16/255) do readers use the size field, which then stays the requested size.
- **The verifier checks more structure:** block size (multiple of 512, non-zero), that the BAT covers the disk, that no allocated block lies beyond what CHS-based readers expose, that no two BAT entries share or overlap a block, and that no sector holds data while its bitmap bit is clear (readers would return zeros). The Python verifier applies the same rules.
- **VHD has no checksum over data blocks.** The footer and dynamic-header checksums cover headers only, so a changed data byte cannot be detected from the image alone. The builder returns `metadata.blockSha256` (SHA-256 per allocated block); pass it back with `verifyDynamicVhdImage(bytes, { blockSha256 })` (Python: `verify_dynamic_vhd_image(vhd, meta["block_sha256"])`). The hashes are not stored in the image; keep them alongside it, and sign them if you need to know who made them.
- Not changed: every image still gets the same default unique ID unless you pass `uniqueId`.
