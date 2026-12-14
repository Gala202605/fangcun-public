import { decodePng } from "./image-preview";
import { MAX_EDIT_MASK } from "./upload-policy";

export function pngDimensions(bytes: Uint8Array) {
  if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte) || new TextDecoder().decode(bytes.subarray(12, 16)) !== "IHDR") throw new Error("局部编辑需要有效的 PNG 原图和蒙版。");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16), height = view.getUint32(20);
  if (view.getUint32(8) !== 13 || !width || !height || width * height > 8_294_400) throw new Error("图片尺寸超出局部编辑安全范围。");
  return { width, height };
}
export async function validateLocalEditMask(source: Uint8Array, mask: Uint8Array) {
  if (!mask.length || mask.length > MAX_EDIT_MASK) throw new Error("PNG 蒙版必须小于 4MB。");
  pngDimensions(source); pngDimensions(mask);
  const [original, selection] = await Promise.all([decodePng(source), decodePng(mask)]);
  if (original.width !== selection.width || original.height !== selection.height) throw new Error("蒙版尺寸必须与原图一致，请重新圈选。");
  let transparent = 0;
  for (let index = 3; index < selection.pixels.length; index += 4) if (selection.pixels[index] === 0) transparent++;
  if (!transparent) throw new Error("圈选区域为空，请重新圈选。");
  return { width: original.width, height: original.height, transparentPixels: transparent };
}
