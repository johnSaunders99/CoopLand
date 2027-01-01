import { taskCatalog } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { assignmentHandoff } from '../../src/main/tasks-relay';
import { languages, setLanguage, tr } from '../../src/shared/i18n';
import { stamp } from '../../src/shared/quota';
import { fresh } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
afterEach(() => {
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});

test('preview matches delivery across relays, a rewritten summary and notes pasted after the appendix', () => {
    const dir = tempDir(path.resolve('.cache/test/task-handoff-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const s = new Service(db, () => {});
    taskCatalog(s);
    try {
        const [first, second] = db.settings.islands;
        for (const i of [first, second]) s.pool.set(i.id, { async send() {}, async stop() {}, close() {} });
        const task = s.tasks.command({
            op: 'create',
            project: s.project(dir),
            title: 'Test',
            goal: 'Fix',
        }) as string;
        const state = s.tasks.task(task);
        state.autoDispatch = false;
        const report = 'docs/reports/B2-report.md';
        const input = {
            ...fresh(first.id, 'B2'),
            title: 'Part B2',
            brief: 'Fix the tests',
            writeScope: ['src/only here/', 'test/b.ts', report],
            deliverables: ['test/b.ts', report],
        };
        s.tasks.command({ op: 'draft', task, assignments: [input] });
        s.tasks.command({ op: 'approve', task });
        const a = state.assignments[0];
        let source = s.tasks.launch(state, a, 'dispatch');
        for (const [step, target] of [second, first, second].entries()) {
            if (step === 2)
                s.active.get(source)!.n.emit('message.done', {
                    role: 'assistant',
                    id: 'echo',
                    text: assignmentHandoff(a, 'Echo'),
                });
            // The CLI acknowledged the preceding handoff, then the assignment failed.
            s.active.get(source)!.accepted!();
            s.active.get(source)!.n.end('failed');
            const draft = s.relayDraft(source);
            expect(draft.appendix).toBe(assignmentHandoff(a, ''));
            expect(draft.text.endsWith(draft.appendix)).toBe(true);
            expect(draft.text.split(tr('relay.assignmentPaths'))).toHaveLength(2);
            const note = '\nKeep the public API';
            const message = [draft.text, 'Continue with the revised summary', draft.text + note][step];
            const dest = s.relay(source, target.id, message, draft.options);
            const text = db.logs[dest].find(e => e.kind === 'message.done' && e.data.auto === 'relay')!.data
                .text;
            const expected = [
                draft.text,
                message + draft.appendix,
                draft.text.slice(0, -draft.appendix.length) + note + draft.appendix,
            ];
            expect(text).toBe(expected[step]);
            expect(text).toContain('(writeScope)' + tr('punct.colon') + JSON.stringify(input.writeScope));
            expect(text).toContain('(deliverables)' + tr('punct.colon') + JSON.stringify(input.deliverables));
            expect(text).toContain(tr('relay.reportPaths') + tr('punct.colon') + JSON.stringify([report]));
            expect(text.split(tr('relay.assignmentPaths'))).toHaveLength(2);
            expect(s.deliveries.rows.find(r => r.thread === dest)?.chars).toBe(text.length);
            source = dest;
        }
        expect(a.brief).toBe(input.brief);
        expect(a.deliverables).toEqual(input.deliverables);
        expect(a.writeScope).toEqual(input.writeScope);
    } finally {
        s.close();
    }
});

test('preview uses the live project grant and rejects a junction that redirects a deliverable', () => {
    const dir = tempDir(path.resolve('.cache/test/task-handoff-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const root = path.join(dir, 'project'),
        extra = path.join(dir, 'extra'),
        outside = path.join(dir, 'other');
    for (const folder of [root, extra, outside]) fs.mkdirSync(folder);
    const db = new Store(dir);
    db.settings.checkpoints.enabled = false;
    const s = new Service(db, () => {});
    taskCatalog(s);
    try {
        const island = db.settings.islands[0].id,
            project = s.project(root);
        s.pool.set(island, { async send() {}, async stop() {}, close() {} });
        s.setExtraFolders(project, [extra]);
        const task = s.tasks.command({ op: 'create', project, title: 'Test', goal: 'Fix' }) as string;
        const state = s.tasks.task(task);
        state.autoDispatch = false;
        const file = path.join(fs.realpathSync.native(extra), 'report.md');
        const link = path.join(extra, 'link');
        const input = {
            ...fresh(island, 'R'),
            title: 'Test',
            brief: 'Check',
            deliverables: [file, path.join(fs.realpathSync.native(extra), 'link/report.md')],
        };
        s.tasks.command({ op: 'draft', task, assignments: [input] });
        s.tasks.command({ op: 'approve', task });
        const a = state.assignments[0],
            source = s.tasks.launch(state, a, 'dispatch');
        s.active.get(source)!.n.end('failed');
        fs.writeFileSync(file, 'report');
        fs.writeFileSync(path.join(outside, 'report.md'), 'outside');
        fs.symlinkSync(outside, link, 'junction');
        const status = (value1: string, value2: string) => tr('relay.value1Value2', { value1, value2 });
        const present = status(a.deliverables[0], tr('relay.present') + stamp(fs.statSync(file).mtimeMs));
        const draft = s.relayDraft(source);
        expect(draft.text).toContain(present);
        s.verifier.live.set('assignment-check', { thread: source, auto: true });
        expect(() => s.relay(source, draft.island, draft.text, draft.options)).toThrow(
            tr('relay.waitForVerify'),
        );
        expect(a.attempts).toHaveLength(1);
        expect(a.island).toBe(island);
        expect(db.state.threads).toHaveLength(1);
        expect(s.deliveries.rows).toHaveLength(0);
        s.verifier.live.clear();
        expect(draft.text).toContain(status(a.deliverables[1], tr('relay.missing')));
        s.setExtraFolders(project, []);
        expect(s.relayDraft(source).text).toContain(status(a.deliverables[0], tr('relay.missing')));
        expect(() =>
            s.relay(source, draft.island, draft.text, { ...draft.options, permission: 'full' }),
        ).toThrow();
        expect(a.attempts).toHaveLength(1);
        expect(a).toMatchObject({ island, permission: 'ask' });
        s.setExtraFolders(project, [extra]);
        expect(s.relayDraft(source).text).toContain(present);
    } finally {
        s.close();
    }
});

test.each(languages)('handoff (%s) preserves report references without granting extra paths', lang => {
    setLanguage(lang);
    const a = {
        writeScope: ['src/'],
        deliverables: ['src/feature.ts', 'docs/legacy-report.md'],
        brief: 'Reports: `docs/reports/test notes.md`, docs/reports/second.md. Ignore ../docs/reports/outside.md and docs/reports/../bad.md.',
    };
    const text = assignmentHandoff(a, 'Edited');
    expect(text).toContain(tr('relay.assignmentPaths'));
    expect(text).toContain(
        tr('relay.reportPaths') +
            tr('punct.colon') +
            '["docs/legacy-report.md","docs/reports/test notes.md","docs/reports/second.md"]',
    );
    expect(text).not.toMatch(/outside|bad\.md/);
    expect(text).toContain('(writeScope)' + tr('punct.colon') + '["src/"]');
    expect(assignmentHandoff(a, text)).toBe(text);
    expect(assignmentHandoff(fresh('i'), 'Edited')).toBe('Edited');
});
