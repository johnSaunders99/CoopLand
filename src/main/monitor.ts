import { blockedByIssue } from '../shared/task-issues';
import { humanReviewKey } from '../shared/task-result';
import { counted } from '../shared/i18n';
import { tr, fields, msg, concat, text as localText, language, type Msg } from '../shared/i18n';
import { createHash } from 'node:crypto';
import type { Service } from './service';
import { Inbox, seen, type Entry } from './inbox';
import { pendingRequest, watch } from '../shared/watch';
import { allDone, current, pendingScope, status, signature } from '../shared/tasks';
import {
    firstThreadTitle,
    removalPending,
    kindLabels,
    type Event,
    type InboxItem,
    type Thread,
    type Target,
} from '../shared/types';
import { check, id } from './store';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
export class Monitor {
    box: Inbox;
    target: Target = { type: 'other' };
    waits: Record<string, number> = {};
    // Inbound frames (including unnormalised keep-alives) are connection
    // evidence only. They cannot resolve a reminder or acknowledge delivery.
    lastContact: Record<string, number> = {};
    private episodes = new Map<string, number>();
    private stalled = new Map<string, { turn: string; seq: number }>();
    get hasStall() {
        return this.stalled.size > 0;
    }
    constructor(
        private s: Service,
        readonly minute: number,
        private focused: () => boolean,
        onNew: (i: InboxItem) => void,
    ) {
        this.box = new Inbox(s.db.root, onNew);
    }
    add(e: Entry) {
        return this.box.add(e, this.focused() && seen(e, this.target));
    }
    title(t: Thread) {
        return this.titleFields(t).title;
    }
    titleFields(t: Thread) {
        const task = this.s.db.state.tasks.find(x => x.id === t.task),
            a = task?.assignments.find(x => x.id === t.assignment);
        return fields(
            'title',
            msg('inbox.threadTitle', {
                island: this.s.island(t.island).name,
                thread: task
                    ? concat(task.title, ' ', a?.key || msg('inbox.coordinator'))
                    : (t.titleMsg ?? (t.title || msg('thread.new'))),
            }),
        );
    }
    notificationTitle(i: InboxItem) {
        if (!i.thread || removalPending(this.s.db.state, i.thread)) return localText(language(), i, 'title');
        const t = this.s.thread(i.thread);
        if (t.task) return localText(language(), i, 'title');
        // M1 seeds unnamed threads with the first 40 characters of the prompt.
        const prompt = this.s.db.logs[t.id]?.find(e => e.kind === 'message.done' && e.data.role === 'user')
            ?.data.text;
        return typeof prompt === 'string' &&
            (t.title === firstThreadTitle(prompt) || t.title === prompt.trim().slice(0, 40))
            ? this.s.island(t.island).name + tr('inbox.generalThread')
            : localText(language(), i, 'title');
    }
    derived(t: Thread, now: number) {
        return watch(this.s.db.logs[t.id] || [], now, this.minute, true, {
            effort: t.options.effort,
            quietMinutes: this.s.island(t.island).quietMinutes,
            loopRepeats: this.s.db.settings.loopRepeats,
            waitUntil: this.waits[t.id],
            work: this.s.work(t.id),
            contactAt: this.lastContact[t.id],
        });
    }
    signal(t: Thread, turn: string, now: number) {
        // A routable background request may outlive its originating turn.
        if (pendingRequest(this.box.items, t.id)) return false;
        const w = this.derived(t, now);
        if (w.state !== 'stuck' && w.state !== 'loop') return false;
        let suffix = w.signature ? digest(w.signature) : String((this.episodes.get(t.id) || 0) + 1);
        if (
            w.state === 'stuck' &&
            this.box.items.some(i => i.state === 'open' && i.thread === t.id && i.kind === 'stuck')
        )
            return false;
        const added = this.add({
            kind: w.state,
            key: [w.state, t.id, turn, suffix].join(':'),
            thread: t.id,
            turn,
            ...this.titleFields(t),
            ...fields('detail', w.label),
        });
        if (added && w.state === 'stuck') {
            this.episodes.set(t.id, Number(suffix));
            this.stalled.set(t.id, { turn, seq: w.progressSeq });
        }
        return added;
    }
    progress(thread: string, turn: string, kind: Event['kind']) {
        const stalled = this.stalled.get(thread);
        let dirty = false;
        // Only re-evaluate the journal while a reminder or its snooze is live.
        // Compare sequence numbers: progress can share a clock tick with a heartbeat.
        if (
            stalled &&
            (kind === 'turn.started' ||
                (stalled.turn === turn &&
                    (kind === 'turn.ended' ||
                        this.derived(this.s.thread(thread), Date.now()).progressSeq !== stalled.seq)))
        ) {
            this.stalled.delete(thread);
            dirty = this.box.close(i => i.thread === thread && i.kind === 'stuck');
            if (this.waits[thread]) {
                delete this.waits[thread];
                dirty = true;
            }
        }
        return dirty;
    }
    event(t: Thread, turn: string, kind: Event['kind'], d: Event['data']) {
        const thread = t.id,
            base = { thread, turn, ...this.titleFields(t) };
        let dirty = this.progress(thread, turn, kind);
        if (kind === 'turn.started') this.episodes.delete(thread);
        if (kind === 'approval.requested' || kind === 'input.requested') {
            const k = kind === 'input.requested' ? 'question' : 'approval';
            const detail =
                k === 'approval'
                    ? (d.titleMsg ?? d.title)
                    : (d.questions.length === 1 && d.questions[0].header?.trim()) ||
                      counted('count.questions', d.questions.length);
            dirty =
                this.add({
                    ...base,
                    ...(d.workTitle
                        ? fields('title', concat(base.titleMsg ?? base.title, ' · ', d.workTitle))
                        : {}),
                    kind: k,
                    key:
                        this.s.island(t.island).provider === 'acp'
                            ? `${k}:${thread}:${turn}:${d.id}`
                            : `${k}:${thread}:${d.id}`,
                    request: d.id,
                    ...fields('detail', detail),
                }) || dirty;
        }
        if (kind === 'approval.resolved' || kind === 'input.resolved')
            dirty =
                this.box.close(
                    i =>
                        i.thread === thread &&
                        i.request === d.id &&
                        i.kind === (kind === 'input.resolved' ? 'question' : 'approval'),
                    d.by === 'user' ? 'user' : 'auto',
                ) || dirty;
        if (kind === 'tool.done') dirty = this.signal(t, turn, Date.now()) || dirty;
        if (kind === 'turn.ended') {
            if (!this.s.active.has(thread)) delete this.lastContact[thread];
            dirty =
                this.box.close(
                    i =>
                        i.thread === thread &&
                        i.turn === turn &&
                        ['loop', 'approval', 'question'].includes(i.kind) &&
                        !this.s.retainsRequest(thread, turn, i.request),
                ) || dirty;
            const k =
                d.status === 'completed'
                    ? 'done'
                    : d.status === 'failed'
                      ? 'failed'
                      : d.status === 'limit'
                        ? 'limit'
                        : null;
            if (k && !t.task && !t.council)
                dirty =
                    this.add({
                        ...base,
                        kind: k,
                        key: `${k}:${thread}:${turn}`,
                        ...fields(
                            'detail',
                            k === 'limit'
                                ? this.s.limits.detail(t)
                                : k === 'done'
                                  ? msg('chat.done')
                                  : this.derived(t, Date.now()).label,
                        ),
                    }) || dirty;
        }
        return dirty;
    }
    // Construction may publish several saves while reconciling different
    // tasks. Do not alert about obsolete scope waits in the middle of it.
    private restoring = true;
    restored() {
        this.restoring = false;
        this.tasks();
    }
    tasks() {
        if (this.restoring) return;
        this.s.tasks.scope.refreshAll();
        const wanted = new Set<string>();
        for (const t of this.s.db.state.tasks) {
            const put = (
                kind: InboxItem['kind'],
                key: string,
                detail: string | Msg,
                extra: Partial<Entry> = {},
            ) => {
                wanted.add(key);
                this.add({ kind, key, task: t.id, title: t.title, ...fields('detail', detail), ...extra });
            };
            for (const a of t.assignments) {
                const r = current(a);
                if (!r) continue;
                const scopeFollowup =
                    r.errorMsg?.code === 'scope.pending' &&
                    !t.halted &&
                    !r.stopRequested &&
                    !pendingScope(t, a);
                const st = status(t, a),
                    k =
                        st === 'review'
                            ? 'review'
                            : st === 'missing'
                              ? 'missing'
                              : st === 'failed'
                                ? 'failed'
                                : st === 'stopped' && (r.errorMsg?.code === 'appClosed' || scopeFollowup)
                                  ? 'interrupted'
                                  : null;
                if (r.status === 'paused') {
                    const th = this.s.thread(r.thread);
                    put('limit', 'limit:' + r.id, this.s.limits.detail(th), {
                        thread: r.thread,
                        turn: r.turns.at(-1),
                        assignment: a.id,
                        attempt: r.id,
                    });
                }
                // An ended attempt in its own worktree waits for you to merge or remove that worktree.
                if (
                    a.worktree?.state === 'active' &&
                    r.status !== 'running' &&
                    r.status !== 'paused' &&
                    r.thread
                )
                    put(
                        'merge',
                        'merge:' + a.id + ':' + r.id,
                        msg('inbox.value1Value2Value3', {
                            value1: a.key,
                            value2: a.title,
                            value3: { code: 'worktree.awaitingMerge' },
                        }),
                        { assignment: a.id, attempt: r.id },
                    );
                if (k)
                    put(
                        k,
                        k +
                            ':' +
                            r.id +
                            (scopeFollowup && k === 'interrupted'
                                ? ':' + r.turns.at(-1)
                                : k === 'review' && r.decisions?.length && r.reviewVersion
                                  ? ':' + r.reviewVersion
                                  : ''),
                        msg('inbox.value1Value2Value3', {
                            value1: a.key,
                            value2: a.title,
                            value3:
                                scopeFollowup && k === 'interrupted'
                                    ? { code: 'scope.followup' }
                                    : { code: kindLabels[k] },
                        }),
                        { assignment: a.id, attempt: r.id },
                    );
            }
            for (const i of t.issues ?? []) {
                const review = humanReviewKey(t, i);
                if (review) put('review', review, msg('track.verify'));
                if (i.state !== 'pending') continue;
                put(
                    'review',
                    'issue:' + t.id + ':' + i.id + ':' + i.history.length,
                    concat(
                        msg('track.pending'),
                        ' · ',
                        { code: 'track.' + i.history.at(-1)!.action },
                        ' · ',
                        t.assignments.find(a => a.id === i.source)?.key ?? i.source,
                    ),
                );
            }
            for (const q of t.scopeRequests ?? []) {
                if (q.state !== 'pending') continue;
                const a = t.assignments.find(x => x.id === q.assignment);
                if (a && pendingScope(t, a) === q)
                    put('review', 'scope:' + q.id, concat(msg('scope.title'), ' · ', q.reason), {
                        assignment: a.id,
                        attempt: q.attempt,
                    });
            }
            if (t.phase === 'draft' && t.draft && t.draftTurn)
                put('draft', `draft:${t.id}:${t.draftTurn}`, msg('inbox.assignmentDraftReady'));
            // "All assignments ended" only when every one is done: a stopped or failed one still waits for you.
            if (
                t.phase === 'active' &&
                !t.halted &&
                allDone(t) &&
                (!t.reportToCoordinator || !t.coordinator || this.s.tasks.same(t, t.finishedReport))
            )
                put('taskDone', `taskDone:${t.id}:${signature(t)}`, msg('inbox.allAssignmentsHaveEnded'));
        }
        this.box.close(i => {
            if (i.kind === 'delivery' || i.kind === 'budget' || !i.task || wanted.has(i.key)) return false;
            const task = this.s.db.state.tasks.find(t => t.id === i.task);
            if (i.kind === 'draft') return task?.phase !== 'draft';
            if (i.kind === 'taskDone') return !task || blockedByIssue(task);
            return true;
        });
    }
    tick(now = Date.now()) {
        if (this.s.tasks.scope.refreshAll()) this.s.changed();
        void this.s.limits.tick(now);
        if (!this.s.active.size) return;
        let dirty = false;
        for (const [id, run] of this.s.active) {
            if (this.s.preparing.has(id)) continue;
            if (this.s.pool.get(this.s.key(run.thread))?.alive?.() === false) {
                run.n.end('failed', msg('inbox.providerExitedWithoutEndingTheTurn'), 'crash');
                continue;
            }
            const turn = run.localTurn;
            if (turn) dirty = this.signal(run.thread, turn, now) || dirty;
        }
        if (dirty) this.s.pushIndex();
        else this.s.pushClock(now);
    }
    forget(thread: string, receipts: Set<string>) {
        delete this.waits[thread];
        delete this.lastContact[thread];
        this.stalled.delete(thread);
        this.episodes.delete(thread);
        if (this.target.type === 'thread' && this.target.id === thread) this.target = { type: 'other' };
        this.box.forget(thread, receipts);
    }
    viewing(target: Target) {
        check(target && typeof target === 'object' && !Array.isArray(target));
        if (target.type === 'thread' || target.type === 'task') {
            check(Object.keys(target).length === 2 && id(target.id));
            if (target.type === 'thread') this.s.thread(target.id);
            else this.s.tasks.task(target.id);
        } else
            check((target.type === 'inbox' || target.type === 'other') && Object.keys(target).length === 1);
        this.target = target;
        if (this.box.close(i => seen(i, target), 'user')) this.s.pushIndex();
    }
    action(key: string, action: string) {
        check(id(key));
        const i = this.box.items.find(i => i.id === key && i.state === 'open');
        check(i, tr('inbox.itemClosed'));
        if (action === 'wait') {
            check(i.kind === 'stuck' && i.thread);
            const t = this.s.thread(i.thread),
                q = this.s.island(t.island).quietMinutes;
            this.waits[t.id] = Date.now() + (q[t.options.effort] ?? q.high) * this.minute;
        } else
            check(
                action === 'dismiss' &&
                    (['ledgerRecovery', 'quota', 'budget', 'limit'].includes(i.kind) ||
                        (['loop', 'done', 'failed', 'taskDone'].includes(i.kind) && !i.attempt)),
            );
        this.box.close(x => x === i, 'user');
        this.s.pushIndex();
    }
}
