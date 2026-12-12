import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
export function manifest(dir: string) {
    const entries: Record<string, [string, string, string]> = {};
    function visit(folder: string) {
        for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
            const f = path.join(folder, e.name);
            if (e.isDirectory()) {
                visit(f);
                continue;
            }
            const s = fs.statSync(f, { bigint: true });
            entries[path.relative(dir, f)] = [
                String(s.size),
                String(s.mtimeNs),
                createHash('sha256').update(fs.readFileSync(f)).digest('hex'),
            ];
        }
    }
    visit(dir);
    return entries;
}
