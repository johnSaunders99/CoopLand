// Standalone renderer microbenchmark: no preload, IPC, provider, or Electron.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { IslandsPage } from '../../src/renderer/islands/IslandsPage';
import type { Snapshot, Island } from '../../src/shared/types';
import '../../src/renderer/style.css';
import { states, sampleState } from '../fixtures/island-states';
const islands: Island[] = Array.from({ length: 10 }, (_, n) => ({
    id: 'sample-' + n,
    name: 'Island ' + (n + 1),
    provider: n === 0 ? 'codex' : n === 1 ? 'claude' : 'acp',
    args: n === 2 ? ['acp'] : [],
    model: '',
    exe: '',
    home: '',
    effort: '',
    idleMinutes: 15,
    quietMinutes: { high: 8 },
}));
const s = {
    settings: { language: 'en', islandView: { scale: 2 }, islands },
    state: { threads: [], projects: [], tasks: [] },
    inbox: [],
    logs: {},
    models: {},
    waits: {},
    minuteMs: 60000,
} as unknown as Snapshot;
let start = 0,
    finished = false;
const frames: number[] = [];
function sample(ms: number) {
    if (finished) return;
    const now = performance.now();
    if (!start) start = now;
    frames.push(ms);
    if (now - start >= 10000) {
        finished = true;
        frames.sort((a, b) => a - b);
        const mid = Math.floor(frames.length / 2);
        document.body.dataset.result = JSON.stringify({
            durationMs: now - start,
            frames: frames.length,
            medianMs: (frames[mid] + frames[Math.floor((frames.length - 1) / 2)]) / 2,
            maxMs: frames.at(-1),
            dpr: devicePixelRatio,
        });
    }
}
const root = createRoot(document.getElementById('root')!);
const watch = () => () => {};
root.render(<IslandsPage s={s} go={() => {}} watch={watch} sample={sample} />);
// Render-only contact sheets use the real component with immutable, synthetic input.
const th = {
    id: 'sample-thread',
    project: 'sample-project',
    island: islands[0].id,
    title: '',
    options: { model: '', effort: 'high', permission: 'ask' as const },
};
const gallery = {
    ...s,
    settings: {
        ...s.settings,
        language: 'zh-TW' as const,
        islands: islands.slice(0, 3).map((i, n) => ({ ...i, name: ['Codex', 'Claude', 'Antigravity'][n] })),
    },
    state: { ...s.state, threads: [th] },
};
Object.assign(window, {
    islandSamples: states.map(s => s[0]),
    paintSample: (name: string) => {
        const snapshot = sampleState(name, gallery, th, Date.now());
        root.render(<IslandsPage key={name} s={snapshot} go={() => {}} watch={watch} />);
    },
});
