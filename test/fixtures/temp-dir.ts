import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as waitForChildren } from 'node:timers/promises';
import { afterAll } from 'vitest';
const testRoot = path.resolve('.cache/test'),
    cases = new Set<string>(),
    suite = new Set<string>();
export function tempDir(prefix: string, lifetime: 'case' | 'suite' = 'case') {
    if (path.dirname(path.resolve(prefix)) !== testRoot) throw Error('Expected a project-local test prefix');
    fs.mkdirSync(testRoot, { recursive: true });
    const dir = fs.mkdtempSync(prefix);
    (lifetime === 'case' ? cases : suite).add(dir);
    return dir;
}
function cleanup(dirs: Set<string>) {
    for (const dir of dirs) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            /* Windows may still hold a file. */
        }
    }
    dirs.clear();
}
// Suite teardown runs after the safety assertions and all open-service teardown hooks.
afterAll(async () => {
    if (process.platform === 'win32' && (cases.size || suite.size)) await waitForChildren(450);
    cleanup(cases);
    cleanup(suite);
});
