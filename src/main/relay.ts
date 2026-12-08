import {withMarkers} from '../shared/log-memory';
import {text as fieldText,language,concat,msg as makeMsg,fields} from '../shared/i18n';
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
const clip = (s: string, n: number) => s.length > n ? s.slice(0, n) + tr("provider.truncated") : s;
export function summary(t: Thread, island: string, rows: Event[], goal: string[], files: {
    name: string;
    mtime?: number;
}[], cwd: string) {
    const mods = new Map<string, number>(), commands = new Map<string, {
        cmd: string;
        exit?: number;
    }>(), open = new Map<string, string>(), users: string[] = [], answers = new Map<string, string>();
    let model = '', reason = tr("relay.userDecision"), at = rows.filter(e=>e.kind!=='restore'&&e.kind!=='checkpoint').at(-1)?.at;
    for (const e of withMarkers(rows)) {
        const d = e.data, key = `${e.threadId}:${e.turnId}:${d.id}`;
        if (e.kind === 'turn.started') {
            open.clear();
            model = '';
        }
        if (e.kind === 'model')
            model = d.name;
        if (e.kind === 'turn.ended') {
            at = e.at;
            reason = d.reason === 'budget' ? tr("relay.overBudget") : d.status === 'limit' ? tr("relay.quotaExhausted") : d.status === 'failed' ? tr("relay.unexpectedExit") : tr("relay.userDecision");
        }
        if (e.kind === 'message.done' && d.role === 'user')
            users.push(d.text);
        if (!d.parent && d.role === 'assistant' && ['message.done', 'message.delta'].includes(e.kind))
            answers.set(key, (e.kind === 'message.done' ? '' : answers.get(key) ?? '') + d.text);
        if (e.kind === 'tool.started') {
            open.set(key, fieldText(language(),d,'title') || d.target);
            if (d.type === 'command')
                commands.set(key, { cmd: d.target });
        }
        if (e.kind === 'tool.done') {
            open.delete(key);
            if (d.type === 'command' && !commands.has(key))
                commands.set(key, { cmd: d.target });
            if (commands.has(key) && typeof d.exitCode === 'number')
                commands.get(key)!.exit = d.exitCode;
        }
        if (d.type === 'fileChange')
            for (const p of d.relativePaths ?? (d.fullPaths ?? []).map((p: string) => pathLabel(cwd, p)))
                mods.set(p, e.at);
    }
    const sections = [tr("relay.relayHandoffValue1", {value1: fieldText(language(),t,'title')}), tr("relay.previouslyHandledByIslandValue2EffortValue3", {island: island, value2: model || tr("relay.unknownModel"), value3: t.options.effort || tr("relay.default"), value4: at != null ? stamp(at) + ' ' : '', reason: reason})];
    const section = (title: string, lines: string[]) => {
        if (lines.length)
            sections.push(`## ${title}\n` + lines.join('\n'));
    };
    section(tr("relay.goal"), goal.length ? goal : users.length ? [clip(users[0], 4000), ...users.slice(1).slice(-5).map(x => clip(x, 500))] : []);
    const changed = [...mods].sort((a, b) => b[1] - a[1]).slice(0, 50).map(([f]) => f), cmds = [...commands.values()].slice(-15);
    section(tr("relay.workCompleted"), [...(changed.length ? [tr("relay.filesChanged") + changed.join(tr("punct.list"))] : []), ...(cmds.length ? [tr("relay.commandsRun") + cmds.map(c => tr("relay.value1ExitCodeValue2", {value1: c.cmd, value2: c.exit ?? tr("relay.notReported")})).join(tr("punct.list"))] : [])]);
    const last = [...answers.values()].at(-1);
    section(tr("relay.lastResponse"), last ? [clip(last, 2000)] : []);
    section(tr("relay.remainingWork"), [...(files.length ? [tr("relay.deliverables") + files.map(f => tr("relay.value1Value2", {value1: f.name, value2: f.mtime == null ? tr("relay.missing") : tr("relay.present") + stamp(f.mtime)})).join(tr("punct.list"))] : []), ...(open.size ? [tr("relay.inProgressWhenStopped") + [...open.values()].join(tr("punct.list"))] : [])]);
    section(tr("relay.nextSteps"), [tr(changed.length||files.length?'relay.next.files':'relay.next.state') + (files.length ? tr("relay.theseFilesMustExistWhenFinished") + files.map(f => f.name).join(tr("punct.list")) : '')]);
    return sections.join('\n\n');
}
function context(s: Service, id: string) {
    const t = s.thread(id);
    check(!t.role && !t.relayTo && !s.active.has(id), tr("relay.thisThreadCannotBeRelayedNow"));
    const task = t.task ? s.tasks.task(t.task) : undefined, a = task && t.assignment ? s.tasks.assignment(task, t.assignment) : undefined;
    if (a)
        check(current(a)?.thread === id, tr("relay.relayOnlyFromTheCurrentAssignment"));
    return { t, task, a };
}
export function relayDraft(s: Service, id: string) {
    const { t, task, a } = context(s, id), root = s.db.state.projects.find(p => p.id === t.project)!.path, i = s.island(t.island), dest = s.db.settings.islands.find(x => x.provider !== i.provider) ?? s.db.settings.islands.find(x => x.id !== i.id) ?? i;
    const rows = a ? a.attempts.flatMap(r => (s.db.logs[r.thread] ?? []).filter(e => r.turns.includes(e.turnId!))) : s.db.logs[id] ?? [];
    return { text: summary(t, i.name, rows, a ? [task!.goal, a.brief] : [], (a?.deliverables ?? []).map(name => ({ name, mtime: inspectFile(root, name) ? fs.statSync(path.resolve(root, name)).mtimeMs : undefined })), root), island: dest.id, options: { effort: dest.effort, model: dest.model, permission: dest.provider==='acp'?'ask' as const:t.options.permission, budget: dest.turnBudget?.[dest.effort] ?? null } };
}
export function relay(s: Service, id: string, island: string, msg: string, o: Options) {
    const { t, task, a } = context(s, id);
    const destination=s.island(island);
    validOptions(o,destination.provider,destination.preset);
    check(text(msg, 200000) && msg.trim());
    const model = s.models[island]?.find(x => o.model ? x.model === o.model : x.default);
    check(!model?.efforts.length || !o.effort || model.efforts.includes(o.effort), tr("relay.selectedModelDoesNotSupportThisEffort"));
    let next: string;
    if (a && task) {
        s.limits.preflight(task, a);
        check(task.assignments.filter(a => current(a)?.status === 'running').length < task.maxParallel, tr("relay.parallelTurnLimitReached"));
        Object.assign(a, { island, model: o.model, effort: o.effort, permission: o.permission });
        next = s.tasks.launch(task, a, 'relay', msg, o, 'relay',t);
    }
    else {
        next = s.create(t.project, island);
        s.sendRelay(t,s.thread(next),msg,o);
    }
    const dest = s.thread(next);
    Object.assign(dest,fields('title',concat(makeMsg('relay.relay'),t.titleMsg??t.title)));
    s.monitor.box.close(i => i.thread === id && ['limit', 'budget', 'failed'].includes(i.kind), 'user');
    s.db.save();
    s.changed();
    return next;
}
