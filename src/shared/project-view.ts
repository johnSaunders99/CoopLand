// The read-only project view: a file tree of the project, one file's text, and which lines a conversation changed.
// Nothing here writes to the project; changed lines come from the shadow checkpoints, never from the project's .git.
import type { Diff } from './checkpoints';

/** One file's text as the view shows it. Exactly one field is set. */
export type FileText = { text?: string; binary?: true; tooBig?: number; missing?: true; link?: true };
export type ProjectFiles = { files: string[]; truncated: boolean };
/** The two sides of a file for the change marks: `turn` empty = since the conversation's first checkpoint. */
export type FileSides = { before: FileText; after?: FileText };

export interface ProjectViewAPI {
    list(thread: string): Promise<ProjectFiles>;
    read(thread: string, path: string): Promise<FileText>;
    /** Files the conversation changed: its first checkpoint against its last. */
    changes(thread: string): Promise<Diff>;
    sides(thread: string, turn: string, path: string): Promise<FileSides>;
}

export const fileMax = 1024 * 1024;
export const listMax = 20000;
/** Folders the plain (non-git) listing never walks into. */
export const skippedFolders = new Set([
    'node_modules',
    '.git',
    '.hg',
    '.svn',
    'dist',
    'build',
    'out',
    'release',
    '.cache',
    '.next',
    '.nuxt',
    'target',
    '__pycache__',
    '.venv',
    'venv',
    '.idea',
    '.vs',
    'coverage',
    '.turbo',
    '.parcel-cache',
]);

/** A project-relative path the view may ask for: forward slashes, no empty, `.` or `..` parts, not absolute. */
export function relativePath(raw: unknown): string | undefined {
    if (typeof raw !== 'string' || !raw || raw.length > 4096 || raw.includes('\0')) return undefined;
    const p = raw.replace(/\\/g, '/');
    if (p.startsWith('/') || /^[a-z]:/i.test(p)) return undefined;
    const parts = p.split('/');
    return parts.every(x => x && x !== '.' && x !== '..') ? p : undefined;
}

export type TreeNode = { name: string; path: string; dir: boolean; children: TreeNode[] };
/** Folders first, then files, each by name (case-insensitive). */
export function buildTree(paths: string[]): TreeNode {
    const root: TreeNode = { name: '', path: '', dir: true, children: [] },
        dirs = new Map<string, TreeNode>([['', root]]);
    const folder = (p: string): TreeNode => {
        const hit = dirs.get(p);
        if (hit) return hit;
        const cut = p.lastIndexOf('/'),
            parent = folder(cut < 0 ? '' : p.slice(0, cut)),
            node: TreeNode = { name: p.slice(cut + 1), path: p, dir: true, children: [] };
        parent.children.push(node);
        dirs.set(p, node);
        return node;
    };
    for (const p of paths) {
        const cut = p.lastIndexOf('/');
        folder(cut < 0 ? '' : p.slice(0, cut)).children.push({
            name: p.slice(cut + 1),
            path: p,
            dir: false,
            children: [],
        });
    }
    const sort = (n: TreeNode) => {
        n.children.sort((a, b) =>
            a.dir !== b.dir
                ? a.dir
                    ? -1
                    : 1
                : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
        );
        n.children.forEach(sort);
    };
    sort(root);
    return root;
}
/** The folders that hold a path: a/b/c.ts → a, a/b. */
export const parents = (p: string) =>
    p
        .split('/')
        .slice(0, -1)
        .map((_, i, xs) => xs.slice(0, i + 1).join('/'));
