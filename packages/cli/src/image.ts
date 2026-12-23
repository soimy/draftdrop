import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

export const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

export interface ImageInfo {
  path: string;
  fileName: string;
  ext: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  sha256: string;
  mtimeMs: number;
}

export interface NormalizedBox {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
  label?: string;
}

export interface CropSplitOptions {
  outputDir: string;
  boxes?: NormalizedBox[];
  autoDetect?: boolean;
  rotate?: number;
  trim?: boolean;
  enhanceSketch?: boolean;
  format?: "webp" | "png";
  paddingPct?: number;
}

export interface CropOutput {
  path: string;
  label: string;
  box: NormalizedBox;
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
}

export interface PreparedUpload {
  mainBuffer: Buffer;
  mainMime: string;
  mainFileName: string;
  thumbBuffer: Buffer | null;
  thumbMime: string | null;
  width: number;
  height: number;
  contentHash: string;
  originalSizeBytes: number;
  uploadSizeBytes: number;
}

export function isSupportedImagePath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return Object.prototype.hasOwnProperty.call(EXT_TO_MIME, ext);
}

export async function sha256Buffer(buf: Buffer): Promise<string> {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export async function sha256File(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  return sha256Buffer(buf);
}

export async function inspectImage(filePath: string): Promise<ImageInfo> {
  const absPath = path.resolve(filePath);
  const ext = path.extname(absPath).toLowerCase();
  const mimeType = EXT_TO_MIME[ext];
  if (!mimeType) {
    throw new Error(`Unsupported image extension: ${ext}`);
  }
  const [stat, buf] = await Promise.all([fs.stat(absPath), fs.readFile(absPath)]);
  const sha256 = await sha256Buffer(buf);

  let width = 0;
  let height = 0;
  try {
    const meta = await sharp(buf).rotate().metadata();
    width = meta.width ?? 0;
    height = meta.height ?? 0;
  } catch {
    // Fallback for SVGs lacking explicit raster metadata
    width = 0;
    height = 0;
  }

  return {
    path: absPath,
    fileName: path.basename(absPath),
    ext,
    mimeType,
    sizeBytes: stat.size,
    width,
    height,
    sha256,
    mtimeMs: stat.mtimeMs,
  };
}

/**
 * Pure-sharp heuristic detector for multiple separated sketches on light/paper backgrounds.
 * shortcut: assumes light background with darker ink/pencil strokes; for dark backgrounds or dense layouts, pass explicit normalized boxes from the calling multimodal Agent.
 */
export async function detectSketchBoxes(
  inputBuffer: Buffer,
  opts: { minAreaPct?: number; paddingPct?: number } = {},
): Promise<NormalizedBox[]> {
  const minAreaPct = opts.minAreaPct ?? 0.012;
  const paddingPct = opts.paddingPct ?? 0.025;

  const { data, info } = await sharp(inputBuffer)
    .rotate()
    .resize({ width: 320, height: 320, fit: "inside", withoutEnlargement: true })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const W = info.width;
  const H = info.height;
  if (W < 8 || H < 8) return [{ x: 0, y: 0, w: 1, h: 1, label: "crop_1" }];

  // Estimate paper background using 80th percentile brightness
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i++) hist[data[i]]++;
  let acc = 0;
  const p80Target = Math.floor(data.length * 0.8);
  let bgLevel = 240;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= p80Target) {
      bgLevel = v;
      break;
    }
  }
  const threshold = Math.max(20, bgLevel - 28);

  // Foreground mask + 3px dilation so nearby strokes inside one sketch stay connected
  const rawMask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (data[i] < threshold) rawMask[i] = 1;
  }

  const radius = Math.max(2, Math.round(Math.min(W, H) * 0.015));
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!rawMask[y * W + x]) continue;
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(H - 1, y + radius);
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(W - 1, x + radius);
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          mask[yy * W + xx] = 1;
        }
      }
    }
  }

  // BFS connected components
  const visited = new Uint8Array(W * H);
  const rawBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];
  const totalArea = W * H;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const start = y * W + x;
      if (!mask[start] || visited[start]) continue;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      const queue = [start];
      visited[start] = 1;

      while (queue.length > 0) {
        const idx = queue.pop()!;
        const cx = idx % W;
        const cy = (idx - cx) / W;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const neighbors = [
          cx > 0 ? idx - 1 : -1,
          cx + 1 < W ? idx + 1 : -1,
          cy > 0 ? idx - W : -1,
          cy + 1 < H ? idx + W : -1,
        ];
        for (const n of neighbors) {
          if (n >= 0 && mask[n] && !visited[n]) {
            visited[n] = 1;
            queue.push(n);
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if ((bw * bh) / totalArea >= minAreaPct) {
        rawBoxes.push({ minX, minY, maxX, maxY });
      }
    }
  }

  if (rawBoxes.length === 0) {
    return [{ x: 0, y: 0, w: 1, h: 1, label: "crop_1" }];
  }

  // Sort reading order: rows (bucketed by 15% height) then left-to-right
  rawBoxes.sort((a, b) => {
    const rowDiff = Math.floor(a.minY / (H * 0.15)) - Math.floor(b.minY / (H * 0.15));
    return rowDiff !== 0 ? rowDiff : a.minX - b.minX;
  });

  return rawBoxes.map((b, i) => {
    const x0 = Math.max(0, b.minX / W - paddingPct);
    const y0 = Math.max(0, b.minY / H - paddingPct);
    const x1 = Math.min(1, (b.maxX + 1) / W + paddingPct);
    const y1 = Math.min(1, (b.maxY + 1) / H + paddingPct);
    return {
      x: Math.round(x0 * 1000) / 1000,
      y: Math.round(y0 * 1000) / 1000,
      w: Math.round((x1 - x0) * 1000) / 1000,
      h: Math.round((y1 - y0) * 1000) / 1000,
      label: `crop_${String(i + 1).padStart(2, "0")}`,
    };
  });
}

function sanitizeLabel(label: string): string {
  return label.replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "crop";
}

export async function cropSplitImage(inputPath: string, opts: CropSplitOptions): Promise<CropOutput[]> {
  const absInput = path.resolve(inputPath);
  const outDir = path.resolve(opts.outputDir);
  await fs.mkdir(outDir, { recursive: true });

  const rawBuf = await fs.readFile(absInput);
  // Pre-orient once so coordinate space matches what the Agent / viewer sees
  let orientedPipeline = sharp(rawBuf).rotate();
  if (opts.rotate && opts.rotate % 360 !== 0) {
    orientedPipeline = orientedPipeline.rotate(opts.rotate);
  }
  const orientedBuf = await orientedPipeline.toBuffer();
  const meta = await sharp(orientedBuf).metadata();
  const imgW = meta.width ?? 0;
  const imgH = meta.height ?? 0;
  if (!imgW || !imgH) {
    throw new Error(`Unable to read raster dimensions of ${absInput}`);
  }

  let boxes: NormalizedBox[];
  if (opts.boxes && opts.boxes.length > 0) {
    boxes = opts.boxes;
  } else if (opts.autoDetect) {
    boxes = await detectSketchBoxes(orientedBuf, { paddingPct: opts.paddingPct });
  } else {
    boxes = [{ x: 0, y: 0, w: 1, h: 1, label: "processed" }];
  }

  const stem = sanitizeLabel(path.basename(absInput, path.extname(absInput)));
  const format = opts.format ?? "webp";
  const results: CropOutput[] = [];

  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const x = Math.min(0.99, Math.max(0, b.x));
    const y = Math.min(0.99, Math.max(0, b.y));
    const w = Math.min(1 - x, Math.max(0.01, b.w));
    const h = Math.min(1 - y, Math.max(0.01, b.h));

    const left = Math.min(imgW - 1, Math.max(0, Math.round(x * imgW)));
    const top = Math.min(imgH - 1, Math.max(0, Math.round(y * imgH)));
    const width = Math.min(imgW - left, Math.max(1, Math.round(w * imgW)));
    const height = Math.min(imgH - top, Math.max(1, Math.round(h * imgH)));

    let pipe = sharp(orientedBuf).extract({ left, top, width, height });

    if (opts.enhanceSketch) {
      pipe = pipe.greyscale().normalise().linear(1.22, -20).sharpen();
    }

    let workBuf = await pipe.png().toBuffer();

    if (opts.trim) {
      try {
        const trimmed = await sharp(workBuf).trim({ threshold: 18 }).toBuffer();
        const tMeta = await sharp(trimmed).metadata();
        if ((tMeta.width ?? 0) >= 8 && (tMeta.height ?? 0) >= 8) {
          workBuf = trimmed;
        }
      } catch {
        // Ignore trim failure on uniform regions
      }
    }

    const encoded =
      format === "png"
        ? await sharp(workBuf).png({ compressionLevel: 9 }).toBuffer()
        : await sharp(workBuf).webp({ quality: 88 }).toBuffer();

    const outMeta = await sharp(encoded).metadata();
    const label = sanitizeLabel(b.label || `crop_${String(i + 1).padStart(2, "0")}`);
    const outPath = path.join(outDir, `${stem}_${label}.${format}`);
    await fs.writeFile(outPath, encoded);

    results.push({
      path: outPath,
      label,
      box: { x, y, w, h, label },
      width: outMeta.width ?? width,
      height: outMeta.height ?? height,
      sizeBytes: encoded.byteLength,
      sha256: await sha256Buffer(encoded),
    });
  }

  return results;
}

export async function prepareForUpload(
  filePath: string,
  opts: { keepOriginal?: boolean; maxEdge?: number; webpQuality?: number } = {},
): Promise<PreparedUpload> {
  const absPath = path.resolve(filePath);
  const ext = path.extname(absPath).toLowerCase();
  const origMime = EXT_TO_MIME[ext];
  if (!origMime) {
    throw new Error(`Unsupported file format: ${ext}`);
  }

  const rawBuf = await fs.readFile(absPath);
  const contentHash = await sha256Buffer(rawBuf);
  const baseName = path.basename(absPath, ext);

  if (origMime === "image/svg+xml") {
    let width = 0;
    let height = 0;
    try {
      const m = await sharp(rawBuf).metadata();
      width = m.width ?? 0;
      height = m.height ?? 0;
    } catch {
      // ok
    }
    return {
      mainBuffer: rawBuf,
      mainMime: origMime,
      mainFileName: path.basename(absPath),
      thumbBuffer: null,
      thumbMime: null,
      width,
      height,
      contentHash,
      originalSizeBytes: rawBuf.byteLength,
      uploadSizeBytes: rawBuf.byteLength,
    };
  }

  const oriented = await sharp(rawBuf).rotate().toBuffer();
  const meta = await sharp(oriented).metadata();
  let width = meta.width ?? 0;
  let height = meta.height ?? 0;
  let mainBuffer: Buffer = rawBuf;
  let mainMime = origMime;
  let mainFileName = path.basename(absPath);

  const maxEdge = opts.maxEdge ?? 3840;
  const webpQuality = opts.webpQuality ?? 86;
  const shouldConvert =
    !opts.keepOriginal &&
    (origMime === "image/png" || origMime === "image/jpeg") &&
    (rawBuf.byteLength > 500 * 1024 || Math.max(width, height) > maxEdge);

  if (shouldConvert) {
    let pipe = sharp(oriented);
    if (Math.max(width, height) > maxEdge) {
      pipe = pipe.resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true });
    }
    const webpBuf = await pipe.webp({ quality: webpQuality }).toBuffer();
    if (webpBuf.byteLength < rawBuf.byteLength) {
      const wMeta = await sharp(webpBuf).metadata();
      mainBuffer = webpBuf;
      mainMime = "image/webp";
      mainFileName = `${baseName}.webp`;
      width = wMeta.width ?? width;
      height = wMeta.height ?? height;
    }
  }

  let thumbBuffer: Buffer | null = null;
  let thumbMime: string | null = null;
  if (Math.max(width, height) > 840) {
    const tBuf = await sharp(oriented)
      .resize({ width: 800, height: 800, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    if (tBuf.byteLength < mainBuffer.byteLength) {
      thumbBuffer = tBuf;
      thumbMime = "image/webp";
    }
  }

  return {
    mainBuffer,
    mainMime,
    mainFileName,
    thumbBuffer,
    thumbMime,
    width,
    height,
    contentHash,
    originalSizeBytes: rawBuf.byteLength,
    uploadSizeBytes: mainBuffer.byteLength + (thumbBuffer?.byteLength ?? 0),
  };
}
