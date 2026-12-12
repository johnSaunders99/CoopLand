import { withMarkers } from '../shared/log-memory';
import { text as fieldText, language, concat, msg as makeMsg, fields } from '../shared/i18n';
import { tr } from '../shared/i18n';
import path from 'node:path';
import fs from 'node:fs';
import type { Service } from './service';
import type { Event, Options, Thread } from '../shared/types';
import { current } from '../shared/tasks';
import { stamp } from '../shared/quota';
import { check, text, validOptions } from './store';
import { inspectFile } from './task-engine';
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
        answers = new Map<string, string>(),
        steers = new Map<string, string>(),
        outputs = new Map<string, string>(),
        failed = new Map<string, { cmd: string; exit?: number }>();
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
        if (e.kind === 'message.done' && d.role === 'user') users.push(d.text);
        // Words you added while a turn ran: the corrections and limits most likely to be lost.
        if (e.kind === 'steer' && typeof d.text === 'string' && d.text.trim() && !steers.has(d.id)) {
            steers.set(d.id, d.text);
            users.push(d.text);
        }
        if (e.kind === 'verify' && finalVerify(d.status)) verify = d as Verification;
        if (e.kind === 'tool.output' && typeof d.text === 'string' && d.text)
            outputs.set(key, ((outputs.get(key) ?? '') + d.text).slice(-16000));
        if (!d.parent && d.role === 'assistant' && ['message.done', 'message.delta'].includes(e.kind))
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
            value3: t.options.effort || tr('relay.default'),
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
    check(!t.role && !t.relayTo && !s.active.has(id), tr('relay.thisThreadCannotBeRelayedNow'));
    const task = t.task ? s.tasks.task(t.task) : undefined,
        a = task && t.assignment ? s.tasks.assignment(task, t.assignment) : undefined;
    if (a) check(current(a)?.thread === id, tr('relay.relayOnlyFromTheCurrentAssignment'));
    return { t, task, a };
}
export function relayDraft(s: Service, id: string) {
    const { t, task, a } = context(s, id),
        root = place(s, t).cwd || s.db.state.projects.find(p => p.id === t.project)!.path,
        i = s.island(t.island),
        dest =
            s.db.settings.islands.find(x => x.provider !== i.provider) ??
            s.db.settings.islands.find(x => x.id !== i.id) ??
            i;
    const rows = a
        ? a.attempts.flatMap(r => (s.db.logs[r.thread] ?? []).filter(e => r.turns.includes(e.turnId!)))
        : (s.db.logs[id] ?? []);
    return {
        text: summary(
            t,
            i.name,
            rows,
            a ? [task!.goal, a.brief] : [],
            (a?.deliverables ?? []).map(name => ({
                name,
                mtime: inspectFile(root, name) ? fs.statSync(path.resolve(root, name)).mtimeMs : undefined,
            })),
            root,
        ),
        island: dest.id,
        options: {
            effort: dest.effort,
            model: dest.model,
            permission: dest.provider === 'acp' ? ('ask' as const) : t.options.permission,
            budget: dest.turnBudget?.[dest.effort] ?? null,
        },
    };
}
export function relay(s: Service, id: string, island: string, msg: string, o: Options) {
    const { t, task, a } = context(s, id);
    const destination = s.island(island);
    validOptions(o, destination.provider, destination.preset);
    check(text(msg, 200000) && msg.trim());
    const model = s.models[island]?.find(x => (o.model ? x.model === o.model : x.default));
    check(
        !model?.efforts.length || !o.effort || model.efforts.includes(o.effort),
        tr('relay.selectedModelDoesNotSupportThisEffort'),
    );
    let next: string;
    if (a && task) {
        s.limits.preflight(task, a);
        check(
            task.assignments.filter(a => current(a)?.status === 'running').length < task.maxParallel,
            tr('relay.parallelTurnLimitReached'),
        );
        Object.assign(a, { island, model: o.model, effort: o.effort, permission: o.permission });
        next = s.tasks.launch(task, a, 'relay', msg, o, 'relay', t);
    } else {
        next = s.create(t.project, island);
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
        else if (e.kind === 'steer' && typeof d.text === 'string' && !at.has('steer:' + d.id))
            put('steer:' + d.id, { kind: 'user', text: d.text });
        else if (
            !d.parent &&
            d.role === 'assistant' &&
            (e.kind === 'message.delta' || e.kind === 'message.done')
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
        ...(x.kind === 'command' && x.status ? { status: x.status } : {}),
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
