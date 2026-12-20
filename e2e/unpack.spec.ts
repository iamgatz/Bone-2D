import { expect, test } from '@playwright/test';

type AssetsModule = typeof import('../src/store/assets');

const skeleton = {
  skeleton: { spine: '4.3.0' },
  bones: [{ name: 'root' }],
  slots: [{ name: 'body', bone: 'root', attachment: 'cloth' }],
  skins: [
    {
      name: 'default',
      attachments: {
        body: {
          cloth: {
            type: 'mesh',
            width: 20,
            height: 20,
            uvs: [0, 0, 1, 0, 0, 1],
            triangles: [0, 1, 2],
            vertices: [0, 0, 20, 0, 0, 20],
            hull: 3,
          },
        },
      },
    },
  ],
};

for (const mode of ['import', 'unpack mesh', 'unpack rectangle'] as const) {
  test(`${mode}: the file picker restores rotation 180 and applies mesh cuts when a skeleton is selected`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem('bone2d.lang', 'en');
    });
    await page.goto('/');
    const encoded = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 20;
      const context = canvas.getContext('2d')!;
      const image = context.createImageData(20, 20);
      for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) image.data.set([x * 8, y * 8, 32, 255], (y * 20 + x) * 4);
      context.putImageData(image, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const files = [
      { name: 'page.png', mimeType: 'image/png', buffer: Buffer.from(encoded, 'base64') },
      { name: 'page.atlas', mimeType: 'text/plain', buffer: Buffer.from('page.png\nsize:20,20\ncloth\nbounds:0,0,20,20\nrotate:180\n') },
    ];
    if (mode !== 'unpack rectangle')
      files.push({ name: 'cloth.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(skeleton)) });
    if (mode !== 'import') {
      await page.getByRole('button', { name: /New project.*An empty skeleton/ }).click();
      await page.getByRole('button', { name: 'File', exact: true }).click();
    }
    const chooser = page.waitForEvent('filechooser');
    if (mode === 'import') await page.getByRole('button', { name: /Import from Spine or DragonBones/ }).click();
    else await page.getByRole('menuitem', { name: 'Unpack an atlas into pictures…', exact: true }).click();
    await (await chooser).setFiles(files);
    const read = () =>
      page.evaluate(async (url) => {
        const { assets } = (await import(url)) as AssetsModule;
        const image = assets.get('cloth');
        if (!image) return null;
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(image.bitmap, 0, 0);
        return {
          size: [image.width, image.height],
          inside: [...context.getImageData(2, 3, 1, 1).data],
          outside: [...context.getImageData(18, 18, 1, 1).data],
        };
      }, '/src/store/assets.ts');
    await expect
      .poll(read)
      .toEqual({ size: [20, 20], inside: [136, 128, 32, 255], outside: mode === 'unpack rectangle' ? [8, 8, 32, 255] : [0, 0, 0, 0] });
    expect(errors).toEqual([]);
  });
}
