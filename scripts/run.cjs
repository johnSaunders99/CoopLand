// Configure project-local scratch paths before loading the tool (some cache os.tmpdir at import).
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const mode = process.argv[2];
const tools = {
    dev: ['electron-vite/bin/electron-vite.js', 'dev'],
    test: ['vitest/vitest.mjs', 'run'],
    e2e: ['playwright/cli.js', 'test'],
};
if (!Object.hasOwn(tools, mode)) throw Error('Unknown development command');
const scratch = path.join(root, '.cache', mode);
fs.mkdirSync(scratch, { recursive: true });
for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = scratch;
process.env.COOPLAND_DATA = scratch;
process.env.COOPLAND_FAKE = '1';
if (mode !== 'dev') process.env.COOPLAND_LANG ??= 'zh-TW';
process.env.CODEX_HOME = path.join(scratch, 'fake-codex');
process.env.CLAUDE_CONFIG_DIR = path.join(scratch, 'fake-claude');
process.env.PWTEST_CACHE_DIR = path.join(scratch, 'transform');
delete process.env.ELECTRON_RUN_AS_NODE;
const [file, command] = tools[mode];
const bin = path.join(root, 'node_modules', file);
if (!fs.existsSync(bin)) {
    console.error('尚未安裝專案相依套件，請先執行 npm install。');
    process.exit(1);
}
process.argv = [process.execPath, bin, command, ...process.argv.slice(3)];
import(pathToFileURL(bin).href);
