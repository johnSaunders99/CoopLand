import fs from 'node:fs';
import path from 'node:path';
import type { PassiveGitHead } from '../../shared/insights';

const MAX_HEAD_BYTES = 1024;
const CONTROL = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g;
const SHA = /^[0-9a-f]{7,64}$/i;

function readBoundedFile(file: string): string | undefined {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_HEAD_BYTES) return undefined;
    const fd = fs.openSync(file, 'r');
    try {
        const buf = Buffer.alloc(Math.min(MAX_HEAD_BYTES, st.size));
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        return buf.subarray(0, n).toString('utf8');
    } finally {
        fs.closeSync(fd);
    }
}

function insideRoot(root: string, target: string) {
    const rel = path.relative(root, target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function parseHeadText(raw: string): PassiveGitHead {
    const line = raw.split(/\r?\n/, 1)[0]?.replace(CONTROL, '').trim() ?? '';
    if (!line) return { kind: 'none' };
    const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(line);
    if (refMatch) {
        const branch = refMatch[1].trim().slice(0, 120);
        return branch ? { kind: 'branch', branch } : { kind: 'none' };
    }
    if (SHA.test(line)) {
        return { kind: 'detached', detached: line.slice(0, 12) };
    }
    return { kind: 'none' };
}

/**
 * Strictly read-only, opt-in parser for `<projectRoot>/.git/HEAD`.
 * Never executes `git`, never touches `.git/index`, never walks up parent directories,
 * and rejects symlinks escaping the registered project root.
 */
export function readPassiveGitHead(projectRoot: string): PassiveGitHead {
    if (!projectRoot || typeof projectRoot !== 'string') return { kind: 'none' };
    try {
        const realRoot = fs.realpathSync.native(projectRoot);
        if (!fs.statSync(realRoot).isDirectory()) return { kind: 'none' };
        const dotGit = path.join(realRoot, '.git');
        const dotStat = fs.lstatSync(dotGit);
        if (dotStat.isSymbolicLink()) return { kind: 'none' };

        let headPath: string | undefined;
        if (dotStat.isDirectory()) {
            headPath = path.join(dotGit, 'HEAD');
        } else if (dotStat.isFile()) {
            const pointer = readBoundedFile(dotGit);
            const match = pointer && /^gitdir:\s*(.+)$/m.exec(pointer);
            if (!match) return { kind: 'none' };
            const resolved = path.resolve(realRoot, match[1].trim());
            // Only follow gitdir pointers that remain inside the registered project root.
            const realGitDir = fs.realpathSync.native(resolved);
            if (!insideRoot(realRoot, realGitDir)) return { kind: 'none' };
            headPath = path.join(realGitDir, 'HEAD');
        }
        if (!headPath) return { kind: 'none' };
        const text = readBoundedFile(headPath);
        return text ? parseHeadText(text) : { kind: 'none' };
    } catch {
        return { kind: 'none' };
    }
}
