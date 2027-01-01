import fs from 'node:fs';
import path from 'node:path';
import type { Thread } from '../shared/types';
import { check, id } from './store';
// Validate every component (including junctions) before authorizing any unlink.
export function removalFiles(root: string, t: Thread) {
    check(id(t.id) && id(t.project));
    const files: string[][] = [],
        dirs: string[][] = [];
    function entry(parts: string[], directory: boolean) {
        let p = path.resolve(root);
        for (const [n, part] of parts.entries()) {
            check(path.basename(part) === part && part !== '.' && part !== '..');
            p = path.join(p, part);
            const st = fs.lstatSync(p, { throwIfNoEntry: false });
            if (!st) return;
            check(
                !st.isSymbolicLink() &&
                    (directory || n < parts.length - 1 ? st.isDirectory() : st.isFile() && st.nlink === 1),
            );
        }
        return p;
    }
    const refs = ['shadow', t.project + '.git', 'refs', 'coopland', t.id],
        dir = entry(refs, true);
    if (dir)
        for (const turn of fs.readdirSync(dir)) {
            dirs.push([...refs, turn]);
            check(id(turn));
            const sub = entry([...refs, turn], true)!;
            for (const name of fs.readdirSync(sub)) {
                check(/^(before|after|safety-\d+)(\.[\da-f-]+\.lock)?$/i.test(name));
                const parts = [...refs, turn, name];
                if (entry(parts, false)) files.push(parts);
            }
        }
    if (dir) dirs.push(refs);
    const attachments = ['attachments', t.id],
        saved = entry(attachments, true);
    if (saved) {
        for (const name of fs.readdirSync(saved)) {
            check(name.endsWith('.json') && id(name.slice(0, -5)));
            const parts = [...attachments, name];
            if (entry(parts, false)) files.push(parts);
        }
        dirs.push(attachments);
    }
    for (const folder of ['raw', 'threads']) {
        const parts = [folder, t.id + '.jsonl'];
        if (entry(parts, false)) files.push(parts);
    }
    return () => {
        for (const parts of files) {
            const file = entry(parts, false);
            if (file) fs.unlinkSync(file);
        }
        for (const parts of dirs) {
            const dir = entry(parts, true);
            if (dir) fs.rmdirSync(dir);
        }
    };
}
