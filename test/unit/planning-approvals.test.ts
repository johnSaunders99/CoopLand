import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { t } from '../../src/shared/i18n';
import { tempDir } from '../fixtures/temp-dir';

// 20th batch 2b: the coordinator plans knowing which islands ask the user for every command.
afterEach(() => {
    vi.unstubAllEnvs();
});
test('2b: the planning prompt marks ACP islands as asking for every command, and only those', () => {
    const dir = tempDir(path.resolve('.cache/test/plan-approvals-'));
    fs.mkdirSync(path.join(dir, 'project'));
    vi.stubEnv('COOPLAND_LANG', 'en');
    vi.stubEnv('COOPLAND_DATA', dir);
    const s = new Service(new Store(dir), () => {});
    try {
        const [codex, claude] = s.db.settings.islands,
            agy = {
                ...claude,
                id: '00000000-0000-4000-8000-00000000a6e7',
                name: 'Antigravity',
                provider: 'acp' as const,
                preset: 'antigravity',
                args: ['acp'],
            };
        s.settings({
            ...s.db.settings,
            checkpoints: { ...s.db.settings.checkpoints, enabled: false },
            islands: [codex, claude, agy],
        });
        const send = vi.spyOn(s, 'send').mockReturnValue('00000000-0000-4000-8000-000000000001');
        const id = s.tasks.command({
            op: 'create',
            project: s.project(path.join(dir, 'project')),
            island: codex.id,
            title: 'Scan',
            goal: 'List large files',
        }) as string;
        s.tasks.command({ op: 'plan', task: id });
        const prompt = send.mock.calls[0][1] as string,
            note = t('en', 'prompt.islandAsksEveryCommand'),
            line = (i: { id: string }) => prompt.split('\n').find(l => l.includes('`' + i.id + '`'))!;
        expect(line(agy)).toContain(note);
        expect(line(codex)).not.toContain(note);
        expect(line(claude)).not.toContain(note);
    } finally {
        s.close();
    }
});
