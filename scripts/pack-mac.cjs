// npm run pack:mac builds first. Runs on macOS only and packs the Electron runtime that npm installed for this
// Mac's CPU, so an arm64 Mac makes the arm64 zip and an Intel Mac makes the x64 zip.
// The app is ad-hoc signed only: no Apple Developer ID and no notarization.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const root = fs.realpathSync(path.join(__dirname, '..'));
const pkg = require('../package.json');
const dist = path.join(root, 'node_modules/electron/dist');
const release = path.join(root, 'release');
const bundleId = 'io.github.johnsaunders99.coopland';
const check = (ok, message) => {
    if (!ok) throw new Error(message);
};
const run = (file, args) =>
    execFileSync(file, args, { stdio: ['ignore', 'pipe', 'inherit'] })
        .toString()
        .trim();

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
        process.platform === 'darwin' && /^\d+\.\d+\.\d+$/.test(pkg.version),
        'Expected macOS and a release version',
    );
    const arch = { arm64: 'arm64', x64: 'x64' }[process.arch];
    check(arch, `Unsupported CPU: ${process.arch}`);
    const source = path.join(dist, 'Electron.app'),
        binary = path.join(source, 'Contents/MacOS/Electron');
    // lipo prints the slices of the runtime; a universal or wrong-CPU download stops the pack.
    check(
        run('/usr/bin/lipo', ['-archs', binary]) === { arm64: 'arm64', x64: 'x86_64' }[arch],
        `Expected an ${arch} Electron runtime`,
    );
    const output = path.join(root, 'out');
    validateOutput(output);
    for (const file of [pkg.main, 'out/preload/index.js', 'out/renderer/index.html'])
        fs.accessSync(path.join(root, file));
    const base = `CoopLand-${pkg.version}-mac-${arch}`;
    const folder = path.join(release, base),
        zip = folder + '.zip',
        app = path.join(folder, 'CoopLand.app');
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
    fs.mkdirSync(folder);
    // ditto keeps the framework symlinks, permissions and extended attributes a copy would lose.
    run('/usr/bin/ditto', [source, app]);
    fs.rmSync(path.join(app, 'Contents/Resources/default_app.asar'), { force: true });
    fs.renameSync(path.join(app, 'Contents/MacOS/Electron'), path.join(app, 'Contents/MacOS/CoopLand'));
    const plist = path.join(app, 'Contents/Info.plist');
    for (const [key, value] of [
        ['CFBundleName', 'CoopLand'],
        ['CFBundleDisplayName', 'CoopLand'],
        ['CFBundleExecutable', 'CoopLand'],
        ['CFBundleIdentifier', bundleId],
        ['CFBundleShortVersionString', pkg.version],
        ['CFBundleVersion', pkg.version],
    ])
        run('/usr/bin/plutil', ['-replace', key, '-string', value, plist]);
    // The bundle's Info.plist names electron.icns as its icon, so CoopLand's icon replaces that file.
    fs.copyFileSync(path.join(root, 'build/icon.icns'), path.join(app, 'Contents/Resources/electron.icns'));
    const resources = path.join(app, 'Contents/Resources/app');
    fs.mkdirSync(resources);
    fs.cpSync(output, path.join(resources, 'out'), { recursive: true });
    const { name, productName, version, description, main, license } = pkg;
    fs.writeFileSync(
        path.join(resources, 'package.json'),
        JSON.stringify({ name, productName, version, description, main, license }, null, 2) + '\n',
    );
    fs.copyFileSync(path.join(dist, 'LICENSE'), path.join(folder, 'LICENSE.electron.txt'));
    fs.copyFileSync(path.join(dist, 'LICENSES.chromium.html'), path.join(folder, 'LICENSES.chromium.html'));
    fs.copyFileSync(path.join(root, 'LICENSE'), path.join(folder, 'LICENSE'));
    fs.copyFileSync(path.join(root, 'THIRD-PARTY-NOTICES.txt'), path.join(folder, 'THIRD-PARTY-NOTICES.txt'));
    fs.copyFileSync(
        path.join(root, 'src/renderer/assets/island/CREDITS.md'),
        path.join(folder, 'CREDITS.md'),
    );
    const cpu = arch === 'arm64' ? 'Apple silicon (arm64)' : 'Intel (x64)';
    fs.writeFileSync(
        path.join(folder, 'README.txt'),
        [
            `CoopLand ${pkg.version} | macOS ${cpu} | preview`,
            '',
            'Needs macOS 12 or later. This build is tested on GitHub macOS runners, not yet on a real Mac.',
            'Move CoopLand.app to Applications if you like, then open it.',
            'This build uses an ad hoc signature, not an Apple Developer ID. It is not notarized.',
            'macOS may block the first launch. See https://support.apple.com/102445 for more information.',
            'CoopLand stores your data in ~/Library/Application Support/CoopLand.',
            'Verify the official ZIP and its SHA-256 before deciding whether to run it.',
            'The MIT license covers the code. Art has separate terms, including noncommercial licenses. See CREDITS.md.',
            '',
            `macOS ${cpu} 預覽版，需要 macOS 12 以上。目前只在 GitHub 的 macOS 測試機上跑過，還沒在實體 Mac 上測。`,
            '可以先把 CoopLand.app 移到「應用程式」再開啟。',
            '本版只有臨時簽章，沒有 Apple 開發者 ID 簽章，也未經公證。',
            'macOS 可能會阻擋首次開啟。詳見 Apple 支援：https://support.apple.com/zh-tw/102445。',
            '資料預設存在 ~/Library/Application Support/CoopLand。',
            '請先比對官方 ZIP 的 SHA-256，再決定是否執行。',
            '程式碼採 MIT 授權。美術素材另有授權條款，部分僅限非商業用途，詳見 CREDITS.md。',
            '',
        ].join('\n'),
    );
    // Editing the bundle broke Electron's own signature. Apple silicon refuses unsigned code, so sign ad hoc.
    run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app]);
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', folder, zip]);
    const hash = createHash('sha256');
    await pipeline(fs.createReadStream(zip), hash);
    console.log(`${zip}\n${fs.statSync(zip).size} bytes\nSHA-256: ${hash.digest('hex')}`);
}
pack().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
