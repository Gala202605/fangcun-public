import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { FileStore, ObjectBody, ObjectOptions } from "./storage";

export async function objectBytes(value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array> | string): Promise<Uint8Array> {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(await new Response(value).arrayBuffer());
}

function missing(error: unknown) {
  const value = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return value?.name === "NoSuchKey" || value?.name === "NotFound" || value?.$metadata?.httpStatusCode === 404;
}

export function createFileStore(environment: NodeJS.ProcessEnv): FileStore {
  const { R2_ENDPOINT: endpoint, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_BUCKET_NAME: bucket } = environment;
  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket || new URL(endpoint).protocol !== "https:") throw new Error("Configure the private R2 bucket and HTTPS S3 endpoint before uploading files.");
  const client = new S3Client({ endpoint, region: "auto", credentials: { accessKeyId, secretAccessKey }, forcePathStyle: true, requestChecksumCalculation: "WHEN_REQUIRED" });
  return {
    async signUpload(key, size, contentType) {
      const url = await getSignedUrl(client, new PutObjectCommand({ Bucket: bucket, Key: key, ContentLength: size, ContentType: contentType }), { expiresIn: 300, signableHeaders: new Set(["content-length", "content-type"]) });
      const signed = new URL(url).searchParams.get("X-Amz-SignedHeaders") || "";
      if (!signed.split(";").includes("content-length") || !signed.split(";").includes("content-type")) throw new Error("Upload size/type constraints were not signed.");
      return { url, headers: { "content-type": contentType } };
    },
    async get(key): Promise<ObjectBody | null> {
      try {
        const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (!object.Body) return null;
        const body = object.Body.transformToWebStream() as ReadableStream<Uint8Array>;
        return { body, arrayBuffer: () => new Response(body).arrayBuffer(), writeHttpMetadata: (headers) => { if (object.ContentType) headers.set("content-type", object.ContentType); } };
      } catch (error) { if (missing(error)) return null; throw error; }
    },
    async head(key) {
      try { const object = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key })); return { size: object.ContentLength || 0 }; }
      catch (error) { if (missing(error)) return null; throw error; }
    },
    async put(key, value, options?: ObjectOptions) {
      const bytes = await objectBytes(value);
      return client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentLength: bytes.byteLength, ContentType: options?.httpMetadata?.contentType, Metadata: options?.customMetadata }));
    },
    async delete(key) { await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })); },
  };
}
