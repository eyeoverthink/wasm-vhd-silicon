export const PHI: number;
export const V_TH: number;
export const K_EFF: number;
export const WASM_PAGE_SIZE: number;
export const SECTOR_SIZE: number;
export const BAT_ENTRIES_MAX: number;
export const DEFAULT_PAYLOAD: string;
export const VHD_UNALLOCATED_ENTRY: number;
export const VHD_DEFAULT_UNIQUE_ID: Uint8Array;

export interface VhdlRegisterSnapshot {
  CLK: number;
  RST: number;
  GATE_V: number;
  ELECTRIC_FIELD: number;
  CONDUCT_I: number;
  REG_A: number;
  REG_B: number;
  BUS_OUT: number;
  REGIME: string;
  TICK_COUNT: number;
}

export interface WasmCompileOptions {
  multiplier?: number;
  sharedMemory?: boolean;
}

export interface WasmInstantiationReport {
  valid: boolean;
  byteLength: number;
  checksum: number;
  checksumHex: string;
  exports: string[];
  transmuteResult: number | null;
  payloadText: string;
  memoryPage: Uint8Array;
}

export interface XorSlabWorkerReport {
  tId: number;
  start: number;
  end: number;
  key: number;
  keyHex: string;
  checksum: number;
  checksumHex: string;
}

export interface XorSlabResult {
  output: Uint8Array;
  workers: XorSlabWorkerReport[];
}

export interface DynamicVhdBuildOptions {
  maxTableEntries?: number;
  blockSize?: number;
  timestamp?: number;
  uniqueId?: Uint8Array;
}

export interface DynamicVhdBuildResult {
  vhdBytes: Uint8Array;
  metadata: {
    totalBytes: number;
    /** Disk size: requested size rounded up to a whole CHS geometry. */
    virtualBytes: number;
    requestedVirtualBytes: number;
    tableOffset: number;
    batByteSize: number;
    firstDataOffset: number;
    firstDataSector: number;
    /** BAT entries written (covers virtualBytes; may be one more than requested). */
    maxTableEntries: number;
    requestedTableEntries: number;
    blockSize: number;
    sectorsPerBlock: number;
    bitmapPaddedSize: number;
    allocatedCount: number;
    truncatedBytesPerSector: number;
    footerChecksumHex: string;
    dynamicHeaderChecksumHex: string;
    chs: { cylinders: number; heads: number; sectorsPerTrack: number };
    batMap: Array<{
      batIndex: number;
      startSector: number;
      byteOffset: number;
      dataOffset: number;
      dataChecksumHex: string;
      sha256Hex: string;
    }>;
    /** SHA-256 of each allocated block, for verifyDynamicVhdImage(bytes, { blockSha256 }). VHD has no data checksum. */
    blockSha256: Record<number, string>;
  };
}

export interface DynamicVhdVerifyOptions {
  /** Expected SHA-256 (hex) per BAT index; the only way a changed data byte is detected. */
  blockSha256?: Record<number, string> | Map<number, string>;
}

export interface DynamicVhdVerifyResult {
  ok: boolean;
  error?: string;
  tableOffset?: number;
  maxTableEntries?: number;
  blockSize?: number;
  sectorsPerBlock?: number;
  bitmapPaddedSize?: number;
  /** Bytes a CHS-based reader (Virtual PC, QEMU) exposes. */
  diskBytes?: number;
  allocatedBlocks?: Array<{ batIndex: number; startSector: number; byteOffset: number; writtenSectors: number }>;
  blockHashesChecked?: number;
  footerChecksumHex?: string;
  dynamicHeaderChecksumHex?: string;
}

export function toUint8Array(input: Uint8Array | ArrayBuffer | ArrayBufferView | number[]): Uint8Array;
export function encodeUleb128(value: number): number[];
export function encodeSleb128(value: number): number[];
export function computeOnesComplementChecksum(data: Uint8Array | ArrayBuffer | number[]): number;
export function formatHex32(value: number): string;
export function generateVhdlRtlSource(): string;

export class HardwareSingularityCore {
  phi: number;
  vTh: number;
  wasmPageSize: number;
  sectorSize: number;
  batEntriesMax: number;
  vhdlRegisters: VhdlRegisterSnapshot;
  bdrvVpcState: {
    bat_offset: number;
    free_data_block_offset: number;
    max_table_entries: number;
    block_size: number;
    pagetable: number[];
  };
  executeVhdlClockTick(
    gateVInput: number,
    dataA: number,
    dataB: number,
    options?: { leakageMode?: "zero" | "subthreshold"; reset?: boolean }
  ): VhdlRegisterSnapshot;
}

export function compileMemoryMappedWasm(
  payload?: string | Uint8Array,
  options?: WasmCompileOptions
): Uint8Array;
export function buildLinearMemoryPage(payload?: string | Uint8Array): Uint8Array;
export function instantiateWasmModule(
  wasmBytes: Uint8Array,
  testInput?: number
): Promise<WasmInstantiationReport>;
export function runParallelXorSlab(
  pageBytes: Uint8Array,
  workerCount?: number,
  baseKey?: number
): XorSlabResult;
export function calculateVhdChs(currentSizeBytes: number | bigint): {
  cylinders: number;
  heads: number;
  sectorsPerTrack: number;
};
export function buildDynamicVhdImage(
  blocksInput:
    | Uint8Array
    | ArrayBuffer
    | Map<number, Uint8Array>
    | Array<Uint8Array | { batIndex: number; data: Uint8Array }>,
  options?: DynamicVhdBuildOptions
): DynamicVhdBuildResult;
export function calculateVhdGeometry(requestedBytes: number | bigint): {
  chs: { cylinders: number; heads: number; sectorsPerTrack: number };
  currentSize: bigint;
};
export function sha256Hex(bytes: Uint8Array | ArrayBuffer | number[]): string;
export function verifyDynamicVhdImage(vhdInput: Uint8Array | ArrayBuffer, options?: DynamicVhdVerifyOptions): DynamicVhdVerifyResult;
export function readVhdBlock(vhdInput: Uint8Array | ArrayBuffer, batIndex?: number): Uint8Array;
