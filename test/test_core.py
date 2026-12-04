import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "python"))

from hardware_singularity_core import (  # noqa: E402
    DEFAULT_PAYLOAD,
    FraymusHardwareSingularity,
    WASM_PAGE_SIZE,
    compute_ones_complement_checksum,
    format_hex32,
    generate_vhdl_rtl_source,
    read_vhd_block,
    verify_dynamic_vhd_image,
)


class TestHardwareSingularityCore(unittest.TestCase):
    def test_vhdl_silicon_determinism_and_rtl(self) -> None:
        core = FraymusHardwareSingularity()
        sat = core.execute_vhdl_clock_tick(1.25, 0x0F0F, 0xF0F0)
        self.assertEqual(sat["CLK"], 1)
        self.assertEqual(sat["BUS_OUT"], 0xFFFF)
        self.assertAlmostEqual(float(sat["CONDUCT_I"]), 27.95667276, places=6)

        locked = core.execute_vhdl_clock_tick(0.40, 0x1234, 0x5678)
        self.assertEqual(locked["CLK"], 0)
        self.assertEqual(locked["CONDUCT_I"], 0.0)
        self.assertEqual(locked["BUS_OUT"], 0x0000)

        rtl_file = (ROOT / "rtl" / "fraymus_rtl_core.vhd").read_text(encoding="utf-8").replace("\r\n", "\n")
        self.assertEqual(generate_vhdl_rtl_source(), rtl_file)

    def test_wasm_emitter_checksum(self) -> None:
        core = FraymusHardwareSingularity()
        wasm = core.compile_memory_mapped_wasm(DEFAULT_PAYLOAD)
        self.assertEqual(len(wasm), 106)
        self.assertTrue(wasm.startswith(b"\x00asm\x01\x00\x00\x00"))
        ck = compute_ones_complement_checksum(wasm)
        self.assertEqual(format_hex32(ck), "0xFFFFE957")

    def test_parallel_xor_roundtrip(self) -> None:
        core = FraymusHardwareSingularity()
        page = bytearray(core.build_linear_memory_page(DEFAULT_PAYLOAD))
        page[65535] = 0xEF
        pass1 = core.run_parallel_xor_slab(bytes(page))
        pass2 = core.run_parallel_xor_slab(pass1["output"])  # type: ignore[arg-type]
        self.assertEqual(pass2["output"], bytes(page))

    def test_dynamic_vhd_integrity_and_zero_truncation(self) -> None:
        core = FraymusHardwareSingularity()
        page = bytearray(core.build_linear_memory_page(DEFAULT_PAYLOAD))
        for s in range(128):
            idx = s * 512 + 508
            page[idx : idx + 4] = bytes([0xCA, 0xFE, 0xBA, s & 0xFF])

        vhd, meta = core.build_dynamic_vhd_image(bytes(page))
        self.assertEqual(meta["first_data_sector"], 19)
        self.assertEqual(len(vhd), 76288)
        check = verify_dynamic_vhd_image(vhd)
        self.assertTrue(check["ok"])
        self.assertEqual(read_vhd_block(vhd, 0), bytes(page))

        tampered = bytearray(vhd)
        tampered[1536] ^= 0xFF
        self.assertFalse(verify_dynamic_vhd_image(bytes(tampered))["ok"])

        extent = core.allocate_vhd_bat_extent(0, bytes(page))
        self.assertEqual(extent["start_sector"], 19)
        self.assertEqual(len(extent["sectors"]), 128)  # type: ignore[arg-type]
        self.assertEqual(b"".join(extent["sectors"]), bytes(page))  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()
