// Release workflow only: node scripts/release-notes.cjs <notes.md> <zip>...
// Fills both language blocks of the notes with every zip's size and SHA-256 and writes SHA256SUMS.txt beside the
// zips. The committed notes keep their placeholder text; only the copy that is published is rewritten.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const check = (ok, message) => {
    if (!ok) throw new Error(message);
};
const [notes, ...zips] = process.argv.slice(2);
check(notes && zips.length, 'Usage: release-notes.cjs <notes.md> <zip>...');
const metadata = /<!-- archive:start -->[\s\S]*?<!-- archive:end -->/g;
const text = fs.readFileSync(notes, 'utf8');
check((text.match(metadata) || []).length === 2, 'Missing bilingual archive metadata blocks');
const files = zips
    .map(zip => {
        const name = path.basename(zip);
        check(
            /^CoopLand-\d+\.\d+\.\d+-(?:win-x64|mac-arm64|mac-x64)\.zip$/.test(name),
            `Unexpected release file: ${name}`,
        );
        return {
            name,
            size: fs.statSync(zip).size,
            sha: createHash('sha256').update(fs.readFileSync(zip)).digest('hex'),
        };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
check(new Set(files.map(f => f.name)).size === files.length, 'Duplicate release file');
const lines = [
    f => `- \`${f.name}\`: ${f.size} bytes  \n  SHA-256: \`${f.sha}\``,
    f => `- \`${f.name}\`：${f.size} 位元組  \n  SHA-256：\`${f.sha}\``,
];
let block = 0;
const out = text.replace(
    metadata,
    () => `<!-- archive:start -->\n${files.map(lines[block++]).join('\n')}\n<!-- archive:end -->`,
);
for (const f of files)
    check(out.split(f.sha).length - 1 === 2, `SHA-256 of ${f.name} must appear once per language`);
fs.writeFileSync(notes, out);
fs.writeFileSync(
    path.join(path.dirname(zips[0]), 'SHA256SUMS.txt'),
    files.map(f => `${f.sha}  ${f.name}\n`).join(''),
);
for (const f of files) console.log(`${f.sha}  ${f.name}  ${f.size}`);
