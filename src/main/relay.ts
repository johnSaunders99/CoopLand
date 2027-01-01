import { withMarkers } from '../shared/log-memory';
import { text as fieldText, language, concat, msg as makeMsg, fields } from '../shared/i18n';
import { effortLabel, tr } from '../shared/i18n';
import path from 'node:path';
import fs from 'node:fs';
import type { Service } from './service';
import {
    relayBody,
    relayOptions,
    type Event,
    type Options,
    type RelayAccess,
    type RelayDraft,
    type Thread,
} from '../shared/types';
import { current, planChoices, taskPath } from '../shared/tasks';
import { runningWork } from '../shared/work';
import { pendingDelivery } from '../shared/thread-lock';
import { stamp } from '../shared/quota';
import { check, text, validOptions } from './store';
import { inspectFile } from './task-engine';
import { assignmentHandoff } from './tasks-relay';
import { inside, revealTarget } from './reveal';
import { pathLabel } from './providers/normalize';
import { plainModel } from '../shared/model-name';
import { verifyReport } from './verify';
import { place } from './worktree';
import { finalVerify, plainOutput, type Verification } from '../shared/verify';
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + tr('provider.truncated') : s);
// The last lines of a command's output, without terminal colours, for a failure the next island must see.
export const tail = (s: string, lines = 40, chars = 3000) => {
    const kept = plainOutput(s).replace(/\s+$/, '').split('\n').slice(-lines).join('\n');
    return kept.length > chars ? '…' + kept.slice(-chars) : kept;
};
// B: every message of yours goes along. They are usually short; past the budget the middle ones are left out, and the
// handoff says how many.
export function userMessages(users: string[], budget = 12000) {
    if (!users.length) return [];
    const first = clip(users[0], 4000),
        rest = users.slice(1).map(x => clip(x, 1000)),
        kept: string[] = [];
    let left = budget - first.length;
    for (let k = rest.length - 1; k >= 0 && rest[k].length <= left; k--) {
        left -= rest[k].length;
        kept.unshift(rest[k]);
    }
    const omitted = rest.length - kept.length;
    return [first, ...(omitted ? [tr('relay.omittedMessages', { count: omitted })] : []), ...kept];
}
export function summary(
    t: Thread,
    island: string,
    rows: Event[],
    goal: string[],
    files: {
        name: string;
        mtime?: number;
    }[],
    cwd: string,
) {
    const mods = new Map<string, number>(),
        commands = new Map<
            string,
            {
                cmd: string;
                exit?: number;
            }
        >(),
        open = new Map<string, string>(),
        users: string[] = [],
        unfinished: string[] = [],
        answers = new Map<string, string>(),
        steers = new Map<string, string>(),
        outputs = new Map<string, string>(),
        failed = new Map<string, { cmd: string; exit?: number }>();
    // A recorded request is useful even if the turn didn't finish. Keep it
    // apart from settled goals. A quota stop can follow a complete answer.
    const pending = new Set<string>(),
        complete = new Set<string>();
    const accepted = new Set<string>();
    if (!goal.length)
        for (const e of rows) {
            if (!e.turnId) continue;
            if (e.kind === 'turn.started') pending.add(e.turnId);
            if (e.kind === 'steer' && e.data.state === 'accepted') accepted.add(e.data.id);
            if (
                e.kind === 'message.done' &&
                e.data.role === 'assistant' &&
                !e.data.parent &&
                e.data.text?.trim()
            )
                complete.add(e.turnId);
            if (e.kind === 'turn.ended') {
                if (e.data.status === 'completed' || (e.data.status === 'limit' && complete.has(e.turnId)))
                    pending.delete(e.turnId);
                else pending.add(e.turnId);
            }
        }
    let verify: Verification | undefined;
    let model = '',
        reason = tr('relay.userDecision'),
        at = rows.filter(e => e.kind !== 'restore' && e.kind !== 'checkpoint').at(-1)?.at;
    for (const e of withMarkers(rows)) {
        const d = e.data,
            key = `${e.threadId}:${e.turnId}:${d.id}`;
        if (e.kind === 'turn.started') {
            open.clear();
            model = '';
        }
        if (e.kind === 'model') model = plainModel(d.name) ?? '';
        if (e.kind === 'turn.ended') {
            at = e.at;
            reason =
                d.reason === 'budget'
                    ? tr('relay.overBudget')
                    : d.status === 'limit'
                      ? tr('relay.quotaExhausted')
                      : d.status === 'failed'
                        ? tr('relay.unexpectedExit')
                        : tr('relay.userDecision');
        }
        const requests = e.turnId && pending.has(e.turnId) ? unfinished : users;
        if (e.kind === 'message.done' && d.role === 'user') requests.push(d.text);
        // Words you added while a turn ran: the corrections and limits most likely to be lost.
        if (e.kind === 'steer' && typeof d.text === 'string' && d.text.trim() && !steers.has(d.id)) {
            steers.set(d.id, d.text);
            (d.state && !accepted.has(d.id) ? unfinished : requests).push(d.text);
        }
        if (e.kind === 'verify' && finalVerify(d.status)) verify = d as Verification;
        if (e.kind === 'tool.output' && typeof d.text === 'string' && d.text)
            outputs.set(key, ((outputs.get(key) ?? '') + d.text).slice(-16000));
        if (
            !d.parent &&
            d.role === 'assistant' &&
            (goal.length
                ? e.kind === 'message.done' || e.kind === 'message.delta'
                : e.kind === 'message.done' && d.text?.trim())
        )
            answers.set(key, (e.kind === 'message.done' ? '' : (answers.get(key) ?? '')) + d.text);
        if (e.kind === 'tool.started') {
            open.set(key, fieldText(language(), d, 'title') || d.target);
            if (d.type === 'command') commands.set(key, { cmd: d.target });
        }
        if (e.kind === 'tool.done') {
            open.delete(key);
            if (d.type === 'command' && !commands.has(key)) commands.set(key, { cmd: d.target });
            if (commands.has(key) && typeof d.exitCode === 'number') commands.get(key)!.exit = d.exitCode;
            const c = commands.get(key);
            if (c && typeof d.output === 'string' && d.output) outputs.set(key, d.output.slice(-16000));
            // A failed command stays listed until the same command succeeds later.
            if (c && (typeof d.exitCode === 'number' ? d.exitCode !== 0 : d.status === 'failed'))
                failed.set(key, c);
            else if (c) for (const [k, f] of failed) if (f.cmd === c.cmd) failed.delete(k);
        }
        if (d.type === 'fileChange')
            for (const p of d.relativePaths ?? (d.fullPaths ?? []).map((p: string) => pathLabel(cwd, p)))
                mods.set(p, e.at);
    }
    const sections = [
        tr('relay.relayHandoffValue1', { value1: fieldText(language(), t, 'title') }),
        tr('relay.previouslyHandledByIslandValue2EffortValue3', {
            island: island,
            value2: model || tr('relay.unknownModel'),
            value3: effortLabel(t.options.effort) || tr('relay.default'),
            value4: at != null ? stamp(at) + ' ' : '',
            reason: reason,
        }),
    ];
    const section = (title: string, lines: string[]) => {
        if (lines.length) sections.push(`## ${title}\n` + lines.join('\n'));
    };
    section(
        tr('relay.goal'),
        goal.length
            ? [
                  ...goal,
                  ...(steers.size
                      ? [tr('relay.userNotes'), ...[...steers.values()].slice(-10).map(x => clip(x, 1000))]
                      : []),
              ]
            : userMessages(users),
    );
    if (!goal.length) section(tr('r5Draft.unfinished'), userMessages(unfinished));
    const changed = [...mods]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 50)
            .map(([f]) => f),
        cmds = [...commands.values()].slice(-15);
    section(tr('relay.workCompleted'), [
        ...(changed.length ? [tr('relay.filesChanged') + changed.join(tr('punct.list'))] : []),
        ...(cmds.length
            ? [
                  tr('relay.commandsRun') +
                      cmds
                          .map(c =>
                              tr('relay.value1ExitCodeValue2', {
                                  value1: c.cmd,
                                  value2: c.exit ?? tr('relay.notReported'),
                              }),
                          )
                          .join(tr('punct.list')),
              ]
            : []),
    ]);
    const last = [...answers.values()].at(-1);
    section(tr('relay.lastResponse'), last ? [clip(last, 2000)] : []);
    // Read on this machine, so the next island knows which test failed without spending tokens on a rerun.
    const failures = [...failed].slice(-3).map(([k, c]) => ({
        title: tr('relay.failedCommand', { command: c.cmd, code: c.exit ?? tr('relay.notReported') }),
        output: outputs.get(k) ?? '',
    }));
    if (verify && verify.status !== 'passed')
        failures.push({ title: verifyReport({ ...verify, output: undefined }), output: verify.output ?? '' });
    section(
        tr('relay.failedOutput'),
        failures.map(
            f =>
                f.title +
                '\n' +
                (f.output.trim() ? '```\n' + tail(f.output) + '\n```' : tr('relay.noOutput')),
        ),
    );
    section(tr('relay.remainingWork'), [
        ...(files.length
            ? [
                  tr('relay.deliverables') +
                      files
                          .map(f =>
                              tr('relay.value1Value2', {
                                  value1: f.name,
                                  value2:
                                      f.mtime == null
                                          ? tr('relay.missing')
                                          : tr('relay.present') + stamp(f.mtime),
                              }),
                          )
                          .join(tr('punct.list')),
              ]
            : []),
        ...(open.size ? [tr('relay.inProgressWhenStopped') + [...open.values()].join(tr('punct.list'))] : []),
    ]);
    section(tr('relay.nextSteps'), [
        tr(changed.length || files.length ? 'relay.next.files' : 'relay.next.state') +
            (files.length
                ? tr('relay.theseFilesMustExistWhenFinished') + files.map(f => f.name).join(tr('punct.list'))
                : ''),
        tr('relay.readSource'),
    ]);
    return sections.join('\n\n');
}
function context(s: Service, id: string) {
    const t = s.thread(id);
    check(
        !t.council && !s.council.running(id) && !t.role && !t.relayTo,
        tr('relay.thisThreadCannotBeRelayedNow'),
    );
    // Called for both preview and commit, before creating a recipient, an attempt or a receipt.
    // Task ownership alone forbids deletion, not a handoff from the current assignment.
    for (const owner of s.collab.relayFamily(t)) {
        const work = s.work(owner.id).find(runningWork);
        if (work || s.turnInFlight(owner) || s.collab.scheduledTurn(owner)) {
            const name = work?.title || fieldText(language(), owner, 'title') || tr('thread.new');
            throw Error(tr('relay.waitForWork', { name: clip(name, 100) }));
        }
        check(![...s.verifier.live.values()].some(v => v.thread === owner.id), tr('relay.waitForVerify'));
        check(!pendingDelivery(s.db.state, owner.id), tr('polish.pending'));
    }
    check(!s.checkpoints.exclusive.has(place(s, t).key), tr('thread.aRestoreOrCleanupIsInProgress'));
    const task = t.task ? s.tasks.task(t.task) : undefined,
        a = task && t.assignment ? s.tasks.assignment(task, t.assignment) : undefined;
    if (a) check(current(a)?.thread === id, tr('relay.relayOnlyFromTheCurrentAssignment'));
    const i = s.island(t.island);
    const permission = a?.permission ?? t.options.permission;
    const access: RelayAccess =
        t.workerAccess === 'read' || t.options.permission === 'read' || permission === 'read'
            ? 'read'
            : t.workerAccess === 'ask'
              ? 'ask'
              : permission === 'full' && i.provider === 'acp'
                ? 'turbo'
                : permission;
    return { t, task, a, i, access };
}

// Both the handoff preview and Reveal use the current thread's workspace and live project grants.
export function threadFiles(s: Service, t: Thread) {
    const project = s.db.state.projects.find(p => p.id === t.project)!,
        root = place(s, t).cwd || project.path;
    return {
        root,
        mtime(name: string) {
            if (!inspectFile(root, name, 0, project.extra)) return;
            // The file can disappear between inspection and reading its timestamp.
            return fs.statSync(path.resolve(root, name), { throwIfNoEntry: false })?.mtimeMs;
        },
        reveal(file: string) {
            check(typeof file === 'string' && file.length <= 4096, tr('flow.outside'));
            if (!path.isAbsolute(file) || inside(root, file)) return revealTarget(root, file);
            // Only an absolute, registered path can choose a different root. A replacement
            // junction at the registration itself must not grant access to its new target.
            const grant = taskPath(file, false, project.extra).extra;
            check(
                grant &&
                    !path.relative(grant, fs.realpathSync.native(grant)) &&
                    fs.statSync(grant).isDirectory(),
                tr('flow.outside'),
            );
            return revealTarget(grant, file);
        },
    };
}
export function relayDraft(s: Service, id: string): RelayDraft {
    const { t, task, a, i, access } = context(s, id),
        files = threadFiles(s, t),
        available = s.db.settings.islands.filter(
            x => access !== 'read' || planChoices(x).permissions.includes('read'),
        ),
        dest =
            (access === 'turbo' ? available.find(x => x.id !== i.id && x.provider === 'acp') : undefined) ??
            available.find(x => x.provider !== i.provider) ??
            available.find(x => x.id !== i.id) ??
            i;
    const rows = a
        ? a.attempts.flatMap(r => (s.db.logs[r.thread] ?? []).filter(e => r.turns.includes(e.turnId!)))
        : (s.db.logs[id] ?? []);
    const content = summary(
        t,
        i.name,
        rows,
        a ? [task!.goal, a.brief] : [],
        (a?.deliverables ?? []).map(name => ({ name, mtime: files.mtime(name) })),
        files.root,
    );
    const appendix = a ? assignmentHandoff(a, '') : '';
    const body = relayBody(content, appendix);
    return {
        text: a ? assignmentHandoff(a, body) : body,
        appendix,
        access,
        island: dest.id,
        options: relayOptions(access, dest, planChoices(dest).permissions),
    };
}
export function relay(s: Service, id: string, island: string, msg: string, o: Options) {
    const { t, task, a, access } = context(s, id);
    const destination = s.island(island);
    validOptions(o, destination.provider, destination.preset, s.models[island], destination.model);
    check(access !== 'read' || o.permission === 'read', tr('relay.readOnlyRequired'));
    check(t.workerAccess !== 'ask' || o.permission !== 'full', tr('store.invalidTurnSettings'));
    check(text(msg, 200000) && msg.trim());
    let next: string;
    if (a && task) {
        s.limits.preflight(task, a);
        check(
            task.assignments.filter(a => current(a)?.status === 'running').length < task.maxParallel,
            tr('relay.parallelTurnLimitReached'),
        );
        // TaskEngine.launch attaches the approved appendix after all edits. Keep any notes
        // added after it, and never change the source grant if launch rejects a stale path.
        const body = relayBody(msg, assignmentHandoff(a, ''));
        check(body.trim(), tr('thread.messageIsEmptyOrTooLong'));
        const previous = { island: a.island, model: a.model, effort: a.effort, permission: a.permission };
        Object.assign(a, { island, model: o.model, effort: o.effort, permission: o.permission });
        try {
            next = s.tasks.launch(task, a, 'relay', body, o, 'relay', t);
        } catch (err) {
            if (current(a)?.thread === id) Object.assign(a, previous);
            throw err;
        }
    } else {
        next = s.create(t.project, island, o);
        s.sendRelay(t, s.thread(next), msg, o);
    }
    const dest = s.thread(next);
    Object.assign(dest, fields('title', concat(makeMsg('relay.relay'), t.titleMsg ?? t.title)));
    s.monitor.box.close(i => i.thread === id && ['limit', 'budget', 'failed'].includes(i.kind), 'user');
    s.db.save();
    s.changed();
    return next;
}

type SourceEntry = {
    kind: 'user' | 'assistant' | 'command' | 'files' | 'verify' | 'turn';
    text: string;
    exit?: number | null;
    output?: string;
    status?: string;
};
// B: what coopland_read_source returns to a relay destination: the conversation it was handed off from, read-only,
// numbered oldest first. Replies and outputs are clipped and one page stays under about 24k characters.
export function sourceLog(s: Service, t: Thread, from: number, count: number) {
    const entries: SourceEntry[] = [],
        at = new Map<string, number>();
    const put = (key: string, entry: SourceEntry) => {
        const k = at.get(key);
        if (k === undefined) {
            at.set(key, entries.length);
            entries.push(entry);
        } else entries[k] = { ...entries[k], ...entry };
        return at.get(key)!;
    };
    for (const e of withMarkers(s.db.logs[t.id] ?? [])) {
        const d = e.data,
            key = `${e.turnId}:${d.id}`;
        if (e.kind === 'message.done' && d.role === 'user')
            entries.push({ kind: 'user', text: d.text ?? '' });
        else if (e.kind === 'steer' && typeof d.text === 'string')
            put('steer:' + d.id, { kind: 'user', text: d.text, status: d.state });
        else if (
            !d.parent &&
            d.role === 'assistant' &&
            (e.kind === 'message.done' || (t.assignment && e.kind === 'message.delta'))
        ) {
            const k = at.get('a:' + key);
            put('a:' + key, {
                kind: 'assistant',
                text:
                    e.kind === 'message.done'
                        ? (d.text ?? '')
                        : (k === undefined ? '' : entries[k].text) + (d.text ?? ''),
            });
        } else if (e.kind === 'tool.started' && d.type === 'command')
            put('c:' + key, { kind: 'command', text: d.target ?? '' });
        else if (e.kind === 'tool.output' && at.has('c:' + key) && d.text) {
            const x = entries[at.get('c:' + key)!];
            x.output = ((x.output ?? '') + d.text).slice(-16000);
        } else if (e.kind === 'tool.done' && at.has('c:' + key)) {
            const x = entries[at.get('c:' + key)!];
            if (typeof d.exitCode === 'number') x.exit = d.exitCode;
            if (typeof d.output === 'string' && d.output) x.output = d.output.slice(-16000);
            x.status = d.status;
        } else if (e.kind === 'tool.started' && d.type === 'fileChange')
            put('f:' + key, { kind: 'files', text: (d.relativePaths ?? d.fullPaths ?? []).join(', ') });
        else if (e.kind === 'verify' && finalVerify(d.status))
            entries.push({
                kind: 'verify',
                text: verifyReport({ ...d, output: undefined } as Verification),
                output: d.status === 'passed' ? undefined : d.output,
            });
        else if (e.kind === 'turn.ended') entries.push({ kind: 'turn', text: String(d.status ?? '') });
    }
    const shown = (x: SourceEntry) => ({
        kind: x.kind,
        text: clip(x.text, x.kind === 'command' ? 1000 : 4000),
        ...(x.exit !== undefined ? { exitCode: x.exit } : {}),
        ...(x.status ? { status: x.status } : {}),
        ...(x.output?.trim() ? { output: tail(x.output, 40, 2000) } : {}),
    });
    const page: ({ n: number } & ReturnType<typeof shown>)[] = [];
    let size = 0;
    for (let n = from; n < Math.min(entries.length, from + count); n++) {
        const v = { n, ...shown(entries[n]) };
        size += JSON.stringify(v).length;
        if (page.length && size > 24000) break;
        page.push(v);
    }
    return {
        title: fieldText(language(), t, 'title'),
        total: entries.length,
        entries: page,
        next: from + page.length < entries.length ? from + page.length : null,
    };
}
