// The read-only project view: lists the project's files and reads one file. It never writes, never follows a link
// out of the project, and runs only `git ls-files` (read-only) on the project's own repository.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { Service } from './service';
import { check } from './store';
import { gitPath, safeGitEnv } from './shadow';
import { inside } from './reveal';
import { textOf } from './file-text';
import {
    fileMax,
    listMax,
    relativePath,
    skippedFolders,
    type FileText,
    type ProjectFiles,
} from '../shared/project-view';
import { place } from './worktree';
import { tr } from '../shared/i18n';

const gitFiles = (exe: string, root: string) =>
    new Promise<string[]>((resolve, reject) => {
        execFile(
            exe,
            [
                '-c',
                'core.quotepath=false',
                '--no-optional-locks',
                'ls-files',
                '-z',
                '--cached',
                '--others',
                '--exclude-standard',
            ],
            {
                cwd: root,
                env: safeGitEnv(),
                windowsHide: true,
                shell: false,
                timeout: 20000,
                maxBuffer: 64 * 1024 * 1024,
                encoding: 'buffer',
            },
            (e, out) => (e ? reject(e) : resolve(out.toString('utf8').split('\0').filter(Boolean))),
        );
    });

// Breadth first, so a huge folder deep down cannot hide the top of the project. Links and junctions are listed
// as nothing: the view never walks out of the project.
export async function walkFiles(root: string, max = listMax) {
    const files: string[] = [],
        queue = [''];
    let truncated = false;
    while (queue.length) {
        const dir = queue.shift()!;
        let entries: import('node:fs').Dirent[];
        try {
            entries = await fs.readdir(path.join(root, dir), { withFileTypes: true });
        } catch {
            continue;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const e of entries) {
            const rel = dir ? dir + '/' + e.name : e.name;
            if (e.isSymbolicLink()) continue;
            if (e.isDirectory()) {
                if (!skippedFolders.has(e.name)) queue.push(rel);
                continue;
            }
            if (!e.isFile()) continue;
            if (files.length >= max) {
                truncated = true;
                break;
            }
            files.push(rel);
        }
        if (truncated) break;
    }
    return { files, truncated };
}

export class ProjectView {
    constructor(private s: Service) {}
    root(thread: string) {
        const t = this.s.thread(thread),
            p = this.s.db.state.projects.find(x => x.id === t.project);
        check(p, tr('restore.projectNotFound'));
        return place(this.s, t).cwd || p.path;
    }
    async list(thread: string): Promise<ProjectFiles> {
        const root = this.root(thread);
        try {
            const all = await gitFiles(await gitPath(this.s.db.settings.checkpoints.git), root);
            const files = [...new Set(all)].filter(f => relativePath(f));
            return { files: files.slice(0, listMax), truncated: files.length > listMax };
        } catch {
            return walkFiles(root);
        }
    }
    async read(thread: string, raw: unknown): Promise<FileText> {
        const root = this.root(thread),
            rel = relativePath(raw);
        check(rel, tr('flow.outside'));
        const full = path.resolve(root, rel);
        check(inside(root, full), tr('flow.outside'));
        let real: string;
        try {
            real = await fs.realpath(full);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { missing: true };
            throw e;
        }
        if (!inside(await fs.realpath(root), real)) return { link: true };
        const st = await fs.stat(real);
        if (!st.isFile()) return { missing: true };
        if (st.size > fileMax) return { tooBig: st.size };
        return textOf(await fs.readFile(real));
    }
}
