import fs from 'node:fs';
import path from 'node:path';
import type { Island, Snapshot } from '../shared/types';
import { dshChatPatch } from './acp-chat-config';
import { check } from './store';

// A fresh, empty directory per speech, even when the app data has been moved.
// This separates context, not OS permissions. Never recursively remove provider-created files.
export async function withDiscussionFolder<T>(
    root: string,
    state: Snapshot['state'],
    island: Island,
    system: string,
    speak: (cwd: string, patch?: string) => Promise<T>,
) {
    const parent = fs.realpathSync.native(root);
    for (const project of state.projects) {
        for (const folder of [project.path, ...(project.extra ?? [])]) {
            const rel = path.relative(
                fs.existsSync(folder) ? fs.realpathSync.native(folder) : folder,
                parent,
            );
            check(path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep));
        }
    }
    const cwd = fs.mkdtempSync(path.join(parent, 'tea-'));
    let patch: string | undefined;
    try {
        if (island.provider === 'acp' && island.preset === 'dsh') {
            const file = cwd + '.json';
            fs.writeFileSync(file, dshChatPatch(system), { flag: 'wx' });
            patch = file;
        }
        return await speak(cwd, patch);
    } finally {
        try {
            if (patch) fs.unlinkSync(patch);
            fs.rmdirSync(cwd);
        } catch {
            // The CLI may still have the directory open while exiting.
        }
    }
}
