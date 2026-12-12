// Isolate the ordinary RoomPage drawing callback, after all six arrivals have settled.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { RoomPage } from '../../src/renderer/islands/RoomPage';
import type { Snapshot } from '../../src/shared/types';
import type { WorkItem } from '../../src/shared/work';
import '../../src/renderer/style.css';
const id = 'studio',
    thread = {
        id: 'bench',
        project: 'bench',
        island: id,
        title: 'Room sample',
        options: { model: '', permission: 'ask', effort: 'high' },
    };
const jobs = Array.from({ length: 10 }, (_, i): WorkItem => ({
    id: 'desk' + i,
    type: i < 6 ? 'subagent' : 'command',
    turnId: 't',
    origin: 'call' + i,
    background: true,
    status: 'running',
    title: 'Sample ' + i,
    startedAt: i,
}));
const s = {
    settings: {
        islands: [{ id, name: 'Claude', provider: 'claude', model: '', args: [] }],
        islandView: { scale: 2 },
        language: 'en',
    },
    state: { threads: [thread], projects: [], tasks: [] },
    work: { bench: jobs },
    inbox: [],
    logs: {},
    waits: {},
    minuteMs: 60000,
} as unknown as Snapshot;
const times: number[] = [];
let start = 0;
function sample(ms: number) {
    if (
        document.body.dataset.result ||
        document.querySelectorAll('[data-phase="work"][data-testid^="room-sub-"]').length !== 6
    )
        return;
    const now = performance.now();
    if (!start) start = now;
    times.push(ms);
    if (now - start < 10000) return;
    times.sort((a, b) => a - b);
    document.body.dataset.result = JSON.stringify({
        durationMs: now - start,
        frames: times.length,
        medianMs: (times[Math.floor(times.length / 2)] + times[Math.floor((times.length - 1) / 2)]) / 2,
        p95Ms: times[Math.ceil(times.length * 0.95) - 1],
        machines: document.querySelectorAll('[data-machine]').length,
        dpr: devicePixelRatio,
        scale: 2,
    });
}
const noop = () => {};
createRoot(document.getElementById('root')!).render(
    <RoomPage s={s} id={id} back={noop} go={noop} card={noop} request={noop} sample={sample} />,
);
