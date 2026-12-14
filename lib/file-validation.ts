function starts(bytes: Uint8Array, signature: number[]) {
  return signature.every((value, index) => bytes[index] === value);
}

export async function validateUploadContent(file: File) {
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const text = new TextDecoder().decode(head);
  if (file.type === "image/png") return starts(head, [0x89, 0x50, 0x4e, 0x47]);
  if (file.type === "image/jpeg") return starts(head, [0xff, 0xd8, 0xff]);
  if (file.type === "image/webp") return text.startsWith("RIFF") && text.slice(8, 12) === "WEBP";
  if (file.type === "application/pdf") return text.startsWith("%PDF-");
  if (/\.dwg$/i.test(file.name)) return text.startsWith("AC10");
  if (/\.dxf$/i.test(file.name)) return /SECTION|HEADER|ENTITIES/i.test(text);
  return false;
}

export function supportsFloorplanVision(mimeType: string) {
  const mime = mimeType.toLowerCase();
  return mime === "application/pdf" || mime === "image/jpeg" || mime === "image/png" || mime === "image/webp";
}

export function supportsFloorplanGeneration(mimeType: string) {
  const mime = mimeType.toLowerCase();
  return mime === "image/jpeg" || mime === "image/png" || mime === "image/webp";
}

export function validateCadPreview(bytes: Uint8Array, mimeType: string) {
  const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  const pdf = bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-";
  return mimeType === "image/png" ? png : mimeType === "application/pdf" ? pdf : false;
}
