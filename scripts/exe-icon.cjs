// Gives a Windows executable CoopLand's icon and version text, in place: Task Manager, Explorer's Details tab and
// pinned shortcuts show these instead of Electron's. resedit is plain JavaScript, so packing starts no extra program.
// Changing the file drops any digital signature it carried; the release is unsigned.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Electron's own strings that would otherwise stay: its company, copyright and Squirrel installer marker.
const DROP = ['CompanyName', 'SquirrelAwareVersion'];

async function brandExe(
    exePath,
    icoPath,
    { name, version, description, copyrightYear = new Date().getFullYear() },
) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Expected a version like 1.2.3, got ${version}`);
    const R = await require('resedit/cjs').load();
    const exe = R.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
    const res = R.NtExecutableResource.from(exe);
    const groups = R.Resource.IconGroupEntry.fromEntries(res.entries);
    if (groups.length !== 1)
        throw new Error(`Expected one icon group in ${path.basename(exePath)}, found ${groups.length}`);
    const icons = R.Data.IconFile.from(fs.readFileSync(icoPath)).icons.map(i => i.data);
    R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groups[0].id, groups[0].lang, icons);
    const infos = R.Resource.VersionInfo.fromEntries(res.entries);
    if (infos.length !== 1)
        throw new Error(`Expected one version resource in ${path.basename(exePath)}, found ${infos.length}`);
    const info = infos[0],
        file = path.basename(exePath);
    info.setFileVersion(version + '.0');
    info.setProductVersion(version + '.0');
    for (const lang of info.getAllLanguagesForStringValues()) {
        for (const key of DROP) info.removeStringValue(lang, key, false);
        info.setStringValues(lang, {
            FileDescription: name,
            ProductName: name,
            InternalName: name,
            OriginalFilename: file,
            FileVersion: version,
            ProductVersion: version,
            LegalCopyright: `Copyright (c) ${copyrightYear} ${name} contributors. MIT License.`,
            Comments: description,
        });
    }
    info.outputToResourceEntries(res.entries);
    res.outputResource(exe);
    fs.writeFileSync(exePath, Buffer.from(exe.generate()));
}

module.exports = { brandExe };
