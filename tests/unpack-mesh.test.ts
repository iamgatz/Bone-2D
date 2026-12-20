import { describe, expect, it } from 'vitest';
import { parseAtlas } from '../src/core/import/atlas';
import { importSpineJson } from '../src/core/import/spineJson';
import { cutRegion, pictureMeshes, unpackAtlas } from '../src/core/import/unpack';
import type { Picture } from '../src/core/import/unpack';
import { loadOfficial } from './official';

const triangle = { uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2] };
const atlas = 'page.png\nsize:20,20\npma:true\ncloth\nbounds:0,0,20,20\n';
const pixels = (): Picture => ({ width: 20, height: 20, data: new Uint8ClampedArray(Array(400).fill([60, 40, 20, 128]).flat()) });
const pixel = (p: Picture, x: number, y: number) => [...p.data.slice((y * p.width + x) * 4, (y * p.width + x + 1) * 4)];
const mesh = (uvs = triangle.uvs) => ({
  type: 'mesh',
  uvs,
  triangles: triangle.triangles,
  vertices: [0, 0, 20, 0, 0, 20],
  width: 20,
  height: 20,
  hull: 3,
});

describe('mesh-aware atlas unpacking', () => {
  it('clears neighboring packed shapes while preserving source alpha, PMA conversion and a filtering margin', () => {
    const source = pixels();
    const copy = source.data.slice();
    const out = unpackAtlas(atlas, () => source, { meshes: new Map([['cloth', [triangle]]]) }).pictures[0].picture;
    expect(pixel(out, 2, 3)).toEqual([120, 80, 40, 128]);
    expect(pixel(out, 18, 18)).toEqual([0, 0, 0, 0]);
    expect(pixel(out, 10, 10)).toEqual([120, 80, 40, 128]);
    expect(source.data).toEqual(copy);
    expect([out.width, out.height]).toEqual([20, 20]);
  });

  it('uses the union of disconnected triangles, with either winding, rather than their bounding box or hull', () => {
    const masks = [
      { uvs: [0, 0, 0.3, 0, 0, 0.3], triangles: [0, 1, 2] },
      { uvs: [0.7, 1, 1, 1, 1, 0.7], triangles: [2, 1, 0] },
    ];
    const out = cutRegion(pixels(), parseAtlas(atlas)[0].regions[0], masks);
    expect(pixel(out, 1, 1)[3]).toBe(128);
    expect(pixel(out, 18, 18)[3]).toBe(128);
    expect(pixel(out, 10, 10)).toEqual([0, 0, 0, 0]);
  });

  it('keeps rectangles without skeleton data or when any mesh use has invalid geometry', () => {
    const r = parseAtlas(atlas)[0].regions[0];
    const source = pixels();
    for (const masks of [
      undefined,
      null,
      [],
      [{ uvs: [], triangles: [] }],
      [triangle, { uvs: triangle.uvs, triangles: [0, 1, 7] }],
      [{ uvs: [0, 0, 0.5, 0.5, 1, 1], triangles: [0, 1, 2] }],
    ]) {
      expect(cutRegion(source, r, masks).data).toEqual(source.data);
    }
  });

  it('collects all skins, linked meshes and sequence frames without changing the skeleton', () => {
    const { project } = importSpineJson({
      skeleton: { spine: '4.3.0' },
      bones: [{ name: 'root' }],
      slots: [{ name: 'slot', bone: 'root' }],
      skins: [
        {
          name: 'default',
          attachments: {
            slot: {
              base: { ...mesh(), path: 'cloth' },
              linked: { type: 'linkedmesh', parent: 'base', path: 'copy' },
              linkedOnly: { type: 'linkedmesh', parent: 'base', path: 'linkedCloth' },
              sequence: { ...mesh(), path: 'frame', sequence: { count: 2, start: 1, digits: 2 } },
              full: { path: 'full' },
              fullMesh: { ...mesh(), path: 'full' },
            },
          },
        },
        {
          name: 'other',
          attachments: {
            slot: {
              other: { ...mesh([1, 1, 0, 1, 1, 0]), path: 'cloth' },
              shared: { path: 'copy' },
            },
          },
        },
      ],
    });
    const before = structuredClone(project.skeleton);
    const plan = pictureMeshes(project.skeleton);
    expect(plan.get('cloth')).toHaveLength(2);
    expect(plan.get('linkedCloth')?.[0].uvs).toEqual(triangle.uvs);
    expect(plan.get('frame01')).toHaveLength(1);
    expect(plan.get('frame02')).toHaveLength(1);
    expect(plan.has('frame')).toBe(false);
    expect(plan.get('copy')).toBeNull();
    expect(plan.get('full')).toBeNull();
    expect(project.skeleton).toEqual(before);
  });

  for (const rotate of [0, 90, 180, 270]) {
    it(`matches the official runtime's UV mapping after restoring trim and rotation ${rotate}`, () => {
      const text = `page.png\nsize:32,32\ncloth\nbounds:3,5,16,12\noffsets:2,3,20,18\nrotate:${rotate}\n`;
      const json = {
        skeleton: { spine: '4.3.0' },
        bones: [{ name: 'root' }],
        slots: [{ name: 'slot', bone: 'root', attachment: 'cloth' }],
        skins: [{ name: 'default', attachments: { slot: { cloth: mesh([0.2, 0.3, 0.7, 0.3, 0.2, 0.7]) } } }],
      };
      const official = loadOfficial(json, text).defaultSkin.getAttachment(0, 'cloth').sequence.getUVs(0);
      const source: Picture = { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4) };
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) source.data.set([x, y, 17, 255], (y * 32 + x) * 4);
      const doc = importSpineJson(json).project.skeleton;
      const out = unpackAtlas(text, () => source, { meshes: pictureMeshes(doc) }).pictures[0].picture;
      // Barycenter of the official UV triangle, comfortably inside the trimmed rectangle.
      const u = (official[0] + official[2] + official[4]) / 3;
      const v = (official[1] + official[3] + official[5]) / 3;
      const x = Math.floor(((0.2 + 0.7 + 0.2) / 3) * 20);
      const y = Math.floor(((0.3 + 0.3 + 0.7) / 3) * 18);
      // Pick the corresponding texel center, avoiding fractional barycenter rounding on rotated axes.
      const du = ((x + 0.5) / 20 - (0.2 + 0.7 + 0.2) / 3) / 0.5;
      const dv = ((y + 0.5) / 18 - (0.3 + 0.3 + 0.7) / 3) / 0.4;
      const px = Math.floor((u + du * (official[2] - official[0]) + dv * (official[4] - official[0])) * 32);
      const py = Math.floor((v + du * (official[3] - official[1]) + dv * (official[5] - official[1])) * 32);
      expect(pixel(out, x, y)).toEqual(pixel(source, px, py));
      expect(pixel(out, 17, 13)).toEqual([0, 0, 0, 0]);
    });
  }
});
