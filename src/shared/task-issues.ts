import type { Task } from './tasks';
import { tr } from './i18n';

export type IssueState = 'pending' | 'waiting' | 'accepted' | 'verify' | 'closed';
export type IssueEvent = {
    action:
        | 'report'
        | 'forward'
        | 'accept'
        | 'reject'
        | 'timeout'
        | 'lost'
        | 'withdraw'
        | 'reopen'
        | 'fix'
        | 'pass'
        | 'fail'
        | 'changed';
    at: number;
    actor: string;
    attempt?: string;
    turn?: string;
    evidence?: string;
    version?: string;
    owner?: string;
    reviewer?: string;
    snapshot?: string;
    previousReviewerAttempt?: string;
    sameConditions?: boolean;
};
export type TaskIssue = {
    id: string;
    task: string;
    source: string;
    attempt: string;
    request?: string;
    coordinator?: string;
    evidence: string;
    owner: string;
    state: IssueState;
    due: number;
    fix?: IssueEvent & { version: string; reviewer: string; snapshot: string };
    history: IssueEvent[];
};

// The board records evidence from existing attempts. Neither a role in a
// receipt nor this command is a tool permission or an instruction to run.
export type IssueCommand = { op: 'issue'; task: string; revision: number; evidence: string } & (
    | { action: 'report'; source: string; attempt: string; owner: string }
    | ({ id: string; sequence: number } & (
          | { action: 'withdraw' }
          | { action: 'reopen'; owner: string }
          | { action: 'accept' | 'reject'; owner: string; attempt: string }
          | { action: 'fix'; owner: string; attempt: string; turn: string; version: string; reviewer: string }
          | {
                action: 'pass' | 'fail';
                version: string;
                reviewer: string;
                attempt?: string;
                turn?: string;
                sameConditions?: boolean;
            }
      ))
);

export const concerns = (i: TaskIssue, id: string) =>
    i.source === id || i.owner === id || i.fix?.reviewer === id;
export const blockedByIssue = (t: Task, id?: string) =>
    !!t.issues?.some(i => i.state !== 'closed' && (!id || i.owner === id || i.source === id));
export const issueOwner = (i: TaskIssue) =>
    i.state === 'pending'
        ? 'coordinator'
        : i.state === 'closed'
          ? undefined
          : i.state === 'verify'
            ? i.fix?.reviewer
            : i.owner;
export const issueLabel = (t: Task, id: string) =>
    id === 'human'
        ? tr('external.user')
        : id === 'coordinator'
          ? tr('insights.goal.role.coordinator')
          : (t.assignments.find(a => a.id === id)?.key ?? id);
export function issueLine(t: Task, i: TaskIssue) {
    const next = issueOwner(i);
    return [
        issueLabel(t, i.source) + ' → ' + issueLabel(t, i.owner),
        tr('track.' + i.state),
        i.fix?.version,
        next ? issueLabel(t, next) : i.fix && issueLabel(t, i.fix.reviewer),
    ]
        .filter(Boolean)
        .join(' · ');
}

// No quoted evidence or private thread data in model-facing projections.
export function issueStatus(t: Task, id?: string) {
    const issues = t.issues?.filter(i => !id || concerns(i, id));
    return issues?.length
        ? {
              issues: issues.map(i => ({
                  id: i.id,
                  request: i.request,
                  source: i.source,
                  attempt: i.attempt,
                  owner: i.owner,
                  state: i.state,
                  responsible: issueOwner(i),
                  version: i.fix?.version,
                  reviewer: i.fix?.reviewer,
                  last: i.history.at(-1)?.action,
                  sequence: i.history.length,
                  due: i.state === 'pending' || i.state === 'closed' ? undefined : i.due,
              })),
              issueBlocked: blockedByIssue(t, id),
          }
        : {};
}

// Signing a human receipt still needs an actual independent run. For an
// unassigned reviewer there is no per-row baseline: fail closed on a tied clock.
export function reviewRuns(t: Task, i: TaskIssue) {
    const f = i.fix;
    if (!f || i.state !== 'verify') return [];
    const fixers = new Set(i.history.filter(h => h.action === 'fix').map(h => h.actor));
    const owner = t.assignments.find(a => a.id === i.owner)?.attempts.at(-1);
    return t.assignments.flatMap(a => {
        const v = a.attempts.at(-1);
        if (
            !owner ||
            a.task !== t.id ||
            a.id === i.owner ||
            fixers.has(a.id) ||
            !v ||
            v.id === owner.id ||
            !v.thread ||
            v.thread === owner.thread ||
            !v.turns.at(-1)
        )
            return [];
        if (
            f.reviewer === 'human'
                ? v.startedAt <= f.at
                : a.id !== f.reviewer || v.startedAt < f.at || v.id === f.previousReviewerAttempt
        )
            return [];
        if (v.status !== 'completed' && v.verify?.status !== 'failed') return [];
        return [{ row: a, attempt: v }];
    });
}
export function freshEvidence(i: TaskIssue, text: string) {
    const note = text.trim();
    return !!note && note !== i.evidence.trim() && !i.history.some(h => h.evidence?.trim() === note);
}
