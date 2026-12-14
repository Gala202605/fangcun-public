import assert from "node:assert/strict";
import test from "node:test";

import { compositeLocalEditPng, decodePng, encodePng } from "../lib/image-preview.ts";
import { validateLocalEditMask, pngDimensions } from "../lib/local-edit-policy.ts";

test("local edit preserves every pixel outside the transparent mask", async () => {
  const original = await encodePng(2, 1, new Uint8Array([
    10, 20, 30, 255,
    40, 50, 60, 255,
  ]));
  const edited = await encodePng(2, 1, new Uint8Array([
    200, 201, 202, 255,
    210, 211, 212, 255,
  ]));
  const mask = await encodePng(2, 1, new Uint8Array([
    0, 0, 0, 255,
    0, 0, 0, 0,
  ]));

  const result = await compositeLocalEditPng(original, edited, mask);
  const decoded = await decodePng(result.bytes);
  assert.equal(result.editablePixels, 1);
  assert.deepEqual([...decoded.pixels], [
    10, 20, 30, 255,
    210, 211, 212, 255,
  ]);
});

test("local edit rejects an empty mask", async () => {
  const pixel = new Uint8Array([10, 20, 30, 255]);
  const original = await encodePng(1, 1, pixel);
  const edited = await encodePng(1, 1, new Uint8Array([200, 200, 200, 255]));
  const mask = await encodePng(1, 1, new Uint8Array([0, 0, 0, 255]));
  await assert.rejects(() => compositeLocalEditPng(original, edited, mask), /圈选区域为空/);
});

test('mask validation rejects dimensions, oversized masks and malformed PNG headers before paid work', async () => {
  const source = await encodePng(4, 2, new Uint8Array(4 * 2 * 4).fill(255));
  const mask = await encodePng(4, 2, new Uint8Array(4 * 2 * 4));
  assert.deepEqual(pngDimensions(source), { width: 4, height: 2 });
  assert.equal((await validateLocalEditMask(source, mask)).transparentPixels, 8);
  await assert.rejects(validateLocalEditMask(source, await encodePng(2, 2, new Uint8Array(16))), /尺寸/);
  await assert.rejects(validateLocalEditMask(source, new Uint8Array(4_000_000)), /4MB/);
  assert.throws(() => pngDimensions(new Uint8Array(33)), /PNG/);
});

test('PNG inflation is bounded by declared dimensions and incomplete chunks are rejected', async () => {
  const bytes = await encodePng(32, 32, new Uint8Array(32 * 32 * 4));
  const undersizedHeader = new Uint8Array(bytes); new DataView(undersizedHeader.buffer).setUint32(16, 1); new DataView(undersizedHeader.buffer).setUint32(20, 1);
  await assert.rejects(decodePng(undersizedHeader), /解压数据/);
  await assert.rejects(decodePng(bytes.slice(0, bytes.length - 4)), /数据块不完整/);
  const transparencyKey = new Uint8Array(12); transparencyKey.set(new TextEncoder().encode('tRNS'), 4);
  const unsupported = new Uint8Array(bytes.length + 12); unsupported.set(bytes.subarray(0, 33)); unsupported.set(transparencyKey, 33); unsupported.set(bytes.subarray(33), 45);
  await assert.rejects(decodePng(unsupported), /RGBA PNG/);
});
