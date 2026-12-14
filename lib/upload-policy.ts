export const MAX_UPLOAD_FILE = 12 * 1024 * 1024;
export const MAX_UPLOAD_BATCH = 36 * 1024 * 1024;
export const MAX_EDIT_MASK = 4_000_000 - 1;
export type UploadPurpose = "floorplan" | "appliance" | "edit_mask";
export type UploadDescriptor = { name: string; type: string; size: number; sha256: string };
const types: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", pdf: "application/pdf", dwg: "application/acad", dxf: "application/dxf" };

export function validateUploadDescriptors(value: unknown, purpose: UploadPurpose = "floorplan"): UploadDescriptor[] {
  if (!Array.isArray(value) || !value.length || value.length > 6) throw new Error("Choose between one and six floor-plan files.");
  const descriptors = value.map((raw) => {
    if (!raw || typeof raw.name !== "string" || !raw.name.trim() || raw.name.length > 160 || /[\u0000-\u001f]/.test(raw.name)) throw new Error("Invalid filename.");
    const extension = raw.name.split(".").at(-1)?.toLowerCase() || "";
    const type = types[extension];
    if (!type) throw new Error("Choose JPG, PNG, WebP, PDF, DWG or DXF.");
    if (!Number.isSafeInteger(raw.size) || raw.size <= 0 || raw.size > MAX_UPLOAD_FILE) throw new Error("Each file must be between 1 byte and 12 MB.");
    if (typeof raw.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.sha256)) throw new Error("Invalid file checksum.");
    if (raw.type && raw.type !== "application/octet-stream" && raw.type !== type && !["dwg", "dxf"].includes(extension)) throw new Error("File type does not match its name.");
    return { name: raw.name, type, size: raw.size, sha256: raw.sha256 } as UploadDescriptor;
  });
  if (descriptors.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_BATCH) throw new Error("A file package cannot exceed 36 MB.");
  if (purpose === "appliance" && (descriptors.length !== 1 || !descriptors[0].type.startsWith("image/") || descriptors[0].size > 8 * 1024 * 1024)) throw new Error("Choose one JPG, PNG or WebP reference image up to 8 MB.");
  if (purpose === "edit_mask" && (descriptors.length !== 1 || descriptors[0].type !== "image/png" || descriptors[0].size > MAX_EDIT_MASK)) throw new Error("Choose one PNG mask smaller than 4 MB.");
  return descriptors;
}

export async function sha256Bytes(bytes: Uint8Array<ArrayBuffer>) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function readUploadBody(stream: ReadableStream<Uint8Array> | null, maximum: number) {
  if (!stream) throw new Error("The uploaded file is empty.");
  const reader = stream.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > maximum) { await reader.cancel(); throw new Error("Uploaded file exceeds its reserved size."); }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
