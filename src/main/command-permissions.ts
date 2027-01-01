import { tr, msg } from '../shared/i18n';
import { Acp } from './providers/acp';
import { commandTarget } from '../shared/tasks';
import type { Thread, Decision } from '../shared/types';
import { check, id, text } from './store';
import { Claude } from './providers/claude';
import { place } from './worktree';
import { changesNodeModules, classify } from '../shared/approval-class';
import type { Service } from './service';

/** Resolve grants against the live request, attempt or delegated thread, never a cached run. */
export class CommandPermissions {
    constructor(private readonly s: Service) {}
    // The two grants differ in lifetime, never in which commands still need a decision.
    autoAllow(t: Thread, c: { command: string; cwd?: string }) {
        if (!commandTarget(this.s.db.state, t)?.on) return false;
        const root = place(this.s, t).cwd;
        // The project's extra folders count as inside the project, like its own folder.
        return !!root && classify(c.command, c.cwd || root, [root, ...this.s.extraDirs(t)]) === 'other';
    }
    // A worktree links the project's node_modules instead of copying it: installing there changes the project's own.
    sharedModules(t: Thread, c: { command: string; cwd?: string }) {
        return (
            !!place(this.s, t).worktree?.w.linked?.includes('node_modules') && changesNodeModules(c.command)
        );
    }
    /** Resolve the live request first. An expired approval must not leave a grant behind. */
    allowCommands(thread: string, request: string) {
        const t = this.s.thread(thread),
            target = commandTarget(this.s.db.state, t);
        check(target, tr('allow.notAssignment'));
        if (target.kind === 'worker')
            check(
                text(request, 256) && this.requestRun(thread, request)?.approvals.get(request)?.command,
                tr('thread.approvalExpired'),
            );
        this.s.decide(thread, request, 'allow');
        if (target.kind === 'assignment') target.a.allowCommands = target.attempt.id;
        else t.allowCommands = true;
        this.s.db.save();
        this.s.changed();
    }
    stopWorkerCommands(thread: string) {
        const t = this.s.thread(thread);
        check(t.delegatedFrom);
        delete t.allowCommands;
        this.s.db.save();
        this.s.changed();
    }
    revokeAcp(t: Thread) {
        const adapter = this.s.pool.get(t.island);
        if (adapter instanceof Acp) adapter.revokeCommands(t.id);
    }
    acpCommands(thread: string, ticket: string | null) {
        const t = this.s.thread(thread),
            adapter = this.s.pool.get(t.island);
        check(this.s.island(t.island).provider === 'acp');
        if (ticket === null) this.revokeAcp(t);
        else {
            const run = this.s.active.get(thread);
            check(
                id(ticket) && run && adapter instanceof Acp && adapter.grantCommands(run, ticket),
                tr('thread.approvalExpired'),
            );
        }
        this.s.pushIndex();
    }
    stopAllowing(task: string, assignment: string) {
        const a = this.s.tasks.assignment(this.s.tasks.task(task), assignment);
        delete a.allowCommands;
        this.s.db.save();
        this.s.changed();
    }
    retainsRequest(key: string, turn: string, id?: string) {
        const p = this.s.pool.get(key);
        return !!id && p instanceof Claude && p.retainsRequest(turn, id);
    }
    private requestRun(key: string, id: string) {
        const p = this.s.pool.get(key);
        return (p instanceof Claude ? p.requestOwner(id) : undefined) ?? this.s.active.get(key);
    }
    decide(key: string, request: string, d: Decision) {
        this.s.thread(key);
        check(text(request, 256) && ['allow', 'session', 'deny'].includes(d));
        const answer = this.requestRun(key, request)?.approvals.get(request);
        if (!answer) this.expireRequest(key, request, 'approval');
        check(answer, tr('thread.approvalExpired'));
        answer(d);
    }
    private expireRequest(thread: string, request: string, kind: 'approval' | 'question') {
        const changed = this.s.monitor.box.close(
            i => i.thread === thread && i.request === request && i.kind === kind,
            'auto',
            msg('thread.theTurnEndedThisRequestExpired'),
        );
        if (changed) this.s.pushIndex();
    }
    answer(key: string, request: string, answers: Record<string, string> | null) {
        this.s.thread(key);
        check(text(request, 256));
        const input = this.requestRun(key, request)?.inputs.get(request);
        if (!input) this.expireRequest(key, request, 'question');
        check(input, tr('thread.questionExpired'));
        if (answers !== null) {
            check(
                typeof answers === 'object' &&
                    !Array.isArray(answers) &&
                    Object.keys(answers).length === input.questions.length &&
                    input.questions.every(
                        q =>
                            Object.hasOwn(answers, q.question) &&
                            text(answers[q.question], 2000) &&
                            answers[q.question].trim(),
                    ),
                tr('thread.answerEveryQuestionIn2000Characters'),
            );
        }
        input.answer(answers);
    }
}
