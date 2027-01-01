import { tr, say } from '../shared/i18n';
import { planInput } from '../shared/task-plan-blocks';
import { current, nextPlanOffer, taskThreadLog, type Command, type Task } from '../shared/tasks';
import {
    reworkRows,
    reworkConflicts,
    reworkVersion,
    settledBoard,
    type Selection,
    type ReworkTask,
} from '../shared/task-rework';
import { boardVersion, checkBoardRows, planVersion } from './task-changes';
import { fingerprint } from './receipts';
import { check } from './store';
import { writeConflicts } from './task-scope';
import type { Service } from './service';
import type { TaskReviews } from './task-reviews';

type Save = Extract<Command, { op: 'autosave' }>;
type Change = Save | Extract<Command, { op: 'confirmPlan' | 'cancelRound' }>;
const stale = () => tr('cardPlan.stale');

function derive(
    s: Service,
    t: Task,
    reviews: TaskReviews,
    pick: Selection,
    lang: typeof s.db.settings.language,
) {
    check(pick && pick.version === reworkVersion(t) && settledBoard(t), stale());
    const entries = reworkRows(t, pick, lang);
    check(entries && pick.reason.trim(), stale());
    const versions = entries.map(({ source }) => {
        const r = current(source)!;
        const snapshot = reviews.reviewSnapshot(t, source, r);
        check(!r.reviewVersion || snapshot.version === r.reviewVersion, tr('review.changed'));
        return snapshot.version;
    });
    return { entries, evidence: fingerprint(boardVersion(s, t), JSON.stringify(versions)) };
}

// TaskPlans commits the task and its draft together. Attach only server-derived
// evidence before that synchronous transaction; roll back our fields on failure.
export function changeRework(
    s: Service,
    t: ReworkTask,
    reviews: TaskReviews,
    c: Change,
    commit: (command: Change) => void,
) {
    const prior = t.reworkDraft,
        links = t.reworkLinks;
    check(c.revision === (t.planRevision ?? 0), stale());
    try {
        if (c.op === 'autosave' && 'rework' in c) {
            const thread = t.coordinator?.thread;
            check(
                !prior &&
                    !t.roundDraft &&
                    !t.draftOffer &&
                    Array.isArray(c.assignments) &&
                    !c.assignments.length &&
                    (!thread ||
                        (!s.turnInFlight(s.thread(thread)) &&
                            !nextPlanOffer(t, taskThreadLog(t, thread, s.db.logs[thread])))),
                stale(),
            );
            const lang = s.db.settings.language;
            const pick = c.rework as Selection;
            const { entries, evidence } = derive(s, t, reviews, pick, lang);
            const { fix, recheck, reason, version } = pick;
            t.reworkDraft = { fix: [...fix], recheck: [...recheck], reason, version, lang, evidence };
            return commit({
                ...c,
                assignments: [...t.assignments.map(planInput), ...entries.map(x => x.row)],
            });
        }
        check(prior && t.roundDraft, stale());
        if (c.op === 'confirmPlan') {
            const { entries, evidence } = derive(s, t, reviews, prior, prior.lang);
            const rows = t.roundDraft.slice(t.assignments.length);
            check(
                evidence === prior.evidence &&
                    rows.length === entries.length &&
                    planVersion(t.assignments) === planVersion(t.roundDraft.slice(0, t.assignments.length)),
                stale(),
            );
            const routes = checkBoardRows(s, t, rows);
            const conflicts = reworkConflicts(t, rows);
            const next = entries.map(({ source, row, check: recheck, round }, i) => {
                const x = rows[i],
                    r = current(source)!;
                check(
                    x.key === row.key &&
                        x.brief === row.brief &&
                        JSON.stringify(x.dependsOn) === JSON.stringify(row.dependsOn) &&
                        (row.gate !== 'review' || x.gate === 'review') &&
                        routes.has(x.key),
                    stale(),
                );
                const overlap = conflicts[i];
                if (overlap) throw Error(say(s.db.settings.language, overlap));
                check(
                    !writeConflicts(s, t, { ...x, task: t.id, id: '', attempts: [] }).length,
                    tr('rework.conflict'),
                );
                return {
                    key: x.key,
                    round,
                    source: source.id,
                    attempt: r.id,
                    turn: r.turns.at(-1),
                    version: r.reviewVersion,
                    recheck,
                    route: routes.get(x.key)!,
                };
            });
            t.reworkLinks = [...(links ?? []), ...next];
        }
        if (c.op !== 'autosave') delete t.reworkDraft;
        return commit(c);
    } catch (error) {
        // An exception after commit (for example, during queue advancement)
        // must never resurrect a draft that was already approved.
        if ((t.planRevision ?? 0) !== c.revision) throw error;
        if (prior) t.reworkDraft = prior;
        else delete t.reworkDraft;
        if (links) t.reworkLinks = links;
        else delete t.reworkLinks;
        throw error;
    }
}

export function reworkRoute(t: ReworkTask, key: string, round?: number) {
    return t.reworkLinks?.find(x => x.key === key && x.round === round)?.route;
}
