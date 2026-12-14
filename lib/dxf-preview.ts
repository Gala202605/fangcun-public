export type DxfSegment = { start: { x: number; y: number }; end: { x: number; y: number } };
export type DxfPolygon = { points: Array<{ x: number; y: number }>; area: number };

type DxfRecord = { code: number; value: string };

function records(text: string) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const result: DxfRecord[] = [];
  for (let index = 0; index + 1 < lines.length; index += 2) {
    const code = Number(lines[index].trim());
    if (!Number.isFinite(code)) continue;
    result.push({ code, value: lines[index + 1].trim() });
  }
  return result;
}

function numberValue(value: string) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function polygonArea(points: Array<{ x: number; y: number }>) {
  return Math.abs(points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + point.x * next.y - next.x * point.y;
  }, 0)) / 2;
}

/** Returns only explicitly closed LWPOLYLINE regions; open wall segments are never guessed as rooms. */
export function parseDxfPolygons(text: string, maxPolygons = 48): DxfPolygon[] {
  const input = records(text);
  const polygons: DxfPolygon[] = [];
  for (let index = 0; index < input.length && polygons.length < maxPolygons; index += 1) {
    if (input[index].code !== 0 || input[index].value.toUpperCase() !== "LWPOLYLINE") continue;
    const points: Array<{ x: number; y: number }> = [];
    let closed = false;
    for (let cursor = index + 1; cursor < input.length && input[cursor].code !== 0; cursor += 1) {
      if (input[cursor].code === 10) {
        const x = numberValue(input[cursor].value);
        const yRecord = input[cursor + 1];
        const y = yRecord?.code === 20 ? numberValue(yRecord.value) : null;
        if (x !== null && y !== null) points.push({ x, y });
      }
      if (input[cursor].code === 70) closed = (Number(input[cursor].value) & 1) === 1;
    }
    if (!closed || points.length < 3) continue;
    const area = polygonArea(points);
    if (area > 1e-7) polygons.push({ points, area });
  }
  return polygons;
}

/** Extracts only stable linework from an ASCII DXF. It deliberately ignores text, blocks and dimensions. */
export function parseDxfSegments(text: string, maxSegments = 3000): DxfSegment[] {
  const input = records(text);
  const segments: DxfSegment[] = [];
  for (let index = 0; index < input.length && segments.length < maxSegments; index += 1) {
    if (input[index].code !== 0 || !/^(LINE|LWPOLYLINE)$/i.test(input[index].value)) continue;
    const entity = input[index].value.toUpperCase();
    const points: Array<{ x: number; y: number }> = [];
    let closed = false;
    for (let cursor = index + 1; cursor < input.length && input[cursor].code !== 0; cursor += 1) {
      if (input[cursor].code === 10) {
        const x = numberValue(input[cursor].value);
        const yRecord = input[cursor + 1];
        const y = yRecord?.code === 20 ? numberValue(yRecord.value) : null;
        if (x !== null && y !== null) points.push({ x, y });
      }
      if (input[cursor].code === 70) closed = (Number(input[cursor].value) & 1) === 1;
    }
    if (entity === "LINE") {
      const endX = input.slice(index + 1, input.findIndex((record, offset) => offset > index && record.code === 0)).find((record) => record.code === 11);
      const endY = input.slice(index + 1, input.findIndex((record, offset) => offset > index && record.code === 0)).find((record) => record.code === 21);
      const startX = input.slice(index + 1, input.findIndex((record, offset) => offset > index && record.code === 0)).find((record) => record.code === 10);
      const startY = input.slice(index + 1, input.findIndex((record, offset) => offset > index && record.code === 0)).find((record) => record.code === 20);
      const values = [startX, startY, endX, endY].map((record) => record ? numberValue(record.value) : null);
      if (values.every((value): value is number => value !== null)) segments.push({ start: { x: values[0], y: values[1] }, end: { x: values[2], y: values[3] } });
      continue;
    }
    for (let point = 1; point < points.length && segments.length < maxSegments; point += 1) segments.push({ start: points[point - 1], end: points[point] });
    if (closed && points.length > 2 && segments.length < maxSegments) segments.push({ start: points.at(-1)!, end: points[0] });
  }
  return segments.filter((segment) => Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y) > 1e-7);
}

function escapeXml(value: string) { return value.replaceAll("&", "&amp;").replaceAll("\"", "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }

export function createDxfPreviewSvg(filename: string, segments: DxfSegment[]) {
  if (!segments.length) return null;
  const points = segments.flatMap((segment) => [segment.start, segment.end]);
  const minX = Math.min(...points.map((point) => point.x)); const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y)); const maxY = Math.max(...points.map((point) => point.y));
  const spanX = Math.max(1, maxX - minX); const spanY = Math.max(1, maxY - minY); const pad = Math.max(spanX, spanY) * .06;
  const left = minX - pad; const width = spanX + pad * 2; const height = spanY + pad * 2;
  const map = (point: { x: number; y: number }) => `${((point.x - left) / width * 1200).toFixed(2)},${((maxY + pad - point.y) / height * 800).toFixed(2)}`;
  const lines = segments.map((segment) => `<line x1="${map(segment.start).split(",")[0]}" y1="${map(segment.start).split(",")[1]}" x2="${map(segment.end).split(",")[0]}" y2="${map(segment.end).split(",")[1]}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800" role="img" aria-label="${escapeXml(filename)} CAD线稿预览"><rect width="1200" height="800" fill="#faf8f3"/><g fill="none" stroke="#343d43" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${lines}</g></svg>`;
}
