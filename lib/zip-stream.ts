type ZipEntry = { name: string; open: () => Promise<ReadableStream<Uint8Array>> };

function u16(view: DataView, offset: number, value: number) { view.setUint16(offset, value, true); }
function u32(view: DataView, offset: number, value: number) { view.setUint32(offset, value >>> 0, true); }

let crcTable: Uint32Array | null = null;
function table() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
    crcTable[index] = value >>> 0;
  }
  return crcTable;
}

function updateCrc(crc: number, bytes: Uint8Array) {
  const lookup = table();
  let value = crc;
  for (const byte of bytes) value = (value >>> 8) ^ lookup[(value ^ byte) & 255];
  return value;
}

function localHeader(name: Uint8Array) {
  const bytes = new Uint8Array(30 + name.length);
  const view = new DataView(bytes.buffer);
  u32(view, 0, 0x04034b50); u16(view, 4, 20); u16(view, 6, 0x0808); u16(view, 8, 0);
  u16(view, 26, name.length); bytes.set(name, 30);
  return bytes;
}

function dataDescriptor(crc: number, size: number) {
  const bytes = new Uint8Array(16); const view = new DataView(bytes.buffer);
  u32(view, 0, 0x08074b50); u32(view, 4, crc); u32(view, 8, size); u32(view, 12, size);
  return bytes;
}

function centralHeader(name: Uint8Array, crc: number, size: number, offset: number) {
  const bytes = new Uint8Array(46 + name.length); const view = new DataView(bytes.buffer);
  u32(view, 0, 0x02014b50); u16(view, 4, 20); u16(view, 6, 20); u16(view, 8, 0x0808); u16(view, 10, 0);
  u32(view, 16, crc); u32(view, 20, size); u32(view, 24, size); u16(view, 28, name.length); u32(view, 42, offset);
  bytes.set(name, 46); return bytes;
}

function endRecord(entries: number, centralSize: number, centralOffset: number) {
  const bytes = new Uint8Array(22); const view = new DataView(bytes.buffer);
  u32(view, 0, 0x06054b50); u16(view, 8, entries); u16(view, 10, entries); u32(view, 12, centralSize); u32(view, 16, centralOffset);
  return bytes;
}

export function bytesEntry(name: string, bytes: Uint8Array): ZipEntry {
  const copy = new Uint8Array(bytes.byteLength); copy.set(bytes);
  return { name, open: async () => new Blob([copy.buffer]).stream() };
}

export function createZipStream(entries: ZipEntry[]) {
  const encoder = new TextEncoder();
  async function* generate() {
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const entry of entries) {
      const name = encoder.encode(entry.name.replace(/[\\/]/g, "-").slice(0, 180));
      const header = localHeader(name); const localOffset = offset;
      yield header; offset += header.length;
      let crc = 0xffffffff; let size = 0;
      const reader = (await entry.open()).getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value?.length) continue;
          crc = updateCrc(crc, value); size += value.length; offset += value.length; yield value;
        }
      } finally { reader.releaseLock(); }
      crc = (crc ^ 0xffffffff) >>> 0;
      const descriptor = dataDescriptor(crc, size); yield descriptor; offset += descriptor.length;
      central.push(centralHeader(name, crc, size, localOffset));
    }
    const centralOffset = offset;
    for (const header of central) { yield header; offset += header.length; }
    yield endRecord(central.length, offset - centralOffset, centralOffset);
  }
  const iterator = generate();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await iterator.next();
        if (done) controller.close(); else controller.enqueue(value);
      } catch (error) { controller.error(error); }
    },
    async cancel() { await iterator.return(undefined); },
  });
}
