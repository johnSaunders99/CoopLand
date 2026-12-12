// Replaces the icon of a Windows executable with an .ico file, in place. resedit is plain JavaScript, so packing
// starts no extra program. Changing the file drops any digital signature it carried; the release is unsigned.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

async function setExeIcon(exePath, icoPath) {
    const R = await require('resedit/cjs').load();
    const exe = R.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
    const res = R.NtExecutableResource.from(exe);
    const groups = R.Resource.IconGroupEntry.fromEntries(res.entries);
    if (groups.length !== 1)
        throw new Error(`Expected one icon group in ${path.basename(exePath)}, found ${groups.length}`);
    const icons = R.Data.IconFile.from(fs.readFileSync(icoPath)).icons.map(i => i.data);
    R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groups[0].id, groups[0].lang, icons);
    res.outputResource(exe);
    fs.writeFileSync(exePath, Buffer.from(exe.generate()));
}

module.exports = { setExeIcon };
