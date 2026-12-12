// Exit codes for the launcher: 0 current, 1 needs work, 2 inspection failed.
const fs = require('node:fs');
const path = require('node:path');
function timestamp(file) {
    return fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
}
function* files(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* files(file);
        else if (entry.isFile()) yield file;
    }
}
function needsBuild(root) {
    const outputs = ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html'].map(f =>
        timestamp(path.join(root, f)),
    );
    if (outputs.includes(undefined)) return true;
    const oldest = Math.min(...outputs);
    for (const file of ['package.json', 'electron.vite.config.ts', 'tsconfig.json']
        .map(f => path.join(root, f))
        .concat([...files(path.join(root, 'src'))])) {
        if (fs.statSync(file).mtimeMs > oldest) return true;
    }
    return false;
}
function needsInstall(root) {
    if (!fs.existsSync(path.join(root, 'node_modules/electron/dist/electron.exe'))) return true;
    const packages = name => {
        try {
            const entries = JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')).packages;
            return entries && typeof entries === 'object' && !Array.isArray(entries) ? entries : null;
        } catch {
            return null;
        }
    };
    const expected = packages('package-lock.json'),
        installed = packages('node_modules/.package-lock.json');
    if (!expected || !installed) return true; // Cannot verify: ask before changing anything.
    // The empty key describes the project itself, not an installed dependency.
    for (const [name, wanted] of Object.entries(expected)) {
        if (!name) continue;
        const actual = installed[name];
        if (!actual && wanted?.optional) continue;
        if (!actual || !wanted || actual.version !== wanted.version || actual.integrity !== wanted.integrity)
            return true;
    }
    return Object.keys(installed).some(name => name && !Object.hasOwn(expected, name));
}
module.exports = { needsBuild, needsInstall };
if (require.main === module) {
    try {
        if (process.argv[2] === 'explain-deps') {
            console.log('目前的安裝紀錄與鎖檔不符，或無法確認。');
            console.log('按 Y 重新安裝（會先刪除 node_modules）；按 N 用現有版本啟動。');
            return;
        }
        const check = { build: needsBuild, deps: needsInstall }[process.argv[2]];
        process.exitCode = check(path.resolve(__dirname, '..')) ? 1 : 0;
    } catch (err) {
        console.error(err.message);
        process.exitCode = 2;
    }
}
