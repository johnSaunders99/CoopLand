import { describe, expect, it } from 'vitest';
import { addWork, flatTables, plainLine, workTime } from '../../src/shared/worktime';
import type { Event } from '../../src/shared/types';

const ev = (at: number, kind: string, turnId: string, data: any = {}) =>
    ({ seq: at, at, threadId: 'x', turnId, kind, data }) as unknown as Event;
const min = 60000;

describe('work time', () => {
    it('counts turns minus approval waits, not the gaps between turns', () => {
        const log = [
            ev(0, 'turn.started', 'a'),
            ev(2 * min, 'approval.requested', 'a', { id: '1' }),
            ev(12 * min, 'approval.resolved', 'a', { id: '1' }),
            ev(15 * min, 'message.done', 'a', { role: 'assistant', text: 'first' }),
            ev(15 * min, 'turn.ended', 'a'),
            // Three hours away, then a second turn.
            ev(195 * min, 'turn.started', 'b'),
            ev(195 * min, 'message.done', 'b', { role: 'user', text: 'go on' }),
            ev(200 * min, 'message.done', 'b', {
                role: 'assistant',
                text: '**Done**: see [plan](docs/plan.md)',
            }),
            ev(200 * min, 'turn.ended', 'b'),
        ];
        const w = workTime(log);
        expect(w).toMatchObject({
            work: 10 * min,
            wait: 10 * min,
            approvals: 1,
            turns: 2,
            start: 0,
            end: 200 * min,
        });
        expect(plainLine(w.reply)).toBe('Done: see plan');
        // Only the attempt's own turns.
        expect(workTime(log, ['b'])).toMatchObject({
            work: 5 * min,
            wait: 0,
            approvals: 0,
            turns: 1,
            reply: '**Done**: see [plan](docs/plan.md)',
        });
    });

    it('counts a running turn up to now and adds attempts together', () => {
        const running = workTime(
            [ev(0, 'turn.started', 'a'), ev(1 * min, 'approval.requested', 'a', { id: '7' })],
            undefined,
            4 * min,
        );
        expect(running).toMatchObject({ work: 1 * min, wait: 3 * min, approvals: 1, turns: 1 });
        const sum = addWork([
            running,
            workTime([ev(10 * min, 'turn.started', 'c'), ev(12 * min, 'turn.ended', 'c')]),
        ]);
        expect(sum).toMatchObject({
            work: 3 * min,
            wait: 3 * min,
            approvals: 1,
            turns: 2,
            start: 0,
            end: 12 * min,
        });
    });

    it('turns a table into list items for the summary preview', () => {
        const md =
            'Done.\n\n| Key | Island | Result |\n| :--- | :--- | :--- |\n| **A** | Codex | [audit.md](x) |\n| B | Claude |  |\n\n---\nNext';
        expect(flatTables(md)).toBe('Done.\n\n- **A** · Codex · [audit.md](x)\n- B · Claude\n\n---\nNext');
    });

    it('keeps file names whole in a one-line reply', () => {
        expect(plainLine('### Result\n- `c_drive_safe.ps1` | ok\n---\nnext')).toBe(
            'Result c_drive_safe.ps1 ok next',
        );
    });
});
