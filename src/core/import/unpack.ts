/**
 * Texture unpacker: the pictures an atlas holds, cut back out of its pages. Pure logic over straight RGBA pixels, so the editor (pixels from a canvas)
 * and the command line (pixels from a PNG) share it. A region that was trimmed gets its empty border back (the picture has its original size),
 * a turned region is turned back, and a page that is premultiplied can be put back to straight alpha.
 */
import { parseAtlas } from './atlas';
import type { ParsedRegion } from './atlas';
import type { MeshAttachment, SkeletonDoc } from '../model';
import { attachmentPictures } from '../sequence';

type MeshMask = Pick<MeshAttachment, 'uvs' | 'triangles'>;
/** null means that a region attachment also needs this picture's full rectangle. */
export type PictureMeshes = ReadonlyMap<string, readonly MeshMask[] | null>;

/** Union every use of a picture, including other skins, linked meshes and sequence frames. */
export function pictureMeshes(doc: SkeletonDoc): PictureMeshes {
  const result = new Map<string, MeshMask[] | null>();
  for (const skin of doc.skins)
    for (const attachments of Object.values(skin.attachments))
      for (const a of Object.values(attachments)) {
        if (a.type !== 'region' && a.type !== 'mesh') continue;
        for (const name of attachmentPictures(a)) {
          if (a.type === 'region') result.set(name, null);
          else if (result.get(name) !== null) {
            const list = result.get(name) ?? [];
            list.push(a);
            result.set(name, list);
          }
        }
      }
  return result;
}

export interface Picture {
  width: number;
  height: number;
  /** Straight RGBA, row by row. */
  data: Uint8ClampedArray;
}

/** One region cut out of a page, as a picture of its original size. */
export function cutRegion(page: Picture, r: ParsedRegion, meshes?: readonly MeshMask[] | null): Picture {
  const width = Math.max(1, r.originalWidth);
  const height = Math.max(1, r.originalHeight);
  const data = new Uint8ClampedArray(width * height * 4);
  // the offsets are measured from the bottom of the original picture
  const destX = r.offsetX;
  const destY = height - r.offsetY - r.height;
  for (let iy = 0; iy < r.height; iy++) {
    for (let ix = 0; ix < r.width; ix++) {
      // Map an upright region pixel back to the stored orientation on the page.
      const px =
        r.rotate === 90 ? r.x + iy : r.rotate === 270 ? r.x + (r.height - 1 - iy) : r.rotate === 180 ? r.x + (r.width - 1 - ix) : r.x + ix;
      const py =
        r.rotate === 90 ? r.y + (r.width - 1 - ix) : r.rotate === 270 ? r.y + ix : r.rotate === 180 ? r.y + (r.height - 1 - iy) : r.y + iy;
      const tx = destX + ix;
      const ty = destY + iy;
      if (px < 0 || py < 0 || px >= page.width || py >= page.height || tx < 0 || ty < 0 || tx >= width || ty >= height) continue;
      const from = (py * page.width + px) * 4;
      const to = (ty * width + tx) * 4;
      data[to] = page.data[from];
      data[to + 1] = page.data[from + 1];
      data[to + 2] = page.data[from + 2];
      data[to + 3] = page.data[from + 3];
    }
  }
  const picture = { width, height, data };
  if (meshes?.length) maskMeshes(picture, meshes);
  return picture;
}

/** UV triangles live in the restored, upright image, independent of bones, weights and deform keys. */
function maskMeshes(picture: Picture, meshes: readonly MeshMask[]): void {
  const { width, height, data } = picture;
  const covered = new Uint8Array(width * height);
  let triangles = 0;
  for (const mesh of meshes) {
    const { uvs, triangles: indices } = mesh;
    // A missing or invalid shape must never erase another attachment's picture.
    if (
      uvs.length < 6 ||
      uvs.length % 2 ||
      !indices.length ||
      indices.length % 3 ||
      uvs.some((v) => !Number.isFinite(v) || v < 0 || v > 1) ||
      indices.some((i) => !Number.isInteger(i) || i < 0 || i * 2 + 1 >= uvs.length)
    )
      return;
    let valid = false;
    for (let i = 0; i < indices.length; i += 3) {
      const ax = uvs[indices[i] * 2] * width;
      const ay = uvs[indices[i] * 2 + 1] * height;
      const bx = uvs[indices[i + 1] * 2] * width;
      const by = uvs[indices[i + 1] * 2 + 1] * height;
      const cx = uvs[indices[i + 2] * 2] * width;
      const cy = uvs[indices[i + 2] * 2 + 1] * height;
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-8) continue;
      valid = true;
      triangles++;
      const sign = Math.sign(area);
      const edges = [
        [ax, ay, bx - ax, by - ay],
        [bx, by, cx - bx, cy - by],
        [cx, cy, ax - cx, ay - cy],
      ];
      // Retain a one-texel margin for linear filtering and partially covered boundary pixels.
      const left = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 1));
      const right = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx) + 1));
      const top = Math.max(0, Math.floor(Math.min(ay, by, cy) - 1));
      const bottom = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy) + 1));
      for (let y = top; y <= bottom; y++)
        for (let x = left; x <= right; x++) {
          if (edges.every(([ex, ey, dx, dy]) => sign * (dx * (y + 0.5 - ey) - dy * (x + 0.5 - ex)) >= -(Math.abs(dx) + Math.abs(dy))))
            covered[y * width + x] = 1;
        }
    }
    if (!valid) return;
  }
  if (!triangles) return;
  for (let i = 0; i < covered.length; i++) if (!covered[i]) data.fill(0, i * 4, i * 4 + 4);
}

/** Premultiplied to straight alpha, in place (what an atlas with pma:true needs before its pictures are used on their own). */
export function unpremultiplyAlpha(rgba: Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0 || a === 255) continue;
    rgba[i] = Math.min(255, Math.round((rgba[i] * 255) / a));
    rgba[i + 1] = Math.min(255, Math.round((rgba[i + 1] * 255) / a));
    rgba[i + 2] = Math.min(255, Math.round((rgba[i + 2] * 255) / a));
  }
}

export interface Unpacked {
  name: string;
  picture: Picture;
}

/**
 * Every picture of an atlas. `readPage` gives the pixels of a page by its file name (null when the file is missing: its regions are listed in
 * `warnings` and skipped). Two regions with the same name keep the first.
 */
export function unpackAtlas(
  atlasText: string,
  readPage: (file: string) => Picture | null,
  opts: { unpremultiply?: boolean; meshes?: PictureMeshes } = {},
): { pictures: Unpacked[]; warnings: string[] } {
  const pictures: Unpacked[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const page of parseAtlas(atlasText)) {
    const pixels = readPage(page.file);
    if (!pixels) {
      warnings.push(`the page "${page.file}" was not found, its ${page.regions.length} regions are left out`);
      continue;
    }
    const straight = page.pma && opts.unpremultiply !== false ? { ...pixels, data: new Uint8ClampedArray(pixels.data) } : pixels;
    if (straight !== pixels) unpremultiplyAlpha(straight.data);
    for (const r of page.regions) {
      if (seen.has(r.name)) {
        warnings.push(`the name "${r.name}" is used twice, the first one is kept`);
        continue;
      }
      seen.add(r.name);
      pictures.push({ name: r.name, picture: cutRegion(straight, r, opts.meshes?.get(r.name)) });
    }
  }
  return { pictures, warnings };
}
