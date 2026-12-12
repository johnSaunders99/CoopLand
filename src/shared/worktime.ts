import type { Event } from './types';

export type WorkTime = {
    work: number;
    wait: number;
    approvals: number;
    turns: number;
    reply: string;
    start?: number;
    end?: number;
};

// How long a conversation actually worked: each turn from start to end, minus the time it waited for your
// approval. The gaps between turns (you were away, the task was stopped) do not count.
export function workTime(events: Event[] | undefined, turns?: string[], now = Date.now()): WorkTime {
    const keep = turns && new Set(turns),
        pending = new Set<string>();
    const out: WorkTime = { work: 0, wait: 0, approvals: 0, turns: 0, reply: '' };
    let from = 0,
        busy = false;
    const close = (to: number) => {
        if (busy && to > from) {
            if (pending.size) out.wait += to - from;
            else out.work += to - from;
        }
        from = to;
    };
    for (const e of events ?? []) {
        if (keep && (!e.turnId || !keep.has(e.turnId))) continue;
        if (e.kind === 'turn.started') {
            close(e.at);
            busy = true;
            from = e.at;
            pending.clear();
            out.turns++;
            out.start ??= e.at;
        } else if (e.kind === 'approval.requested') {
            close(e.at);
            pending.add(String(e.data?.id));
            out.approvals++;
        } else if (e.kind === 'approval.resolved') {
            close(e.at);
            pending.delete(String(e.data?.id));
        } else if (e.kind === 'turn.ended') {
            close(e.at);
            busy = false;
            out.end = e.at;
        } else if (e.kind === 'message.done' && e.data?.role !== 'user' && e.data?.text)
            out.reply = String(e.data.text);
    }
    if (busy) close(now);
    return out;
}

export const addWork = (xs: WorkTime[]): WorkTime =>
    xs.reduce(
        (a, x) => ({
            work: a.work + x.work,
            wait: a.wait + x.wait,
            approvals: a.approvals + x.approvals,
            turns: a.turns + x.turns,
            reply: x.reply || a.reply,
            start: a.start == null ? x.start : x.start == null ? a.start : Math.min(a.start, x.start),
            end: a.end == null ? x.end : x.end == null ? a.end : Math.max(a.end, x.end),
        }),
        { work: 0, wait: 0, approvals: 0, turns: 0, reply: '' } as WorkTime,
    );

// A reply as one plain line: links keep their text, Markdown marks and line breaks go.
export const plainLine = (md: string, max = 280) =>
    md
        .replace(/^\s*[-*_]{3,}\s*$/gm, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.|\|)\s*/gm, '')
        .replace(/\*+|`+|\|/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);

// The chat renders Markdown without table support, so a table would show as raw pipes. For a short preview,
// each table row becomes a list item and the header and divider rows go.
export function flatTables(md: string) {
    const lines = md.split(/\r?\n/),
        out: string[] = [];
    const cells = (l: string) =>
        l
            .trim()
            .replace(/^\||\|$/g, '')
            .split('|')
            .map(c => c.trim());
    const divider = (l: string) =>
        l.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
    for (let i = 0; i < lines.length; i++) {
        if (!/^\s*\|/.test(lines[i])) {
            out.push(lines[i]);
            continue;
        }
        if (divider(lines[i]) || divider(lines[i + 1] ?? '')) continue;
        out.push('- ' + cells(lines[i]).filter(Boolean).join(' · '));
    }
    return out.join('\n');
}
