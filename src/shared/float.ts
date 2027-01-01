import type { InboxItem } from './types';

export const strip = {
    grip: 32,
    pitch: 128,
    mail: 46,
    rowHeight: 212,
    cardWidth: 350,
    cardRoom: 224,
} as const;
export const compactStrip = {
    grip: 24,
    toggle: 26,
    pitch: 42,
    mail: 38,
    rowHeight: 52,
    pad: 8,
} as const;
export const islandX = (index: number) => strip.grip + index * strip.pitch;
export const rowWidth = (count: number) => islandX(count) + strip.mail;
export const compactRowWidth = (count: number) =>
    compactStrip.grip +
    compactStrip.toggle +
    Math.max(1, count) * compactStrip.pitch +
    compactStrip.mail +
    compactStrip.pad;

// Open the request card below the row when the bar is docked near the top of the screen.
export const cardOpensBelow = (
    rowY: number | undefined,
    areaTop: number,
    cardRoom: number = strip.cardRoom,
) => rowY !== undefined && rowY - areaTop < cardRoom;

// One actionable card across the whole row. Approvals take precedence over questions.
export function floatCard(inbox: InboxItem[]) {
    let approval: InboxItem | undefined,
        question: InboxItem | undefined,
        council: InboxItem | undefined,
        approvals = 0;
    for (const i of inbox) {
        if (i.state !== 'open' || !i.thread || i.deferred) continue;
        if (i.kind === 'council' && (!council || i.at < council.at)) council = i;
        if (!i.request) continue;
        if (i.kind === 'approval') {
            approvals++;
            if (!approval || i.at < approval.at) approval = i;
        }
        if (i.kind === 'question' && (!question || i.at < question.at)) question = i;
    }
    return approval
        ? { item: approval, action: 'decide' as const, more: approvals - 1 }
        : question || council
          ? { item: question ?? council!, action: 'open' as const, more: 0 }
          : undefined;
}
