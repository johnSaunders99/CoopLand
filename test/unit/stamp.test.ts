import { expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseStamp, readStamp } from '../../src/main/stamp';
import { safeGitEnv } from '../../src/main/shadow';
import { fixtureGit, seed } from '../fixtures/shadow';
import { manifest } from '../fixtures/git-manifest';
import { tempDir } from '../fixtures/temp-dir';
import { taskCatalog } from '../fixtures/effort-catalog';
test('porcelain v2 counts records (not rename source names), initial and detached HEAD', () => {
    expect(parseStamp('# branch.oid ' + 'a'.repeat(40) + '\0# branch.head main\0', 3)).toEqual({
        at: 3,
        branch: 'main',
        commit: 'a'.repeat(12),
        tracked: 0,
        untracked: 0,
    });
    expect(
        parseStamp(
            '# branch.oid (initial)\0# branch.head (detached)\0' +
                '1 M x\0' +
                '2 R p\0? misleading\0u conflict\0? new\0',
        ),
    ).toMatchObject({ initial: true, detached: true, tracked: 3, untracked: 1 });
});
test('timeout, missing git, refused ownership and other errors remain distinguishable', async () => {
    for (const [e, error] of [
        [{ killed: true }, 'timeout'],
        [{ code: 'ENOENT' }, 'gitMissing'],
        [{ stderr: 'fatal: detected dubious ownership' }, 'unsafe'],
        [{}, 'failed'],
    ] as const) {
        expect(
            await readStamp('unused', '', {
                execute: async () => {
                    throw e;
                },
            }),
        ).toMatchObject({ error });
    }
});
test('real status cannot start the configured fsmonitor or change any .git file', async () => {
    const root = tempDir(path.resolve('.cache/test/flow-stamp-')),
        cwd = path.join(root, 'repo');
    seed(cwd, false);
    const head = fixtureGit(cwd, 'rev-parse', 'HEAD').toString().trim();
    fs.appendFileSync(path.join(cwd, 'README.md'), 'modified');
    fs.writeFileSync(path.join(cwd, 'new'), 'new');
    const marker = path.join(root, 'ran'),
        hook = path.join(root, 'monitor');
    fs.writeFileSync(hook, `#!/bin/sh\nprintf ran > '${marker.replaceAll('\\', '/')}'\n`, { mode: 0o755 });
    fixtureGit(cwd, 'config', 'core.fsmonitor', hook.replaceAll('\\', '/'));
    const git = path.join(cwd, '.git'),
        before = manifest(git);
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) vi.stubEnv(k, 'unrelated');
    try {
        expect(safeGitEnv()).not.toHaveProperty('GIT_DIR');
        expect(safeGitEnv()).not.toHaveProperty('GIT_WORK_TREE');
        expect(safeGitEnv()).not.toHaveProperty('GIT_INDEX_FILE');
        expect(await readStamp(cwd)).toMatchObject({ commit: head.slice(0, 12), tracked: 1, untracked: 1 });
        expect(await readStamp(root, '', { ceiling: path.dirname(root) })).toMatchObject({
            error: 'notRepo',
        });
    } finally {
        vi.unstubAllEnvs();
    }
    expect(fs.existsSync(marker)).toBe(false);
    expect(manifest(git)).toEqual(before);
});

test('nested projects inherit the parent repository unless discovery has a ceiling', async () => {
    const root = tempDir(path.resolve('.cache/test/stamp-ceiling-')),
        outer = path.join(root, 'outer'),
        inner = path.join(outer, 'inner');
    seed(outer, false);
    fs.mkdirSync(inner);
    const head = fixtureGit(outer, 'rev-parse', 'HEAD').toString().trim().slice(0, 12);
    expect(await readStamp(inner)).toMatchObject({ commit: head });
    expect(await readStamp(inner, '', { ceiling: outer })).toMatchObject({ error: 'notRepo' });
});

test('a finished assignment persists its stamp and includes it in the actual outgoing report', async () => {
    const { Service } = await import('../../src/main/service'),
        { Store } = await import('../../src/main/store'),
        { fresh } = await import('../../src/shared/tasks');
    const root = tempDir(path.resolve('.cache/test/flow-report-')),
        cwd = path.join(root, 'project');
    seed(cwd, false);
    fs.appendFileSync(path.join(cwd, 'README.md'), 'updated');
    const commit = fixtureGit(cwd, 'rev-parse', 'HEAD').toString().trim().slice(0, 12);
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root),
        s = new Service(db, () => {});
    taskCatalog(s);
    try {
        db.settings.checkpoints.enabled = false;
        const project = s.project(cwd),
            island = db.settings.islands[0].id,
            task = s.tasks.task(
                s.tasks.command({ op: 'create', title: 'Stamp', goal: 'Check', project, island }) as string,
            );
        s.tasks.command({
            op: 'draft',
            task: task.id,
            assignments: [{ ...fresh(island), title: 'Work', brief: '[[fake:plain]]' }],
        });
        s.tasks.command({ op: 'approve', task: task.id });
        await vi.waitFor(() => expect(s.deliveries.rows.at(-1)?.state).toBe('accepted'), { timeout: 15000 });
        const r = s.deliveries.rows[0];
        expect(db.originalPrompt(r.thread, r.turn)).toContain(commit);
        expect(task.assignments[0].attempts[0].stamp).toMatchObject({ commit, tracked: 1, untracked: 0 });
    } finally {
        s.close();
        vi.unstubAllEnvs();
    }
});
