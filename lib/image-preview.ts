const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u32(value: number) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

function concat(parts: Uint8Array[]) {
  const output = new Uint8Array(parts.reduce((sum, item) => sum + item.byteLength, 0));
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.byteLength; }
  return output;
}

function chunk(type: string, data: Uint8Array) {
  const typeBytes = new TextEncoder().encode(type);
  return concat([u32(data.byteLength), typeBytes, data, u32(crc32(concat([typeBytes, data])))]);
}

export async function encodePng(width: number, height: number, pixels: Uint8Array) {
  const scanlines = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) scanlines.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const compressed = new Uint8Array(await new Response(new Blob([scanlines]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  return concat([PNG_SIGNATURE, chunk("IHDR", header), chunk("IDAT", compressed), chunk("IEND", new Uint8Array())]);
}

function paeth(left: number, up: number, upperLeft: number) {
  const estimate = left + up - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const diagonalDistance = Math.abs(estimate - upperLeft);
  return leftDistance <= upDistance && leftDistance <= diagonalDistance ? left : upDistance <= diagonalDistance ? up : upperLeft;
}

export async function decodePng(bytes: Uint8Array) {
  if (!PNG_SIGNATURE.every((value, index) => bytes[index] === value)) throw new Error("生成图片不是有效的 PNG 文件。");
  let width = 0; let height = 0; let bitDepth = 0; let colorType = 0; let interlace = 0;
  const idat: Uint8Array[] = []; let ended = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
    if (offset + length + 12 > bytes.length) throw new Error("PNG 数据块不完整。");
    const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = view.getUint32(0); height = view.getUint32(4); bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === "tRNS") throw new Error("透明色键 PNG 暂不支持，请使用 RGBA PNG。");
    else if (type === "IDAT") idat.push(data);
    offset += length + 12;
    if (type === "IEND") { ended = true; break; }
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (!ended) throw new Error("PNG 数据块不完整。");
  if (!width || !height || width * height > 8_294_400 || bitDepth !== 8 || !channels || interlace !== 0) throw new Error("PNG 尺寸过大或编码暂不支持，无法安全处理。");
  const reader = new Blob([concat(idat)]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const chunks: Uint8Array[] = []; let inflatedSize = 0;
  try {
    while (true) {
      const item = await reader.read(); if (item.done) break;
      inflatedSize += item.value.length;
      if (inflatedSize > height * (width * channels + 1)) { await reader.cancel(); throw new Error("PNG 解压数据超出尺寸范围。"); }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  const inflated = concat(chunks);
  const stride = width * channels;
  if (inflated.length < height * (stride + 1)) throw new Error("PNG 数据不完整，无法建立安全预览。");
  const decoded = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * (stride + 1)];
    const rowStart = y * stride;
    const inputStart = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[inputStart + x];
      const left = x >= channels ? decoded[rowStart + x - channels] : 0;
      const up = y > 0 ? decoded[rowStart - stride + x] : 0;
      const upperLeft = y > 0 && x >= channels ? decoded[rowStart - stride + x - channels] : 0;
      const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? Math.floor((left + up) / 2) : filter === 4 ? paeth(left, up, upperLeft) : Number.NaN;
      if (!Number.isFinite(predictor)) throw new Error("PNG 使用了未知滤镜，无法建立安全预览。");
      decoded[rowStart + x] = (raw + predictor) & 255;
    }
  }
  const pixels = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    const source = index * channels; const target = index * 4;
    if (colorType === 6) pixels.set(decoded.subarray(source, source + 4), target);
    else if (colorType === 2) pixels.set([decoded[source], decoded[source + 1], decoded[source + 2], 255], target);
    else if (colorType === 4) pixels.set([decoded[source], decoded[source], decoded[source], decoded[source + 1]], target);
    else pixels.set([decoded[source], decoded[source], decoded[source], 255], target);
  }
  return { width, height, pixels };
}

function resize(source: { width: number; height: number; pixels: Uint8Array }, maximumWidth = 640) {
  const width = Math.min(maximumWidth, source.width);
  const height = Math.max(1, Math.round(source.height * width / source.width));
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const sourceX = Math.min(source.width - 1, Math.round((x + .5) * source.width / width - .5));
    const sourceY = Math.min(source.height - 1, Math.round((y + .5) * source.height / height - .5));
    const sourceIndex = (sourceY * source.width + sourceX) * 4;
    pixels.set(source.pixels.subarray(sourceIndex, sourceIndex + 4), (y * width + x) * 4);
  }
  return { width, height, pixels };
}

const glyphs: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"], C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"], F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01111"], I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  N: ["10001", "11001", "11001", "10101", "10011", "10011", "10001"], P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"], U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "01010", "01010", "00100"], W: ["10001", "10001", "10001", "10101", "10101", "10101", "01010"],
};

function watermark(image: { width: number; height: number; pixels: Uint8Array }) {
  const blend = (x: number, y: number, color: readonly [number, number, number], alpha: number) => {
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
    const index = (y * image.width + x) * 4;
    for (let channel = 0; channel < 3; channel += 1) image.pixels[index + channel] = Math.round(image.pixels[index + channel] * (1 - alpha) + color[channel] * alpha);
  };
  const drawText = (text: string, left: number, top: number, scale: number, color: readonly [number, number, number], alpha: number) => {
    let cursor = left;
    for (const character of text) {
      const glyph = glyphs[character];
      if (glyph) glyph.forEach((row, rowIndex) => [...row].forEach((value, columnIndex) => {
        if (value !== "1") return;
        for (let y = 0; y < scale; y += 1) for (let x = 0; x < scale; x += 1) blend(cursor + columnIndex * scale + x, top + rowIndex * scale + y, color, alpha);
      }));
      cursor += 6 * scale;
    }
  };
  const text = "FANGCUN PREVIEW";
  for (let row = -1, top = -20; top < image.height; row += 1, top += 86) {
    for (let left = row % 2 ? -70 : -155; left < image.width; left += 250) {
      drawText(text, left + 1, top + 1, 2, [0, 0, 0], .18);
      drawText(text, left, top, 2, [255, 255, 255], .48);
    }
  }
}

export async function createWatermarkedPreviewPng(original: Uint8Array) {
  const image = resize(await decodePng(original));
  watermark(image);
  return { bytes: await encodePng(image.width, image.height, image.pixels), width: image.width, height: image.height };
}

/**
 * OpenAI image editing can redraw pixels outside the requested region even when
 * the prompt says not to. Re-composite the result with the exact source pixels
 * using the submitted alpha mask so an accepted local edit is physically
 * incapable of changing anything outside the selected area.
 */
export async function compositeLocalEditPng(original: Uint8Array, edited: Uint8Array, mask: Uint8Array) {
  const [source, candidate, selection] = await Promise.all([
    decodePng(original),
    decodePng(edited),
    decodePng(mask),
  ]);
  if (candidate.width !== source.width || candidate.height !== source.height || selection.width !== source.width || selection.height !== source.height) {
    throw new Error("局部修改结果尺寸发生变化，已停止保存并退回额度。请重新圈选后再试。");
  }
  const pixels = new Uint8Array(source.pixels);
  let editablePixels = 0;
  for (let index = 0; index < source.width * source.height; index += 1) {
    const offset = index * 4;
    const keepSource = selection.pixels[offset + 3] / 255;
    if (keepSource >= 1) continue;
    editablePixels += 1;
    const useCandidate = 1 - keepSource;
    for (let channel = 0; channel < 4; channel += 1) {
      pixels[offset + channel] = Math.round(source.pixels[offset + channel] * keepSource + candidate.pixels[offset + channel] * useCandidate);
    }
  }
  if (!editablePixels) throw new Error("圈选区域为空，已停止保存并退回额度。请重新圈选后再试。");
  return { bytes: await encodePng(source.width, source.height, pixels), width: source.width, height: source.height, editablePixels };
}
