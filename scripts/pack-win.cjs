// npm run pack:win builds first. Assemble only the installed runtime and compiled app.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { brandExe } = require('./exe-icon.cjs');
const root = fs.realpathSync(path.join(__dirname, '..'));
const pkg = require('../package.json');
const dist = path.join(root, 'node_modules/electron/dist');
const release = path.join(root, 'release');
const locales = ['de', 'en-GB', 'en-US', 'es', 'es-419', 'fr', 'ja', 'ko', 'zh-CN', 'zh-TW'].map(
    s => s + '.pak',
);
const notes = path.join(root, `docs/release-${pkg.version}.md`);
const check = (ok, message) => {
    if (!ok) throw new Error(message);
};

function validateOutput(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        check(
            !e.isSymbolicLink() &&
                !/^(test|tests|fixtures|samples|cli-samples|\.cache|src|node_modules)$/i.test(e.name),
            `Unexpected build entry: ${e.name}`,
        );
        if (e.isDirectory()) validateOutput(path.join(dir, e.name));
        else check(e.isFile() && !/\.(map|tsx?|jsonl)$/i.test(e.name), `Unexpected build file: ${e.name}`);
    }
}

async function pack() {
    check(
        process.platform === 'win32' && /^\d+\.\d+\.\d+$/.test(pkg.version),
        'Expected Windows and a release version',
    );
    const base = `CoopLand-${pkg.version}-win-x64`;
    const folder = path.join(release, base),
        zip = folder + '.zip';
    const pe = fs.openSync(path.join(dist, 'electron.exe'), 'r');
    try {
        const buf = Buffer.alloc(6);
        check(fs.readSync(pe, buf, 0, 4, 0x3c) === 4, 'Missing PE header offset');
        const offset = buf.readUInt32LE();
        check(
            fs.readSync(pe, buf, 0, 6, offset) === 6 &&
                buf.readUInt32LE() === 0x4550 &&
                buf.readUInt16LE(4) === 0x8664,
            'Expected an x64 Electron runtime',
        );
    } finally {
        fs.closeSync(pe);
    }
    const output = path.join(root, 'out');
    validateOutput(output);
    for (const file of [pkg.main, 'out/preload/index.js', 'out/renderer/index.html'])
        fs.accessSync(path.join(root, file));
    for (const file of locales) fs.accessSync(path.join(dist, 'locales', file));
    const text = fs.readFileSync(notes, 'utf8');
    const metadata = /<!-- archive:start -->[\s\S]*?<!-- archive:end -->/g;
    check((text.match(metadata) || []).length === 2, 'Missing bilingual archive metadata blocks');
    fs.mkdirSync(release, { recursive: true });
    check(fs.realpathSync(release) === release, 'Refusing redirected release directory');
    // Remove only these two generated artifacts, never siblings or link targets.
    for (const file of [folder, zip]) {
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!stat) continue;
        check(
            !stat.isSymbolicLink() && fs.realpathSync(file) === file && path.dirname(file) === release,
            'Unsafe cleanup target',
        );
        fs.rmSync(file, { recursive: file === folder, force: true });
    }
    fs.cpSync(dist, folder, {
        recursive: true,
        filter(file) {
            // Node 18 cpSync on Windows passes \\?\-prefixed paths to the filter.
            const rel = path
                .relative(dist, file.replace(/^\\\\\?\\/, ''))
                .split(path.sep)
                .join('/');
            return (
                rel !== 'resources/default_app.asar' &&
                (!rel.startsWith('locales/') || locales.includes(path.basename(file)))
            );
        },
    });
    fs.renameSync(path.join(folder, 'electron.exe'), path.join(folder, 'CoopLand.exe'));
    await brandExe(path.join(folder, 'CoopLand.exe'), path.join(root, 'build/icon.ico'), {
        name: pkg.productName,
        version: pkg.version,
        description: pkg.description,
    });
    fs.renameSync(path.join(folder, 'LICENSE'), path.join(folder, 'LICENSE.electron.txt'));
    fs.copyFileSync(path.join(root, 'LICENSE'), path.join(folder, 'LICENSE'));
    fs.copyFileSync(path.join(root, 'THIRD-PARTY-NOTICES.txt'), path.join(folder, 'THIRD-PARTY-NOTICES.txt'));
    fs.copyFileSync(
        path.join(root, 'src/renderer/assets/island/CREDITS.md'),
        path.join(folder, 'CREDITS.md'),
    );
    const app = path.join(folder, 'resources/app');
    fs.mkdirSync(app);
    fs.cpSync(output, path.join(app, 'out'), { recursive: true });
    const { name, productName, version, description, main, license } = pkg;
    fs.writeFileSync(
        path.join(app, 'package.json'),
        JSON.stringify({ name, productName, version, description, main, license }, null, 2) + '\n',
    );
    fs.writeFileSync(
        path.join(folder, 'README.txt'),
        [
            `CoopLand ${pkg.version} | Windows x64`,
            '',
            'Extract the entire ZIP to one folder and open CoopLand.exe. Keep its neighboring files together.',
            'CoopLand stores your data in %APPDATA%\\CoopLand, not beside the executable.',
            'This release is unsigned. Windows SmartScreen may warn on first launch.',
            'Verify the official ZIP and its SHA-256 before deciding whether to run it.',
            'The MIT license covers the code. Art has separate terms, including noncommercial licenses. See CREDITS.md.',
            '',
            '請完整解壓縮，再開啟 CoopLand.exe；不要把執行檔單獨移出資料夾。',
            '資料預設存在 %APPDATA%\\CoopLand。程式未簽章，首次開啟可能出現 SmartScreen 提醒。',
            '請先比對官方 ZIP 的 SHA-256，再決定是否執行。',
            '程式碼採 MIT 授權。美術素材另有授權條款，部分僅限非商業用途，詳見 CREDITS.md。',
            '',
        ].join('\r\n'),
    );
    execFileSync(
        'powershell.exe',
        [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            // Node can pass a PowerShell 7 module path to Windows PowerShell 5.1.
            // Load the archive module shipped with this child process, not the parent's.
            "$ErrorActionPreference='Stop'; $env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules'); " +
                'Compress-Archive -LiteralPath $env:COOPLAND_PACK_DIR -DestinationPath $env:COOPLAND_PACK_ZIP -CompressionLevel Optimal',
        ],
        {
            stdio: 'inherit',
            windowsHide: true,
            env: { ...process.env, COOPLAND_PACK_DIR: folder, COOPLAND_PACK_ZIP: zip },
        },
    );
    const hash = createHash('sha256');
    await pipeline(fs.createReadStream(zip), hash);
    const digest = hash.digest('hex'),
        size = fs.statSync(zip).size;
    let block = 0;
    fs.writeFileSync(
        notes,
        text.replace(
            metadata,
            () =>
                `<!-- archive:start -->\n${block++ ? `大小：${size} 位元組` : `Size: ${size} bytes`}  \nSHA-256: \`${digest}\`\n<!-- archive:end -->`,
        ),
    );
    console.log(`${zip}\n${size} bytes\nSHA-256: ${digest}`);
}
pack().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
