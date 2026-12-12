import type { InboxItem } from './types';

export const strip = {
    grip: 32,
    pitch: 128,
    mail: 46,
    rowHeight: 212,
    cardWidth: 350,
    cardRoom: 224,
} as const;
export const islandX = (index: number) => strip.grip + index * strip.pitch;
export const rowWidth = (count: number) => islandX(count) + strip.mail;

// One actionable card across the whole row. Approvals take precedence over questions.
export function floatCard(inbox: InboxItem[]) {
    let approval: InboxItem | undefined,
        question: InboxItem | undefined,
        approvals = 0;
    for (const i of inbox) {
        if (i.state !== 'open' || !i.thread || !i.request) continue;
        if (i.kind === 'approval') {
            approvals++;
            if (!approval || i.at < approval.at) approval = i;
        }
        if (i.kind === 'question' && (!question || i.at < question.at)) question = i;
    }
    return approval
        ? { item: approval, action: 'decide' as const, more: approvals - 1 }
        : question
          ? { item: question, action: 'open' as const, more: 0 }
          : undefined;
}
