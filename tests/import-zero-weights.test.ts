import { describe, expect, it } from 'vitest';
import { exportSpineJson } from '../src/core/export/spineJson';
import { importSpineJson } from '../src/core/import/spineJson';
import { deformLength } from '../src/core/mesh';
import type { Project } from '../src/core/model';
import { repairProject, validateProject } from '../src/core/validate';
import { parityMismatch } from './fuzzkit';

/** Zero-weight entries before and after live entries still occupy pairs in Spine's deform array. */
function source(normalize = false) {
  const meshValues = [100, 200, 2, 4, 6, 8, 10, 12, 14, 16, 300, 400];
  const pathVertices = Array.from({ length: 6 }, (_, i) =>
    i === 2 ? [2, 0, i * 10, 0, 0, 1, i * 10 - 10, 0, 1] : [1, 0, i * 10, 0, 1],
  ).flat();
  return {
    skeleton: { spine: '4.3.0' },
    bones: [{ name: 'root' }, { name: 'b', parent: 'root', x: 10 }, { name: 'c', parent: 'root', x: 20 }],
    slots: [{ name: 'body', bone: 'root', attachment: 'cloth' }],
    skins: [
      {
        name: 'default',
        attachments: {
          body: {
            cloth: {
              type: 'mesh',
              width: 32,
              height: 32,
              uvs: [0, 1, 1, 1, 0, 0],
              triangles: [0, 1, 2],
              hull: 3,
              vertices: [
                3,
                0,
                0,
                0,
                0,
                1,
                -10,
                0,
                normalize ? 0.9645 : 0.96451,
                2,
                -20,
                0,
                0.03549,
                1,
                0,
                20,
                0,
                1,
                2,
                1,
                -10,
                20,
                1,
                2,
                -20,
                20,
                0,
              ],
            },
            route: { type: 'path', vertexCount: 6, vertices: pathVertices, lengths: [30] },
          },
        },
      },
    ],
    animations: {
      action: {
        attachments: {
          default: {
            body: {
              cloth: { deform: [{ vertices: meshValues }, { time: 1, vertices: meshValues.map((v) => v * 2) }] },
              route: { deform: [{ vertices: Array.from({ length: 14 }, (_, i) => i + 1) }] },
            },
          },
        },
      },
    },
  };
}

function targets(project: Project) {
  const doc = project.skeleton;
  const skin = doc.skins[0];
  const slot = doc.slots[0];
  const mesh = skin.attachments[slot.id].cloth;
  const route = skin.attachments[slot.id].route;
  if (mesh.type !== 'mesh' || route.type !== 'path') throw new Error('expected the imported mesh and path');
  return { doc, skin, slot, mesh, route };
}

describe('repair of imported zero-weight influences', () => {
  for (const normalize of [false, true]) {
    it(`keeps mesh and path deform pairs${normalize ? ' while normalizing positive weights' : ''}`, () => {
      const { project, warnings } = importSpineJson(source(normalize));
      expect(warnings).toEqual([]);
      const { doc, mesh, route } = targets(project);
      const before = structuredClone(doc.animations[0].deform);

      const notes = repairProject(project);

      expect(mesh.weights!.map((list) => list.length)).toEqual([3, 1, 2]);
      expect(mesh.weights![0].map((inf) => inf[3])).toEqual([
        0,
        (normalize ? 0.9645 : 0.96451) / (normalize ? 0.99999 : 1),
        0.03549 / (normalize ? 0.99999 : 1),
      ]);
      expect(mesh.weights![2][1][3]).toBe(0);
      expect(route.weights![2].map((inf) => inf[3])).toEqual([0, 1]);
      const hasBone = (id: string) => doc.bones.some((bone) => bone.id === id);
      expect(deformLength(mesh, hasBone)).toBe(12);
      expect(deformLength(route, hasBone)).toBe(14);
      expect(doc.animations[0].deform).toEqual(before);
      expect(notes.some((note) => note.includes('deform'))).toBe(false);
      expect(notes).toHaveLength(normalize ? 1 : 0);
      expect(validateProject(project)).toEqual([]);
    });
  }

  it('keeps the deform data through export and reimport, with poses matching the official runtime', () => {
    const { project } = importSpineJson(source());
    repairProject(project);
    const { doc, skin, slot } = targets(project);
    const before = structuredClone(doc.animations[0].deform[skin.id][slot.id]);
    const { project: again } = importSpineJson(exportSpineJson(doc));
    expect(repairProject(again)).toEqual([]);
    const target = targets(again);
    expect(target.doc.animations[0].deform[target.skin.id][target.slot.id]).toEqual(before);
    expect(parityMismatch(project)).toBeNull();
    expect(parityMismatch(again)).toBeNull();
  });

  it('still repairs a vertex whose weights are all zero without creating NaN', () => {
    const { project } = importSpineJson(source());
    const { doc, mesh } = targets(project);
    for (const inf of mesh.weights![0]) inf[3] = 0;

    expect(repairProject(project)).toContain('mesh "cloth": vertex 0 had no influences');

    expect(mesh.weights![0]).toEqual([[doc.bones[0].id, 0, 0, 1]]);
    expect(validateProject(project)).toEqual([]);
  });
});
