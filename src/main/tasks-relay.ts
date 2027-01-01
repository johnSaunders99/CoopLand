import { tr } from '../shared/i18n';
import type { Service } from './service';
import { publicText } from './collab-mcp';
import { check } from './store';
import { cleanPath, current, type Assignment, type Input } from '../shared/tasks';

type Paths = Pick<Input, 'writeScope' | 'deliverables' | 'brief'>;

const reviewMarker = '\n\n## [review] ';
export const reviewAppendix = (context: string) => reviewMarker + context;

// A handoff may stay open while a new review is submitted. Strip only the
// unchanged, generated appendix; never forward an obsolete pass as user prose.
export function withoutReviewAppendix(message: string, context: string) {
    const section = reviewAppendix(context);
    const body = context ? message.replaceAll(section, '') : message;
    if (body.includes(reviewMarker)) throw Error(tr('review.changed'));
    return body;
}

// There is no separate report field. Highlight conventional report files without turning a
// reference in the brief into permission to write it, or adding a new required deliverable.
function reportPaths(a: Paths) {
    const reports = new Set(
        [...a.deliverables, ...a.writeScope].filter(
            p => !p.endsWith('/') && /^docs\/reports\/|(?:^|[\/_.-])report\.(?:md|html?)$/i.test(p),
        ),
    );
    // Older briefs sometimes named the report only in prose. Keep project-relative references
    // even if the user shortened the editable summary, but never copy the entire conversation.
    const refs =
        /([`"'])(docs\/reports\/[^\r\n`"']+)\1|(?<![\w/:.-])docs\/reports\/[\p{L}\p{N}._/-]+\.(?:md|html?)\b/giu;
    for (const [raw, , quoted] of a.brief.replaceAll('\\', '/').matchAll(refs)) {
        const ref = quoted ?? raw;
        try {
            const p = cleanPath(ref, true);
            if (p === ref) reports.add(p);
        } catch {
            // Not a project path.
        }
    }
    return [...reports];
}

// Only normalized work events and accepted corrections belonging to these
// assignments. No message search, remote sessions, raw tool output or history fallback.
export function assignmentProgress(s: Service, a: Assignment) {
    const files = new Set<string>(),
        corrections = new Set<string>();
    const threads = new Map<string, Set<string>>();
    for (const attempt of a.attempts) {
        if (!attempt.thread && !attempt.turns.length) continue;
        const turns = threads.get(attempt.thread) ?? new Set<string>();
        for (const turn of attempt.turns) turns.add(turn);
        threads.set(attempt.thread, turns);
    }
    for (const [id, turns] of threads) {
        const th = s.thread(id);
        check(
            th.project === s.tasks.task(a.task).project &&
                th.task === a.task &&
                th.assignment === a.id &&
                !th.delegatedFrom &&
                !th.council &&
                !th.externalOrigin &&
                !th.role,
            tr('relay.relayOnlyFromTheCurrentAssignment'),
        );
        for (const e of s.db.logs[id] ?? []) {
            if (e.threadId !== id || !e.turnId || !turns.has(e.turnId) || e.data.parent) continue;
            const d = e.data;
            if (
                e.kind === 'steer' &&
                d.state === 'accepted' &&
                typeof d.text === 'string' &&
                !d.text.startsWith('[coopland:scope]')
            )
                corrections.add(publicText(d.text).slice(0, 1000));
            if (e.kind === 'tool.done' && d.type === 'fileChange' && d.status !== 'failed') {
                const paths = d.relativePaths ?? d.fullPaths;
                if (Array.isArray(paths))
                    for (const name of paths)
                        if (typeof name === 'string') files.add(publicText(name).slice(0, 512));
            }
        }
    }
    return [
        corrections.size && tr('relay.userNotes') + '\n' + JSON.stringify([...corrections].slice(-10)),
        files.size && tr('relay.filesChanged') + JSON.stringify([...files].slice(-24)),
    ]
        .filter(Boolean)
        .join('\n');
}

export function assignmentHeader(a: Assignment, permission: string = a.permission) {
    return JSON.stringify({
        task: a.task,
        assignment: a.id,
        key: a.key,
        round: a.round,
        CLI: permission,
        ...(permission === 'full' && { fullOnACP: 'turbo' }),
    });
}

export function assignmentContext(
    a: Assignment,
    permission: string = a.permission,
    automaticRevision = false,
) {
    const previous = current(a);
    const revision = a.attempts
        .flatMap(r => r.decisions ?? [])
        .filter(d => d.action === 'revise')
        .at(-1);
    return [
        assignmentHeader(a, permission),
        tr('scope.guide'),
        tr('engine.yourAssignment') + a.brief,
        !automaticRevision && a.collaboration?.criteria.join('\n'),
        revision?.note && tr('review.note', { note: revision.note }),
        previous &&
            tr('relay.workCompleted') +
                tr('punct.colon') +
                JSON.stringify({
                    previousAttempt: previous.id,
                    status: previous.previousStatus ?? previous.status,
                    progress: previous.failure?.progress ?? 'unknown',
                    verification: previous.verify?.status,
                }),
        tr('relay.remainingWork') +
            tr('punct.colon') +
            (a.deliverables.join(tr('punct.list')) || tr('review.unverified')),
        tr('relay.nextSteps') +
            tr('punct.colon') +
            tr(a.deliverables.length ? 'relay.next.files' : 'relay.next.state'),
    ]
        .filter(Boolean)
        .join('\n');
}

// Attach the approved paths at delivery, after edits and outside the clipped conversation history.
export function assignmentHandoff(a: Paths, message: string) {
    const reports = reportPaths(a);
    const context = 'task' in a && 'id' in a ? assignmentContext(a as Assignment) : '';
    if (!a.writeScope.length && !a.deliverables.length && !reports.length) return message;
    const section = [
        '## ' + tr('relay.assignmentPaths'),
        context,
        '- ' + tr('task.writablePaths') + ' (writeScope)' + tr('punct.colon') + JSON.stringify(a.writeScope),
        '- ' +
            tr('task.deliverables') +
            ' (deliverables)' +
            tr('punct.colon') +
            JSON.stringify(a.deliverables),
        reports.length ? '- ' + tr('relay.reportPaths') + tr('punct.colon') + JSON.stringify(reports) : '',
    ]
        .filter(Boolean)
        .join('\n');
    return message.endsWith(section) ? message : message + '\n\n' + section;
}
