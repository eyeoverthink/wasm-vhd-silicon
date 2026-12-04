#!/usr/bin/env python3
"""
Fraymus Hardware Singularity Core (Python 3 Reference & Production Engine)

Full 4-layer zero-dependency bare-metal simulation & binary builder:
  I.   IEEE VHDL-2008 RTL emitter & deterministic square-law gate model
  II.  Hand-assembled WebAssembly 1.0 binary compiler (byte-exact transmuter.wasm)
  III. 4-partition involutive XOR slab engine over 64 KiB WASM memory pages
  IV.  Spec-compliant Microsoft Dynamic VHD (vpc.c) disk image builder & verifier
"""

from __future__ import annotations

import argparse
import hashlib
import math
import os
import struct
from typing import Dict, List, Mapping, Optional, Sequence, Tuple, Union

PHI = 1.618033988749895
V_TH = 0.6180339887
K_EFF = 1400.0 * 0.05
WASM_PAGE_SIZE = 65536
SECTOR_SIZE = 512
BAT_ENTRIES_MAX = 2048
DEFAULT_PAYLOAD = "FRAYMUS_HARDWARE_PERSISTENCE_VECTOR_OK"
VHD_UNALLOCATED_ENTRY = 0xFFFFFFFF
VHD_DEFAULT_UNIQUE_ID = bytes([
    0x46, 0x52, 0x41, 0x59, 0x4D, 0x55, 0x53, 0x2D,
    0x47, 0x45, 0x4E, 0x31, 0x31, 0x32, 0x00, 0x01,
])


def encode_uleb128(value: int) -> List[int]:
    """Encode non-negative integer as unsigned LEB128."""
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise ValueError(f"ULEB128 requires non-negative integer, got {value!r}")
    out: List[int] = []
    v = value
    while True:
        byte = v & 0x7F
        v >>= 7
        if v != 0:
            byte |= 0x80
        out.append(byte)
        if v == 0:
            return out


def encode_sleb128(value: int) -> List[int]:
    """Encode signed 32-bit integer as signed LEB128."""
    if not isinstance(value, int) or isinstance(value, bool) or value < -(1 << 31) or value > (1 << 31) - 1:
        raise ValueError(f"SLEB128 requires 32-bit signed integer, got {value!r}")
    out: List[int] = []
    v = value
    while True:
        byte = v & 0x7F
        v >>= 7
        sign_bit = (byte & 0x40) != 0
        if (v == 0 and not sign_bit) or (v == -1 and sign_bit):
            out.append(byte)
            return out
        out.append(byte | 0x80)


def compute_ones_complement_checksum(data: Union[bytes, bytearray, memoryview, Sequence[int]]) -> int:
    """Unsigned 32-bit one's-complement checksum (~sum(bytes) & 0xFFFFFFFF)."""
    total = sum(data) & 0xFFFFFFFF
    return (~total) & 0xFFFFFFFF


def format_hex32(value: int) -> str:
    """Canonical uppercase 32-bit hex string (never negative)."""
    return f"0x{(value & 0xFFFFFFFF):08X}"


def generate_vhdl_rtl_source() -> str:
    """Generate synthesizable IEEE VHDL-2008 RTL matching the Layer I clocked XOR ALU."""
    return "\n".join([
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
        "",
    ])


def _align_up(value: int, alignment: int) -> int:
    return ((value + alignment - 1) // alignment) * alignment


def calculate_vhd_chs(current_size_bytes: int) -> Tuple[int, int, int]:
    """Calculate Microsoft VHD CHS geometry matching QEMU block/vpc.c."""
    max_total_sectors = 65535 * 16 * 255
    total_sectors = min(current_size_bytes // SECTOR_SIZE, max_total_sectors)

    if total_sectors >= 65535 * 16 * 63:
        sectors_per_track = 255
        heads = 16
        cylinders_times_heads = total_sectors // sectors_per_track
    else:
        sectors_per_track = 17
        cylinders_times_heads = total_sectors // sectors_per_track
        heads = (cylinders_times_heads + 1023) // 1024
        if heads < 4:
            heads = 4
        if cylinders_times_heads >= heads * 1024 or heads > 16:
            sectors_per_track = 31
            heads = 16
            cylinders_times_heads = total_sectors // sectors_per_track
        if cylinders_times_heads >= heads * 1024:
            sectors_per_track = 63
            heads = 16
            cylinders_times_heads = total_sectors // sectors_per_track

    cylinders = min(0xFFFF, cylinders_times_heads // heads)
    return cylinders, heads, sectors_per_track


def calculate_vhd_geometry(requested_bytes: int) -> Tuple[Tuple[int, int, int], int]:
    """CHS geometry and current size, rounded UP so every requested byte is addressable.

    Virtual PC and QEMU (for creator "fray") take the disk size from the CHS fields, so the current size is set
    to cylinders * heads * sectors_per_track * 512. At the maximum geometry (65535/16/255) readers use the
    current size field, which then stays the requested size. Mirrors calculateVhdGeometry in the JS module.
    """
    cylinders, heads, spt = calculate_vhd_chs(requested_bytes)
    if (cylinders, heads, spt) == (65535, 16, 255):
        return (cylinders, heads, spt), requested_bytes
    per_cylinder = heads * spt * SECTOR_SIZE
    cyl = (requested_bytes + per_cylinder - 1) // per_cylinder
    if cyl > 65535:
        return (65535, 16, 255), requested_bytes
    return (cyl, heads, spt), cyl * per_cylinder


def _addressable_disk_bytes(chs: Tuple[int, int, int], current_size: int) -> int:
    if chs == (65535, 16, 255):
        return current_size
    chs_bytes = chs[0] * chs[1] * chs[2] * 512
    return min(chs_bytes, current_size)


class FraymusHardwareSingularity:
    def __init__(self) -> None:
        self.phi = PHI
        self.v_th = V_TH
        self.wasm_page_size = WASM_PAGE_SIZE  # Exactly 64 KiB
        self.sector_size = SECTOR_SIZE        # Exactly 512 Bytes
        self.bat_entries_max = BAT_ENTRIES_MAX

        # VHDL Virtual Register Array Mapping
        self.vhdl_registers: Dict[str, Union[int, float, str]] = {
            "CLK": 0,
            "RST": 0,
            "GATE_V": 0.0,
            "ELECTRIC_FIELD": 0.0,
            "CONDUCT_I": 0.0,
            "REG_A": 0x0000,
            "REG_B": 0x0000,
            "BUS_OUT": 0x0000,
            "REGIME": "VALENCE_LOCKED",
            "TICK_COUNT": 0,
        }

        # C vpc.c Block Driver Tracking Structure
        self.bdrv_vpc_state = {
            "bat_offset": 1536,
            "free_data_block_offset": 1536 + (BAT_ENTRIES_MAX * 4),
            "max_table_entries": BAT_ENTRIES_MAX,
            "block_size": 0x200000,  # 2 MB Default Allocation Blocks
            "pagetable": [VHD_UNALLOCATED_ENTRY] * BAT_ENTRIES_MAX,
        }

    def _leb128(self, value: int) -> List[int]:
        return encode_uleb128(value)

    def execute_vhdl_clock_tick(
        self,
        gate_v_input: float,
        data_a: int,
        data_b: int,
        leakage_mode: str = "zero",
        reset: bool = False,
    ) -> Dict[str, Union[int, float, str]]:
        if reset:
            self.vhdl_registers["CLK"] = 0
            self.vhdl_registers["RST"] = 1
            self.vhdl_registers["GATE_V"] = 0.0
            self.vhdl_registers["ELECTRIC_FIELD"] = 0.0
            self.vhdl_registers["CONDUCT_I"] = 0.0
            self.vhdl_registers["REG_A"] = 0x0000
            self.vhdl_registers["REG_B"] = 0x0000
            self.vhdl_registers["BUS_OUT"] = 0x0000
            self.vhdl_registers["REGIME"] = "RESET"
            return dict(self.vhdl_registers)

        vg = float(gate_v_input)
        if not math.isfinite(vg):
            raise ValueError(f"gate_v_input must be finite, got {gate_v_input!r}")

        self.vhdl_registers["CLK"] = int(self.vhdl_registers["CLK"]) ^ 1
        self.vhdl_registers["RST"] = 0
        self.vhdl_registers["GATE_V"] = vg
        self.vhdl_registers["REG_A"] = data_a & 0xFFFF
        self.vhdl_registers["REG_B"] = data_b & 0xFFFF
        self.vhdl_registers["TICK_COUNT"] = int(self.vhdl_registers["TICK_COUNT"]) + 1

        if vg >= self.v_th:
            electric_field = vg - self.v_th
            self.vhdl_registers["ELECTRIC_FIELD"] = electric_field
            self.vhdl_registers["CONDUCT_I"] = K_EFF * (electric_field ** 2)
            self.vhdl_registers["BUS_OUT"] = int(self.vhdl_registers["REG_A"]) ^ int(self.vhdl_registers["REG_B"])
            self.vhdl_registers["REGIME"] = "CONDUCTION_SATURATED"
        else:
            self.vhdl_registers["ELECTRIC_FIELD"] = 0.0
            if leakage_mode == "subthreshold":
                self.vhdl_registers["CONDUCT_I"] = 1e-6 * math.exp((vg - self.v_th) / 0.05)
            else:
                self.vhdl_registers["CONDUCT_I"] = 0.0
            self.vhdl_registers["BUS_OUT"] = 0x0000
            self.vhdl_registers["REGIME"] = "VALENCE_LOCKED"

        return dict(self.vhdl_registers)

    def compile_memory_mapped_wasm(
        self,
        target_string: Union[str, bytes] = DEFAULT_PAYLOAD,
        multiplier: int = 2,
        shared_memory: bool = False,
    ) -> bytes:
        string_bytes = target_string.encode("utf-8") if isinstance(target_string, str) else bytes(target_string)
        if len(string_bytes) > self.wasm_page_size:
            raise ValueError(f"Payload exceeds 64 KiB linear memory page ({len(string_bytes)} > {self.wasm_page_size})")

        magic = [0x00, 0x61, 0x73, 0x6D]
        version = [0x01, 0x00, 0x00, 0x00]

        type_body = [0x01, 0x60, 0x01, 0x7F, 0x01, 0x7F]
        type_sec = [0x01, *encode_uleb128(len(type_body)), *type_body]

        func_body = [0x01, 0x00]
        func_sec = [0x03, *encode_uleb128(len(func_body)), *func_body]

        mem_body = [0x01, 0x03, 0x01, 0x01] if shared_memory else [0x01, 0x00, 0x01]
        mem_sec = [0x05, *encode_uleb128(len(mem_body)), *mem_body]

        func_name = b"transmute"
        mem_name = b"memory"
        export_body = [0x02, len(func_name), *func_name, 0x00, 0x00, len(mem_name), *mem_name, 0x02, 0x00]
        export_sec = [0x07, *encode_uleb128(len(export_body)), *export_body]

        code_body = [0x00, 0x20, 0x00, 0x41, *encode_sleb128(multiplier), 0x6C, 0x0B]
        func_container = [*encode_uleb128(len(code_body)), *code_body]
        total_code_body = [0x01, *func_container]
        code_sec = [0x0A, *encode_uleb128(len(total_code_body)), *total_code_body]

        data_body = [0x01, 0x00, 0x41, 0x00, 0x0B, *encode_uleb128(len(string_bytes)), *string_bytes]
        data_sec = [0x0B, *encode_uleb128(len(data_body)), *data_body]

        return bytes([*magic, *version, *type_sec, *func_sec, *mem_sec, *export_sec, *code_sec, *data_sec])

    def build_linear_memory_page(self, payload: Union[str, bytes] = DEFAULT_PAYLOAD) -> bytes:
        raw = payload.encode("utf-8") if isinstance(payload, str) else bytes(payload)
        if len(raw) > self.wasm_page_size:
            raise ValueError(f"Payload exceeds 64 KiB linear memory page ({len(raw)} > {self.wasm_page_size})")
        return raw.ljust(self.wasm_page_size, b"\x00")

    def run_parallel_xor_slab(
        self, page_bytes: bytes, worker_count: int = 4, base_key: int = 0x5A
    ) -> Dict[str, object]:
        if worker_count < 1 or len(page_bytes) % worker_count != 0:
            raise ValueError(f"Buffer length ({len(page_bytes)}) must divide evenly by worker_count ({worker_count})")
        chunk_size = len(page_bytes) // worker_count
        out = bytearray(len(page_bytes))
        workers = []
        for t_id in range(worker_count):
            start = t_id * chunk_size
            end = start + chunk_size
            key = (base_key + t_id) & 0xFF
            for i in range(start, end):
                out[i] = page_bytes[i] ^ key
            checksum = compute_ones_complement_checksum(out[start:end])
            workers.append({
                "t_id": t_id,
                "start": start,
                "end": end,
                "key": key,
                "checksum": checksum,
                "checksum_hex": format_hex32(checksum),
            })
        return {"output": bytes(out), "workers": workers}

    def allocate_vhd_bat_extent(
        self, bat_index: int, wasm_memory_page: bytes
    ) -> Dict[str, object]:
        """
        Allocate 128 intact 512B sectors in the BAT without truncating any payload bytes.
        Per-sector one's-complement checksums are returned out-of-band in `sector_checksums`.
        """
        if not (0 <= bat_index < self.bdrv_vpc_state["max_table_entries"]):
            raise IndexError(f"BAT index {bat_index} out of range")
        padded = wasm_memory_page.ljust(self.wasm_page_size, b"\x00")[: self.wasm_page_size]
        start_sector = self.bdrv_vpc_state["free_data_block_offset"] // self.sector_size
        self.bdrv_vpc_state["pagetable"][bat_index] = start_sector

        sectors: List[bytes] = []
        checksums: List[str] = []
        for idx in range(128):
            chunk = padded[idx * self.sector_size : (idx + 1) * self.sector_size]
            sectors.append(chunk)
            checksums.append(format_hex32(compute_ones_complement_checksum(chunk)))

        self.bdrv_vpc_state["free_data_block_offset"] += 128 * self.sector_size
        return {
            "bat_index": bat_index,
            "start_sector": start_sector,
            "sectors": sectors,
            "sector_checksums": checksums,
        }

    def build_dynamic_vhd_image(
        self,
        blocks: Union[bytes, Mapping[int, bytes], Sequence[Tuple[int, bytes]]],
        max_table_entries: int = BAT_ENTRIES_MAX,
        block_size: int = WASM_PAGE_SIZE,
        timestamp: int = 0,
        unique_id: bytes = VHD_DEFAULT_UNIQUE_ID,
    ) -> Tuple[bytes, Dict[str, object]]:
        if max_table_entries < 1:
            raise ValueError(f"max_table_entries must be >= 1, got {max_table_entries}")
        if block_size < SECTOR_SIZE or block_size % SECTOR_SIZE != 0 or block_size > 0x80000000:
            raise ValueError(f"block_size must be a multiple of 512 between 512 and 2^31, got {block_size}")
        if len(unique_id) != 16:
            raise ValueError(f"unique_id must be 16 bytes, got {len(unique_id)}")

        if isinstance(blocks, (bytes, bytearray, memoryview)):
            allocated = [(0, bytes(blocks))]
        elif isinstance(blocks, Mapping):
            allocated = sorted((int(k), bytes(v)) for k, v in blocks.items())
        else:
            allocated = sorted((int(k), bytes(v)) for k, v in blocks)

        seen = set()
        for idx, data in allocated:
            if not (0 <= idx < max_table_entries):
                raise ValueError(f"BAT index {idx} out of range [0, {max_table_entries - 1}]")
            if idx in seen:
                raise ValueError(f"Duplicate BAT index {idx}")
            seen.add(idx)
            if len(data) > block_size:
                raise ValueError(f"Block {idx} data ({len(data)} B) exceeds block_size ({block_size} B)")

        requested_virtual_size = max_table_entries * block_size
        (cylinders, heads, spt), total_virtual_size = calculate_vhd_geometry(requested_virtual_size)
        bat_entries = -(-total_virtual_size // block_size)

        table_offset = 1536
        bat_byte_size = _align_up(bat_entries * 4, SECTOR_SIZE)
        first_data_offset = table_offset + bat_byte_size
        sectors_per_block = block_size // SECTOR_SIZE
        bitmap_padded_size = _align_up(math.ceil(sectors_per_block / 8), SECTOR_SIZE)
        physical_span = bitmap_padded_size + block_size

        total_bytes = first_data_offset + len(allocated) * physical_span + SECTOR_SIZE
        vhd = bytearray(total_bytes)


        # Build 512B conectix footer
        footer = bytearray(SECTOR_SIZE)
        footer[0:8] = b"conectix"
        struct.pack_into(">IIQ", footer, 8, 0x00000002, 0x00010000, 512)
        struct.pack_into(">I4sI4s", footer, 24, timestamp & 0xFFFFFFFF, b"fray", 0x00010000, b"Wi2k")
        struct.pack_into(">QQHBBII", footer, 40, total_virtual_size, total_virtual_size, cylinders, heads, spt, 3, 0)
        footer[68:84] = unique_id
        footer_checksum = compute_ones_complement_checksum(footer)
        struct.pack_into(">I", footer, 64, footer_checksum)

        # Build 1024B cxsparse dynamic header
        dyn = bytearray(1024)
        dyn[0:8] = b"cxsparse"
        struct.pack_into(">QQIIII", dyn, 8, 0xFFFFFFFFFFFFFFFF, table_offset, 0x00010000, bat_entries, block_size, 0)
        dyn_checksum = compute_ones_complement_checksum(dyn)
        struct.pack_into(">I", dyn, 36, dyn_checksum)

        vhd[0:SECTOR_SIZE] = footer
        vhd[SECTOR_SIZE:1536] = dyn

        for i in range(bat_entries):
            struct.pack_into(">I", vhd, table_offset + i * 4, VHD_UNALLOCATED_ENTRY)

        cursor = first_data_offset
        bat_map = []
        block_sha256: Dict[int, str] = {}
        for idx, data in allocated:
            start_sector = cursor // SECTOR_SIZE
            struct.pack_into(">I", vhd, table_offset + idx * 4, start_sector)
            for s in range(sectors_per_block):
                vhd[cursor + (s >> 3)] |= 1 << (7 - (s & 7))
            data_offset = cursor + bitmap_padded_size
            vhd[data_offset : data_offset + len(data)] = data
            sha = hashlib.sha256(bytes(vhd[data_offset : data_offset + block_size])).hexdigest()
            block_sha256[idx] = sha
            bat_map.append({
                "bat_index": idx,
                "start_sector": start_sector,
                "byte_offset": cursor,
                "data_offset": data_offset,
                "sha256_hex": sha,
            })
            cursor += physical_span

        vhd[cursor : cursor + SECTOR_SIZE] = footer

        meta = {
            "total_bytes": len(vhd),
            "virtual_bytes": total_virtual_size,
            "requested_virtual_bytes": requested_virtual_size,
            "table_offset": table_offset,
            "bat_byte_size": bat_byte_size,
            "first_data_offset": first_data_offset,
            "first_data_sector": first_data_offset // SECTOR_SIZE,
            "max_table_entries": bat_entries,
            "requested_table_entries": max_table_entries,
            "block_size": block_size,
            "footer_checksum_hex": format_hex32(footer_checksum),
            "dynamic_header_checksum_hex": format_hex32(dyn_checksum),
            "chs": (cylinders, heads, spt),
            "bat_map": bat_map,
            "block_sha256": block_sha256,
        }
        return bytes(vhd), meta


def verify_dynamic_vhd_image(vhd: bytes, block_sha256: Optional[Mapping[int, str]] = None) -> Dict[str, object]:
    """Same rules as verifyDynamicVhdImage in the JS module.

    VHD has no checksum over data; a changed data byte is detected only when block_sha256
    ({bat_index: sha256 hex}, e.g. meta["block_sha256"] from the builder) is passed.
    """
    if len(vhd) < 1536 + SECTOR_SIZE * 2:
        return {"ok": False, "error": f"Image too small ({len(vhd)} bytes)"}

    header_copy = vhd[:SECTOR_SIZE]
    footer = vhd[-SECTOR_SIZE:]
    if header_copy[:8] != b"conectix" or footer[:8] != b"conectix":
        return {"ok": False, "error": "Invalid conectix magic cookie"}
    if header_copy != footer:
        return {"ok": False, "error": "Header copy and trailing footer diverge"}

    stored_footer_ck = struct.unpack_from(">I", footer, 64)[0]
    tmp_footer = bytearray(footer)
    tmp_footer[64:68] = b"\x00\x00\x00\x00"
    if stored_footer_ck != compute_ones_complement_checksum(tmp_footer):
        return {"ok": False, "error": "Footer checksum mismatch"}

    dyn = vhd[SECTOR_SIZE:1536]
    if dyn[:8] != b"cxsparse":
        return {"ok": False, "error": "Invalid cxsparse magic cookie"}
    stored_dyn_ck = struct.unpack_from(">I", dyn, 36)[0]
    tmp_dyn = bytearray(dyn)
    tmp_dyn[36:40] = b"\x00\x00\x00\x00"
    if stored_dyn_ck != compute_ones_complement_checksum(tmp_dyn):
        return {"ok": False, "error": "Dynamic header checksum mismatch"}

    table_offset = struct.unpack_from(">Q", dyn, 16)[0]
    max_table_entries, block_size = struct.unpack_from(">II", dyn, 28)
    bat_byte_size = _align_up(max_table_entries * 4, SECTOR_SIZE)
    if table_offset < 1536 or table_offset + bat_byte_size > len(vhd) - SECTOR_SIZE:
        return {"ok": False, "error": "BAT extends beyond image bounds"}
    if block_size < SECTOR_SIZE or block_size % SECTOR_SIZE != 0:
        return {"ok": False, "error": f"Invalid block_size {block_size}"}

    current_size = struct.unpack_from(">Q", footer, 48)[0]
    chs = (struct.unpack_from(">H", footer, 56)[0], footer[58], footer[59])
    disk_bytes = _addressable_disk_bytes(chs, current_size)
    if max_table_entries * block_size < disk_bytes:
        return {"ok": False, "error": f"BAT ({max_table_entries} x {block_size} B) is smaller than the disk ({disk_bytes} B)"}

    sectors_per_block = block_size // SECTOR_SIZE
    bitmap_padded_size = _align_up(math.ceil(sectors_per_block / 8), SECTOR_SIZE)
    physical_span = bitmap_padded_size + block_size

    allocated = []
    for i in range(max_table_entries):
        entry_sector = struct.unpack_from(">I", vhd, table_offset + i * 4)[0]
        if entry_sector == VHD_UNALLOCATED_ENTRY:
            continue
        byte_offset = entry_sector * SECTOR_SIZE
        if byte_offset < table_offset + bat_byte_size or byte_offset + physical_span > len(vhd) - SECTOR_SIZE:
            return {"ok": False, "error": f"BAT[{i}] points out of bounds (sector {entry_sector})"}
        if i * block_size >= disk_bytes:
            return {"ok": False, "error": f"BAT[{i}] is beyond the {disk_bytes}-byte disk that CHS-based readers expose (unreachable)"}
        allocated.append({"bat_index": i, "start_sector": entry_sector, "byte_offset": byte_offset})

    by_offset = sorted(allocated, key=lambda b: b["byte_offset"])
    for prev, cur in zip(by_offset, by_offset[1:]):
        if prev["byte_offset"] + physical_span > cur["byte_offset"]:
            return {"ok": False, "error": f"BAT[{prev['bat_index']}] and BAT[{cur['bat_index']}] overlap on disk"}

    for blk in allocated:
        data_start = blk["byte_offset"] + bitmap_padded_size
        written = 0
        for s in range(sectors_per_block):
            if (vhd[blk["byte_offset"] + (s >> 3)] >> (7 - (s & 7))) & 1:
                written += 1
                continue
            sector = vhd[data_start + s * SECTOR_SIZE : data_start + (s + 1) * SECTOR_SIZE]
            if any(sector):
                return {"ok": False, "error": f"BAT[{blk['bat_index']}] sector {s} holds data but its bitmap bit is clear (readers see zeros)"}
        blk["written_sectors"] = written

    hashes_checked = 0
    for key, hex_digest in (block_sha256 or {}).items():
        idx = int(key)
        blk = next((b for b in allocated if b["bat_index"] == idx), None)
        if blk is None:
            return {"ok": False, "error": f"BAT[{idx}] has an expected hash but is not allocated"}
        data_start = blk["byte_offset"] + bitmap_padded_size
        actual = hashlib.sha256(vhd[data_start : data_start + block_size]).hexdigest()
        if actual != str(hex_digest).lower():
            return {"ok": False, "error": f"BAT[{idx}] data SHA-256 mismatch (block contents changed)"}
        hashes_checked += 1

    return {
        "ok": True,
        "table_offset": table_offset,
        "max_table_entries": max_table_entries,
        "block_size": block_size,
        "bitmap_padded_size": bitmap_padded_size,
        "disk_bytes": disk_bytes,
        "allocated_blocks": allocated,
        "block_hashes_checked": hashes_checked,
        "footer_checksum_hex": format_hex32(stored_footer_ck),
        "dynamic_header_checksum_hex": format_hex32(stored_dyn_ck),
    }


def read_vhd_block(vhd: bytes, bat_index: int = 0) -> bytes:
    check = verify_dynamic_vhd_image(vhd)
    if not check["ok"]:
        raise ValueError(f"Invalid VHD image: {check['error']}")
    for blk in check["allocated_blocks"]:  # type: ignore[union-attr]
        if blk["bat_index"] == bat_index:
            start = blk["byte_offset"] + check["bitmap_padded_size"]  # type: ignore[operator]
            return vhd[start : start + check["block_size"]]  # type: ignore[operator]
    raise IndexError(f"BAT[{bat_index}] is unallocated")


def main() -> None:
    parser = argparse.ArgumentParser(description="Fraymus Hardware Singularity Core CLI")
    parser.add_argument("--emit-dir", help="Optional output directory to write transmuter.wasm, .vhd RTL, and .vhd disk image")
    args = parser.parse_args()

    core = FraymusHardwareSingularity()
    tick = core.execute_vhdl_clock_tick(1.25, 0x0F0F, 0xF0F0)
    wasm_bytes = core.compile_memory_mapped_wasm(DEFAULT_PAYLOAD)
    wasm_ck = format_hex32(compute_ones_complement_checksum(wasm_bytes))
    page = core.build_linear_memory_page(DEFAULT_PAYLOAD)
    slab1 = core.run_parallel_xor_slab(page)
    slab2 = core.run_parallel_xor_slab(slab1["output"])  # type: ignore[arg-type]
    vhd_bytes, vhd_meta = core.build_dynamic_vhd_image(page)
    vhd_check = verify_dynamic_vhd_image(vhd_bytes)

    print(">>> EXECUTING HARDWARE SINGULARITY SYSTEM CORE EMULATOR <<<")
    print(f"[VHDL RTL] CLK={tick['CLK']} REGIME={tick['REGIME']} Id={tick['CONDUCT_I']:.4f}A BUS=0x{int(tick['BUS_OUT']):04X}")
    print(f"[WASM] {len(wasm_bytes)} Bytes checksum={wasm_ck}")
    print(f"[SLAB] 4 workers round-trip={slab2['output'] == page} len={len(page)}")
    print(
        f"[VHD] {vhd_meta['total_bytes']} Bytes valid={vhd_check['ok']} "
        f"BAT[0]->sector {vhd_meta['first_data_sector']} footer_ck={vhd_meta['footer_checksum_hex']}"
    )

    if args.emit_dir:
        os.makedirs(args.emit_dir, exist_ok=True)
        with open(os.path.join(args.emit_dir, "transmuter.wasm"), "wb") as f:
            f.write(wasm_bytes)
        with open(os.path.join(args.emit_dir, "fraymus_rtl_core.vhd"), "w", encoding="utf-8", newline="\n") as f:
            f.write(generate_vhdl_rtl_source())
        with open(os.path.join(args.emit_dir, "fraymus-singularity.vhd"), "wb") as f:
            f.write(vhd_bytes)


if __name__ == "__main__":
    main()
