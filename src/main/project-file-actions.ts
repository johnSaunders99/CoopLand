import fs, { type BigIntStats } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { BrowserWindow, Dialog, Shell } from 'electron';
import { tr } from '../shared/i18n';
import { actionPath, type FileAction } from '../shared/project-view';
import { inside } from './reveal';
import { check } from './store';

// The project and worktree picker record a real path. Reject a replacement junction at the root,
// every redirected parent (even inside the project), hard links, devices, and non-file leaves.
export function projectFile(root: string, raw: unknown) {
    const rel = actionPath(raw);
    const unavailable = tr('fileAction.unavailable');
    check(rel && inside(root, root), unavailable);
    const full = path.resolve(root, rel);
    check(inside(root, full), unavailable);
    try {
        check(path.relative(root, fs.realpathSync.native(root)) === '');
        let parent = root;
        for (const part of rel.split('/').slice(0, -1)) {
            parent = path.join(parent, part);
            const dir = fs.lstatSync(parent);
            check(!dir.isSymbolicLink() && dir.isDirectory());
        }
        const stat = fs.lstatSync(full, { bigint: true });
        check(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n);
        const file = fs.realpathSync.native(full);
        check(inside(root, file) && path.relative(full, file) === '');
        return { file, rel, stat };
    } catch {
        throw Error(unavailable);
    }
}

// Comparing the path alone is insufficient while a confirmation dialog is open.
export function sameFile(a: BigIntStats, b: BigIntStats) {
    return (
        a.dev === b.dev &&
        a.ino === b.ino &&
        a.size === b.size &&
        a.mtimeNs === b.mtimeNs &&
        a.ctimeNs === b.ctimeNs
    );
}

export interface FileActions {
    confirmTrash(file: string): Promise<boolean>;
    run(action: FileAction, file: string): Promise<void>;
}

export function projectFileActions(
    win: BrowserWindow,
    shell: Pick<Shell, 'showItemInFolder' | 'openPath' | 'trashItem'>,
    dialog: Pick<Dialog, 'showMessageBox'>,
    simulate?: (file: string) => void,
): FileActions {
    return {
        async confirmTrash(file) {
            if (simulate) return false;
            const { response } = await dialog.showMessageBox(win, {
                type: 'warning',
                message: tr('fileAction.confirm'),
                detail: file,
                buttons: [tr('tray.cancel'), tr('restore.moveToRecycleBin')],
                cancelId: 0,
                defaultId: 0,
                noLink: true,
            });
            return response === 1 && !win.isDestroyed();
        },
        async run(action, file) {
            if (simulate) return simulate(file);
            switch (action) {
                case 'reveal':
                    return shell.showItemInFolder(file);
                case 'trash':
                    // No unlink fallback, even when the volume has no usable recycle bin.
                    return shell.trashItem(file);
                case 'open':
                    check(!(await shell.openPath(file)), tr('fileAction.failed'));
                    return;
                case 'openWith': {
                    check(process.platform === 'win32', tr('fileAction.failed'));
                    const system = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
                    // Interactive system chooser. Pass the full validated file as one argument, not a command.
                    return new Promise<void>((resolve, reject) => {
                        execFile(
                            path.join(system, 'OpenWith.exe'),
                            [file],
                            { cwd: system, shell: false },
                            err => (err ? reject(Error(tr('fileAction.failed'))) : resolve()),
                        );
                    });
                }
            }
        },
    };
}
