import { createHash, randomUUID } from "node:crypto";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ApiError, badRequest, forbidden } from "../lib/http.js";
import { env } from "../config/env.js";
import { readBoundedJson } from "../lib/upstream-json.js";

export const MEDIA_CATEGORIES = ["courses", "professors", "lessons"] as const;
export type MediaCategory = (typeof MEDIA_CATEGORIES)[number];
export const MEDIA_ROOT = "Rozenblum";
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_PROTECTED_MATERIAL_BYTES = 25 * 1024 * 1024;
export const PROTECTED_MATERIAL_LINK_SECONDS = 5 * 60;

type CloudinaryAsset = {
  asset_id: string;
  public_id: string;
  secure_url: string;
  asset_folder?: string;
  width?: number;
  height?: number;
  bytes?: number;
  format?: string;
  created_at?: string;
  resource_type?: string;
};

export type GalleryImage = {
  id: string;
  url: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  bytes: number;
  format: string;
  createdAt: string;
};

export function mediaFolder(category: MediaCategory) {
  return `${MEDIA_ROOT}/${category}`;
}

export function isManagedImageUrl(value: string, category: MediaCategory, cloud = env.CLOUDINARY_CLOUD_NAME): boolean {
  if (!cloud) return false;
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/");
    return url.protocol === "https:" && url.hostname === "res.cloudinary.com" &&
      !url.username && !url.password && !url.port &&
      parts[1] === cloud && parts[2] === "image" && parts[3] === "upload" &&
      /^v\d+$/.test(parts[4] ?? "") && parts[5] === MEDIA_ROOT &&
      parts[6] === category && /^[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp|avif)$/i.test(parts[7] ?? "") &&
      parts.length === 8 && !url.search && !url.hash;
  } catch { return false; }
}

export function assertManagedImageUrl(value: string, category: MediaCategory) {
  if (!isManagedImageUrl(value, category)) {
    throw badRequest("Seleccioná una imagen válida de la galería.");
  }
}

export function detectImageFormat(bytes: Buffer): "png" | "jpeg" | "webp" | "avif" | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpeg";
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (bytes.length >= 12 && bytes.toString("ascii", 4, 12) === "ftypavif") return "avif";
  return null;
}

function config() {
  const { CLOUDINARY_CLOUD_NAME: cloud, CLOUDINARY_API_KEY: key, CLOUDINARY_API_SECRET: secret } = env;
  if (!cloud || !key || !secret) throw new ApiError(503, "MEDIA_UNAVAILABLE", "La galería de imágenes no está configurada.");
  return { cloud, key, secret };
}

function cloudinaryUrl(path: string) {
  const { cloud } = config();
  return `https://api.cloudinary.com/v1_1/${cloud}/${path}`;
}

function basicAuth() {
  const { key, secret } = config();
  return `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`;
}

function publicImage(asset: CloudinaryAsset, folder: string): GalleryImage | null {
  if (!asset || typeof asset.secure_url !== "string") return null;
  const { cloud } = config();
  let url: URL;
  try { url = new URL(asset.secure_url); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== "res.cloudinary.com" ||
      url.username || url.password || url.port || url.search || url.hash ||
      !url.pathname.startsWith(`/${cloud}/image/upload/`) || asset.asset_folder !== folder ||
      asset.resource_type !== "image") return null;
  const thumbnailUrl = asset.secure_url.replace("/image/upload/", "/image/upload/c_fill,g_auto,w_320,h_220,f_auto,q_auto/");
  return {
    id: asset.asset_id,
    url: asset.secure_url,
    thumbnailUrl,
    width: asset.width ?? 0,
    height: asset.height ?? 0,
    bytes: asset.bytes ?? 0,
    format: asset.format ?? "",
    createdAt: asset.created_at ?? "",
  };
}

export async function listImages(category: MediaCategory, cursor?: string) {
  const folder = mediaFolder(category);
  const query = new URLSearchParams({ asset_folder: folder, max_results: "48", direction: "desc" });
  if (cursor) query.set("next_cursor", cursor);
  let response: Response;
  try {
    response = await fetch(`${cloudinaryUrl("resources/by_asset_folder")}?${query}`, {
      headers: { Authorization: basicAuth() }, signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new ApiError(502, "MEDIA_UPSTREAM_ERROR", "No se pudo consultar la galería de imágenes.");
  }
  if (response.status === 404) return { images: [], nextCursor: null };
  if (!response.ok) throw new ApiError(502, "MEDIA_UPSTREAM_ERROR", "No se pudo consultar la galería de imágenes.");
  let payload: { resources?: CloudinaryAsset[]; next_cursor?: string };
  try {
    payload = await readBoundedJson<typeof payload>(response, 128 * 1024);
    if (!Array.isArray(payload.resources)) throw new Error("Invalid image list");
  } catch {
    throw new ApiError(502, "MEDIA_UPSTREAM_ERROR", "No se pudo consultar la galería de imágenes.");
  }
  return {
    images: (payload.resources ?? []).map((asset) => publicImage(asset, folder)).filter((asset): asset is GalleryImage => asset !== null),
    nextCursor: payload.next_cursor ?? null,
  };
}

export async function uploadImage(category: MediaCategory, bytes: Buffer) {
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw badRequest("La imagen debe pesar entre 1 byte y 8 MB.");
  const format = detectImageFormat(bytes);
  if (!format) throw badRequest("Solo se permiten imágenes PNG, JPEG, WebP o AVIF válidas.");

  const folder = mediaFolder(category);
  const { key, secret } = config();
  const params = {
    asset_folder: folder,
    public_id: randomUUID(),
    timestamp: String(Math.floor(Date.now() / 1000)),
    use_asset_folder_as_public_id_prefix: "true",
  };
  const signature = createHash("sha1")
    .update(Object.entries(params).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => `${name}=${value}`).join("&") + secret)
    .digest("hex");
  const body = new FormData();
  for (const [name, value] of Object.entries(params)) body.set(name, value);
  body.set("api_key", key);
  body.set("signature", signature);
  body.set("file", new Blob([new Uint8Array(bytes)], { type: `image/${format}` }), `image.${format}`);

  let response: Response;
  try {
    response = await fetch(cloudinaryUrl("image/upload"), {
      method: "POST", body, signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new ApiError(502, "MEDIA_UPSTREAM_ERROR", "No se pudo subir la imagen. Intentá nuevamente.");
  }
  if (!response.ok) throw new ApiError(502, "MEDIA_UPSTREAM_ERROR", "No se pudo subir la imagen. Intentá nuevamente.");
  let asset: CloudinaryAsset;
  try {
    asset = await readBoundedJson<CloudinaryAsset>(response, 32 * 1024);
  } catch {
    throw new ApiError(502, "MEDIA_UPSTREAM_ERROR", "No se pudo subir la imagen. Intentá nuevamente.");
  }
  const image = publicImage(asset, folder);
  if (!image) throw new ApiError(502, "MEDIA_UPSTREAM_ERROR", "No se pudo completar la carga de la imagen.");
  return image;
}

export type ProtectedMaterialType = "application/pdf" |
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document" |
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" |
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

const protectedMaterialTypes: Record<string, ProtectedMaterialType> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function validateProtectedMaterial(bytes: Buffer, filename: string, contentType: string): ProtectedMaterialType {
  const extension = filename.toLowerCase().slice(filename.lastIndexOf("."));
  const expectedType = protectedMaterialTypes[extension];
  if (!expectedType || contentType.split(";")[0]?.trim().toLowerCase() !== expectedType) {
    throw badRequest("Formato no permitido. Subí PDF, DOCX, XLSX o PPTX.");
  }
  const isPdf = extension === ".pdf" && bytes.toString("ascii", 0, 5) === "%PDF-";
  const officeEntry = extension === ".docx" ? "word/document.xml"
    : extension === ".xlsx" ? "xl/workbook.xml" : extension === ".pptx" ? "ppt/presentation.xml" : "";
  const isOpenXmlZip = extension !== ".pdf" && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b &&
    [0x03, 0x05, 0x07].includes(bytes[2]!) && [0x04, 0x06, 0x08].includes(bytes[3]!) &&
    bytes.includes(Buffer.from("[Content_Types].xml")) && bytes.includes(Buffer.from(officeEntry));
  if (!bytes.length || bytes.length > MAX_PROTECTED_MATERIAL_BYTES || !(isPdf || isOpenXmlZip)) {
    throw badRequest("El archivo no coincide con el formato declarado o supera el máximo de 25 MB.");
  }
  return expectedType;
}

let r2Client: S3Client | undefined;

export function setR2ClientForTests(client: S3Client | undefined) {
  r2Client = client;
}

function r2Config() {
  const { R2_ACCOUNT_ID: accountId, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_BUCKET_NAME: bucket } = env;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw new ApiError(503, "MATERIAL_STORAGE_UNAVAILABLE", "El almacenamiento privado de materiales no está configurado.");
  }
  return { accountId, accessKeyId, secretAccessKey, bucket };
}

function getR2Client() {
  if (r2Client) return r2Client;
  const { accountId, accessKeyId, secretAccessKey } = r2Config();
  r2Client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  return r2Client;
}

/** Object keys are opaque; configure the R2 bucket with public access disabled. */
export async function uploadProtectedMaterial(bytes: Buffer, courseId: number, resourceId: string, filename: string, contentType: string) {
  if (!/^[0-9a-f-]{36}$/i.test(resourceId)) throw badRequest("Identificador de recurso inválido.");
  const verifiedType = validateProtectedMaterial(bytes, filename, contentType);
  const { bucket } = r2Config();
  const key = `course-materials/${courseId}/${resourceId}`;
  try {
    await getR2Client().send(new PutObjectCommand({
      Bucket: bucket, Key: key, Body: bytes, ContentLength: bytes.length,
      ContentType: verifiedType, CacheControl: "private, no-store",
      Metadata: { originalname: encodeURIComponent(filename.slice(0, 180)) },
    }));
  } catch {
    throw new ApiError(502, "MATERIAL_STORAGE_ERROR", "No se pudo guardar el material en Cloudflare R2.");
  }
  return { resourceId, name: filename.slice(0, 180), contentType: verifiedType, size: bytes.length };
}

/** Issue a short-lived presigned GET only after the caller authorizes this resource. */
export async function protectedMaterialDownloadUrl(courseId: number, resourceId: string, name: string, contentType: string) {
  if (!/^[0-9a-f-]{36}$/i.test(resourceId)) throw badRequest("Identificador de recurso inválido.");
  const verifiedType = Object.values(protectedMaterialTypes).find((type) => type === contentType);
  if (!verifiedType) throw badRequest("Tipo de material inválido.");
  const { bucket } = r2Config();
  const expiresAt = new Date(Date.now() + PROTECTED_MATERIAL_LINK_SECONDS * 1000);
  const disposition = verifiedType === "application/pdf" ? "inline" : "attachment";
  const safeName = name.replace(/[\r\n\\/\0]/g, "_").slice(0, 180) || "material";
  try {
    const url = await getSignedUrl(getR2Client(), new GetObjectCommand({
      Bucket: bucket, Key: `course-materials/${courseId}/${resourceId}`,
      ResponseContentType: verifiedType,
      ResponseContentDisposition: `${disposition}; filename*=UTF-8''${encodeURIComponent(safeName)}`,
      ResponseCacheControl: "private, no-store",
    }), { expiresIn: PROTECTED_MATERIAL_LINK_SECONDS });
    return { url, expiresAt: expiresAt.toISOString(), contentType: verifiedType, name: safeName };
  } catch {
    throw new ApiError(502, "MATERIAL_STORAGE_ERROR", "No se pudo generar el acceso temporal al material.");
  }
}
export function assertMediaPermission(category: MediaCategory, role: string) {
  if (role !== "admin" && category !== "courses" && category !== "lessons") {
    throw forbidden("Solo un administrador puede gestionar estas imágenes.");
  }
}
