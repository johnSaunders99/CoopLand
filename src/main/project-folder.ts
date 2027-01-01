import fs from 'node:fs';
import path from 'node:path';
import { tr } from '../shared/i18n';
import type { Project } from '../shared/types';
import { check, id } from './store';

// Never pass a renderer path to the OS. The directory picker registers the real path,
// so a link or junction that later redirects the project is not the original target.
export async function openProjectFolder(
    projects: readonly Project[],
    key: unknown,
    shell: Pick<typeof import('electron').shell, 'openPath'>,
    simulate?: (dir: string) => void,
) {
    const project = id(key) && projects.find(p => p.id === key);
    check(project, tr('restore.projectNotFound'));
    const dir = project.path;
    const failed = tr('project.openFailed');
    check(typeof dir === 'string' && path.isAbsolute(dir) && !/^[/\\]{2}/.test(dir), failed);
    if (process.platform === 'win32') check(/^[a-z]:[\\/]/i.test(dir), failed);
    let real: string;
    try {
        real = fs.realpathSync.native(dir);
        check(path.relative(dir, real) === '' && fs.lstatSync(dir).isDirectory());
        // Application bundles are directories too, but opening one would launch it.
        check(!/\.app$/i.test(real));
        if (process.platform === 'darwin') check(!fs.existsSync(path.join(real, 'Contents', 'Info.plist')));
    } catch {
        throw Error(failed);
    }
    if (simulate) return simulate(real);
    // Request a directory explicitly. Never use this entry point for individual files.
    const error = await shell.openPath(path.join(real, path.sep));
    check(!error, failed);
}
