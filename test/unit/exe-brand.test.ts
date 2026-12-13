import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const electron = path.resolve('node_modules/electron/dist/electron.exe');

// Only where Electron's Windows build is installed (the Windows checkout and Windows CI).
test.skipIf(!fs.existsSync(electron))(
    'packing gives the exe CoopLand name, version and icon instead of Electron',
    async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coop-exe-'));
        try {
            const exe = path.join(dir, 'CoopLand.exe');
            fs.copyFileSync(electron, exe);
            const { brandExe } = require('../../scripts/exe-icon.cjs');
            await brandExe(exe, path.resolve('build/icon.ico'), {
                name: 'CoopLand',
                version: '1.4.0',
                description: 'A local desktop workspace.',
            });
            const R = await require('resedit/cjs').load();
            const res = R.NtExecutableResource.from(
                R.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true }),
            );
            const [info] = R.Resource.VersionInfo.fromEntries(res.entries);
            const [lang] = info.getAllLanguagesForStringValues();
            const values = info.getStringValues(lang);
            expect(values).toMatchObject({
                FileDescription: 'CoopLand',
                ProductName: 'CoopLand',
                OriginalFilename: 'CoopLand.exe',
                FileVersion: '1.4.0',
                ProductVersion: '1.4.0',
            });
            expect(values.CompanyName).toBeUndefined();
            expect(values.SquirrelAwareVersion).toBeUndefined();
            expect(JSON.stringify(values)).not.toMatch(/Electron|GitHub/);
            expect([info.fixedInfo.fileVersionMS, info.fixedInfo.fileVersionLS]).toEqual([(1 << 16) | 4, 0]);
            const icons = R.Data.IconFile.from(fs.readFileSync('build/icon.ico')).icons.length;
            const [group] = R.Resource.IconGroupEntry.fromEntries(res.entries);
            expect(group.icons).toHaveLength(icons);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    },
    60000,
);

test('a version that is not x.y.z is refused before the exe is touched', async () => {
    const { brandExe } = require('../../scripts/exe-icon.cjs');
    await expect(
        brandExe('missing.exe', 'missing.ico', { name: 'CoopLand', version: '1.4', description: '' }),
    ).rejects.toThrow(/1\.2\.3/);
});
