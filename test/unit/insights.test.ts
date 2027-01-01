import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import ts from 'typescript';
import { afterEach, expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import {
    findSensitiveLeaks,
    inspectProjectInsights,
    inspectThreadInsights,
    readPassiveGitHead,
} from '../../src/main/insights';
import {
    buildThreadInsights,
    buildWorkspaceInsightsOnly,
    classifyRuleSource,
    summarizeProjectUsageSplit,
} from '../../src/shared/insights';
import { languages, setLanguage, tr } from '../../src/shared/i18n';
import type { Diff } from '../../src/shared/checkpoints';
import { fresh, type Assignment, type Task } from '../../src/shared/tasks';
import type { Event, Snapshot, Thread } from '../../src/shared/types';
import { summarizeDraftParts } from '../../src/renderer/insights/draft-summary';
import { ThreadInsights, type InsightTab } from '../../src/renderer/insights/ThreadInsights';
import { WorkspaceSummary } from '../../src/renderer/insights/WorkspaceSummary';
import type { MediaPart } from '../../src/renderer/media/source';
import { tempDir } from '../fixtures/temp-dir';

afterEach(() => {
    setLanguage('zh-TW');
});

function baseSnapshot(): Snapshot {
    const settings = defaults('zh-TW');
    const codex = settings.islands.find(i => i.provider === 'codex')!;
    const claude = settings.islands.find(i => i.provider === 'claude')!;
    const acp = {
        ...codex,
        id: 'acp-island',
        name: 'Agy Island',
        provider: 'acp' as const,
        preset: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'high',
        turnBudget: { low: 20000, medium: 50000, high: 100000, xhigh: 150000, max: null },
    };
    codex.turnBudget = { low: 10000, medium: 25000, high: 50000, xhigh: 80000, max: null };
    claude.turnBudget = { low: 10000, medium: 25000, high: 60000, xhigh: 90000, max: null };
    settings.islands.push(acp);
    return {
        settings,
        state: {
            projects: [
                {
                    id: 'p1',
                    name: 'DemoRepo',
                    path: 'D:/work/DemoRepo',
                    extra: ['D:/shared/specs', 'D:/shared/assets'],
                    verify: { command: 'npm test', timeoutMin: 5 },
                },
            ],
            threads: [],
            tasks: [],
        },
        logs: {},
        models: {
            [codex.id]: [
                { model: 'gpt-6.3-astra', efforts: ['low', 'medium', 'high', 'xhigh'], default: true },
            ],
            [claude.id]: [
                { model: 'claude-opus-5-5', efforts: ['low', 'medium', 'high', 'xhigh'], default: true },
            ],
            [acp.id]: [
                { model: 'gemini-4-neon', efforts: ['low', 'medium', 'high', 'xhigh'], default: true },
            ],
        },
        inbox: [],
        minuteMs: 60000,
        waits: {},
        work: {},
    };
}

function makeThread(s: Snapshot, patch: Partial<Thread> & { id: string }): Thread {
    const island = patch.island ?? s.settings.islands[0].id;
    const t: Thread = {
        project: 'p1',
        island,
        title: 'Thread ' + patch.id,
        options: { model: '', effort: 'high', permission: 'ask' },
        ...patch,
    };
    s.state.threads.push(t);
    s.logs[t.id] ??= [];
    return t;
}

const ev = (
    threadId: string,
    seq: number,
    kind: Event['kind'],
    data: Event['data'],
    turnId = 'u1',
    at = 1_700_000_000_000 + seq * 1000,
): Event => ({ seq, at, threadId, turnId, kind, data });

test('GOAL: assignment tracks status, criteria, attempts, revision caps, 24h auto-resumes and token budgets', () => {
    const s = baseSnapshot();
    const codex = s.settings.islands.find(i => i.provider === 'codex')!;
    const t = makeThread(s, {
        id: 't-assign',
        island: codex.id,
        task: 'task-1',
        assignment: 'a1',
        options: { model: 'gpt-6.3-astra', effort: 'high', permission: 'ask', budget: 4000 },
    });
    const assignment: Assignment = {
        ...fresh(codex.id, '35'),
        id: 'a1',
        task: 'task-1',
        title: 'Insights implementation',
        brief: 'SENSITIVE_BRIEF_BODY_DO_NOT_LEAK',
        writeScope: ['src/shared/insights.ts', 'test/unit/insights.test.ts'],
        deliverables: ['test/unit/insights.test.ts', 'docs/reports/q35.md'],
        dependsOn: ['33'],
        budget: 10000,
        gate: 'review',
        collaboration: {
            key: 'c1',
            implementer: codex.id,
            permission: 'ask',
            gate: 'review',
            checkMode: 'reviewer',
            criteria: ['Unit tests pass', 'No raw text stored'],
            maxRevisions: 2,
        },
        worktree: {
            root: 'D:/data/wt/a1',
            folder: 'D:/data/wt/a1',
            top: 'D:/work/DemoRepo',
            branch: 'coopland/35-a1',
            base: 'abc1234',
            createdAt: 100,
            linked: ['node_modules'],
            state: 'active',
        },
        attempts: [
            {
                id: 'att-1',
                n: 1,
                thread: t.id,
                kind: 'dispatch',
                startedAt: 1000,
                turns: ['u1'],
                status: 'superseded',
                automaticRevision: true,
            },
            {
                id: 'att-2',
                n: 2,
                thread: t.id,
                kind: 'revise',
                startedAt: 2000,
                turns: ['u2'],
                status: 'completed',
                reviewVersion: 'v2',
                automaticRevision: true,
                verify: { id: 'v1', command: 'npm test', at: 2100, ms: 100, status: 'passed' },
                checks: [{ version: 'v2', thread: 'rev-1', state: 'revise' }],
            },
        ],
    };
    const dep: Assignment = {
        ...fresh(codex.id, '33'),
        id: 'a0',
        task: 'task-1',
        title: 'Prereq',
        brief: 'Done',
        doneBy: 'auto',
        attempts: [
            {
                id: 'att-0',
                n: 1,
                thread: 't-dep',
                kind: 'dispatch',
                startedAt: 500,
                turns: ['u0'],
                status: 'completed',
            },
        ],
    };
    const task: Task = {
        id: 'task-1',
        project: 'p1',
        title: 'Q35 Task',
        goal: 'SENSITIVE_GOAL_PROSE_DO_NOT_LEAK',
        autoDispatch: true,
        reportToCoordinator: true,
        maxParallel: 3,
        phase: 'active',
        budget: 20000,
        assignments: [dep, assignment],
        createdAt: 100,
    };
    s.state.tasks.push(task);
    const now = 1_700_000_100_000;
    s.logs[t.id] = [
        ev(t.id, 1, 'turn.started', { effort: 'high' }, 'u1', now - 90_000_000),
        ev(
            t.id,
            2,
            'message.done',
            { role: 'user', auto: 'resume', text: 'old resume' },
            'u1',
            now - 90_000_000,
        ),
        ev(
            t.id,
            3,
            'usage',
            {
                scope: 'final',
                source: 'cli-final',
                input: 3000,
                cacheRead: 0,
                cacheWrite: 0,
                output: 1000,
                reasoning: 0,
            },
            'u1',
            now - 89_900_000,
        ),
        ev(t.id, 4, 'turn.ended', { status: 'completed' }, 'u1', now - 89_800_000),
        ev(t.id, 5, 'turn.started', { effort: 'high' }, 'u2', now - 10_000),
        ev(
            t.id,
            6,
            'message.done',
            { role: 'user', auto: 'resume', text: 'recent resume 1' },
            'u2',
            now - 9_000,
        ),
        ev(
            t.id,
            7,
            'message.done',
            { role: 'user', auto: 'resume', text: 'recent resume 2' },
            'u2',
            now - 8_000,
        ),
        ev(
            t.id,
            8,
            'usage',
            {
                scope: 'final',
                source: 'cli-final',
                input: 5000,
                cacheRead: 1000,
                cacheWrite: 0,
                output: 500,
                reasoning: 0,
            },
            'u2',
            now - 5_000,
        ),
        ev(t.id, 9, 'turn.ended', { status: 'completed' }, 'u2', now - 4_000),
    ];

    const insights = buildThreadInsights(s, t, { now });
    expect(insights.goal.role).toBe('assignment');
    expect(insights.goal.hasGoal).toBe(true);
    expect(insights.goal.statusCode).toBe('review');
    expect(insights.goal.completionKind).toBeUndefined();
    expect(insights.goal.attempts).toMatchObject({
        currentAttempt: 2,
        totalAttempts: 2,
        attemptKind: 'revise',
        attemptStatus: 'completed',
        revisionsUsed: 2,
        revisionsCap: 2,
        revisionLimitReached: true,
        autoResumes24h: 2,
        autoResumeCap: 3,
        parallelCap: 3,
        turns: 2,
    });
    expect(insights.goal.criteria.map(c => [c.kind, c.status])).toEqual([
        ['approval_gate', 'pending'],
        ['model_check', 'failed'],
        ['custom_criterion', 'failed'],
        ['custom_criterion', 'failed'],
        ['deliverables', 'met'],
        ['verification', 'met'],
        ['dependencies', 'met'],
        ['worktree_merge', 'pending'],
    ]);
    // Turn budget: 6500 > 4000 (exceeded), Assignment budget: 10500 > 10000 (exceeded), Task budget: 10500 / 20000
    expect(insights.goal.budgets).toEqual([
        {
            scope: 'turn',
            used: 6500,
            cap: 4000,
            pct: 163,
            exceeded: true,
            action: 'stop',
            finalOnly: false,
            unreportedTurns: 0,
        },
        {
            scope: 'assignment',
            used: 10500,
            cap: 10000,
            pct: 105,
            exceeded: true,
            action: 'stop',
            finalOnly: false,
            unreportedTurns: 0,
        },
        {
            scope: 'task',
            used: 10500,
            cap: 20000,
            pct: 53,
            exceeded: false,
            action: 'stop',
            finalOnly: false,
            unreportedTurns: 0,
        },
    ]);
    // Raw brief and raw task goal prose must never leak into Goal or Context insights.
    expect(
        findSensitiveLeaks(insights, [
            'SENSITIVE_BRIEF_BODY_DO_NOT_LEAK',
            'SENSITIVE_GOAL_PROSE_DO_NOT_LEAK',
        ]),
    ).toEqual([]);

    // Distinguish auto completion vs explicit user pass.
    assignment.gate = 'auto';
    assignment.collaboration = undefined;
    assignment.doneBy = undefined;
    const autoDone = buildThreadInsights(s, t, { now });
    expect(autoDone.goal.completionKind).toBe('auto');

    // Coordinator view summarizes phase, assignment progress, reviews and active worktrees.
    const co = makeThread(s, { id: 't-co', island: codex.id, task: 'task-1', role: 'coordinator' });
    task.coordinator = { island: codex.id, thread: co.id, options: co.options };
    const coInsights = buildThreadInsights(s, co, { now });
    expect(coInsights.goal.role).toBe('coordinator');
    expect(coInsights.goal.hasGoal).toBe(true);
    expect(coInsights.goal.criteria.find(c => c.kind === 'task_assignments')).toMatchObject({
        status: 'met',
        count: 2,
        total: 2,
    });
    expect(coInsights.goal.criteria.find(c => c.kind === 'worktree_merge')).toMatchObject({
        status: 'pending',
        count: 1,
    });
});

test('GOAL: ACP marks budgets finalOnly and never fabricates 0 when usage is unreported', () => {
    const s = baseSnapshot();
    s.settings.budgetAction = 'warn';
    const acp = s.settings.islands.find(i => i.provider === 'acp')!;
    const t = makeThread(s, {
        id: 't-acp',
        island: acp.id,
        options: { model: 'gemini-4-neon', effort: 'high', permission: 'ask' },
    });
    s.logs[t.id] = [
        ev(t.id, 1, 'turn.started', { effort: 'high' }, 'u1'),
        ev(t.id, 2, 'usage', { scope: 'final', unreported: true, estimatedInput: 3200 }, 'u1'),
        ev(t.id, 3, 'turn.ended', { status: 'completed' }, 'u1'),
    ];
    const insights = buildThreadInsights(s, t);
    expect(insights.goal.hasGoal).toBe(false);
    expect(insights.goal.budgets[0]).toEqual({
        scope: 'turn',
        used: null,
        cap: 100000,
        pct: null,
        exceeded: false,
        action: 'warn',
        finalOnly: true,
        unreportedTurns: 1,
    });
});

test('CONTEXT: classifies rules and CoopLand attachments with estimates while redacting all sensitive raw text and paths', () => {
    const s = baseSnapshot();
    s.settings.collab = {
        enabled: true,
        maxWorkers: 3,
        nested: false,
        autoResume: true,
        pairs: [],
    };
    const codex = s.settings.islands.find(i => i.provider === 'codex')!;
    codex.home = 'C:\\Users\\PrivateAlice\\.codex';
    s.state.projects[0].path = 'C:\\Users\\PrivateAlice\\Projects\\DemoRepo';
    s.state.projects[0].extra = ['C:\\Users\\PrivateAlice\\SecretSpecs', 'D:\\ConfidentialAssets'];

    const t = makeThread(s, {
        id: 't-ctx',
        island: codex.id,
        relayFrom: { thread: 'prev', turn: 'u0' },
        workerReports: ['WORKER_SECRET_REPORT_TOKEN_ABC123'],
    });
    s.logs[t.id] = [
        ev(t.id, 1, 'instructions', {
            sources: [
                'C:\\Users\\PrivateAlice\\Projects\\DemoRepo\\AGENTS.md',
                'C:\\Users\\PrivateAlice\\Projects\\DemoRepo\\.claude\\CLAUDE.md',
                'C:\\Users\\PrivateAlice\\Projects\\AGENTS.md',
                'C:\\Users\\PrivateAlice\\.codex\\AGENTS.md',
                'E:\\ExternalVault\\team-rule.md',
            ],
        }),
        ev(t.id, 2, 'message.done', {
            role: 'user',
            auto: 'relay',
            text: 'RELAY_SECRET_BODY_XYZ789',
        }),
        ev(t.id, 3, 'context', { used: 42000, size: 200000, model: 'gpt-6.3-astra' }),
        ev(t.id, 4, 'compaction', { after: 18000, trigger: 'manual' }),
    ];

    const draft = summarizeDraftParts([
        {
            file: {
                name: 'secret.env',
                path: 'C:\\Users\\PrivateAlice\\Projects\\DemoRepo\\secret.env',
                text: 'API_KEY=SUPER_SECRET_VALUE_999',
                size: 30,
            },
        },
        {
            file: {
                name: 'spec.pdf',
                path: 'C:\\Users\\PrivateAlice\\Documents\\spec.pdf',
                size: 500000,
            },
        },
        {
            quote: {
                path: 'src/auth.ts',
                start: 10,
                end: 15,
                text: 'QUOTE_SECRET_PASSWORD_HASH',
                note: 'QUOTE_SECRET_NOTE_TEXT',
            },
            thread: t.id,
        },
        {
            image: { name: 'diagram.png', mime: 'image/png', data: 'AAAA' },
            path: 'C:\\Users\\PrivateAlice\\Pictures\\diagram.png',
        },
    ]);

    const insights = buildThreadInsights(s, t, { draft });

    // Occupancy reflects post-compaction usage without mixing into billing.
    expect(insights.context.occupancy).toMatchObject({
        used: 18000,
        size: 200000,
        percent: 9,
        compactions: 1,
        lastCompactionSeq: 4,
    });
    expect(insights.context.redacted).toBe(true);
    expect(insights.context.estimateOnly).toBe(true);

    // Rule files are grouped safely with private prefixes stripped.
    const rules = insights.context.attachments.find(a => a.category === 'rule_files')!;
    expect(rules.status).toBe('attached');
    expect(rules.count).toBe(5);
    expect(rules.estimatedTokens).toBeNull();
    expect(rules.ruleGroups).toEqual([
        { category: 'project_rule', count: 2, names: ['AGENTS.md', '.claude/CLAUDE.md'] },
        { category: 'parent_rule', count: 1, names: ['AGENTS.md'] },
        { category: 'user_config_rule', count: 1, names: ['AGENTS.md'] },
        { category: 'other_rule', count: 1, names: ['team-rule.md'] },
    ]);

    // Extra folders, relay handoff, worker reports, draft attachments, and MCP bridge are all classified.
    const extra = insights.context.attachments.find(a => a.category === 'extra_folders')!;
    expect(extra).toMatchObject({
        status: 'pending',
        count: 2,
        delivery: 'writable_root_and_notice',
        basis: 'coopland_estimate',
    });
    expect(extra.estimatedTokens).toBeGreaterThan(0);

    expect(
        insights.context.attachments.find(a => a.category === 'relay_handoff')?.estimatedTokens,
    ).toBeGreaterThan(0);
    expect(
        insights.context.attachments.find(a => a.category === 'worker_reports')?.estimatedTokens,
    ).toBeGreaterThan(0);
    expect(insights.context.attachments.find(a => a.category === 'draft_attachments')).toMatchObject({
        status: 'pending',
        count: 4,
        basis: 'coopland_estimate',
    });
    expect(insights.context.attachments.find(a => a.category === 'mcp_bridge')).toMatchObject({
        status: 'attached',
        estimatedTokens: null,
        basis: 'provider_owned',
    });
    expect(insights.context.knownEstimateTokens).toBeGreaterThan(0);
    expect(insights.context.hasUnknownSizes).toBe(true);

    // Zero raw sensitive text or personal directory paths anywhere in the structured output OR rendered HTML.
    const forbidden = [
        'PrivateAlice',
        'SecretSpecs',
        'ConfidentialAssets',
        'ExternalVault',
        'WORKER_SECRET_REPORT_TOKEN_ABC123',
        'RELAY_SECRET_BODY_XYZ789',
        'SUPER_SECRET_VALUE_999',
        'QUOTE_SECRET_PASSWORD_HASH',
        'QUOTE_SECRET_NOTE_TEXT',
        'diagram.png',
        'spec.pdf',
    ];
    expect(findSensitiveLeaks(insights, forbidden)).toEqual([]);
    for (const tab of ['usage', 'goal', 'context', 'workspace'] as InsightTab[]) {
        const html = render(React.createElement(ThreadInsights, { insights, defaultTab: tab }));
        expect(findSensitiveLeaks(html, forbidden), `leak in tab ${tab}`).toEqual([]);
    }
});

test('CONTEXT: unknown window size is never guessed; ACP council and native external link exclude extra folders and MCP', () => {
    const s = baseSnapshot();
    s.settings.collab = {
        enabled: true,
        maxWorkers: 3,
        nested: false,
        autoResume: true,
        pairs: [],
    };
    const claude = s.settings.islands.find(i => i.provider === 'claude')!;
    const ext = makeThread(s, {
        id: 't-ext-ctx',
        island: claude.id,
        externalOrigin: {
            provider: 'claude',
            island: claude.id,
            identity: 'fp',
            binding: 'b',
            remoteId: 'uuid-1',
            attachMode: 'resume',
            sourceTitle: 'External Claude',
            sourceCwd: 'D:/work/DemoRepo',
            attachedAt: 1000,
            historyMode: 'unavailable',
            checkpointStartSeq: 1,
            usageBaselineState: 'unknown',
        },
    });
    // Claude reports context used without window size -> must stay null, never guessed.
    s.logs[ext.id] = [ev(ext.id, 1, 'context', { used: 19500, model: 'claude-opus-5-5' })];
    const extInsights = buildThreadInsights(s, ext);
    expect(extInsights.context.occupancy).toMatchObject({ used: 19500, size: null, percent: null });
    expect(extInsights.context.attachments.find(a => a.category === 'extra_folders')).toMatchObject({
        status: 'excluded',
        delivery: 'external_excluded',
        estimatedTokens: null,
    });
    expect(extInsights.context.attachments.find(a => a.category === 'mcp_bridge')).toMatchObject({
        status: 'excluded',
        delivery: 'external_excluded',
    });
    expect(extInsights.context.attachments.find(a => a.category === 'rule_files')).toMatchObject({
        status: 'unreported',
        delivery: 'external_excluded',
    });

    const acp = s.settings.islands.find(i => i.provider === 'acp')!;
    const council = makeThread(s, {
        id: 't-council-acp',
        island: acp.id,
        council: { id: 'c1', origin: 'origin' },
    });
    const councilInsights = buildThreadInsights(s, council);
    expect(councilInsights.context.attachments.find(a => a.category === 'rule_files')).toMatchObject({
        status: 'unreported',
        delivery: 'acp_unreported',
    });
    expect(councilInsights.context.attachments.find(a => a.category === 'extra_folders')).toMatchObject({
        status: 'excluded',
        delivery: 'council_excluded',
    });
    expect(councilInsights.context.attachments.find(a => a.category === 'mcp_bridge')).toMatchObject({
        status: 'excluded',
        delivery: 'council_excluded',
    });
});

test('USAGE: separates external pre-attach baseline, post-attach usage, native threads, unknown costs, and non-billing estimates', () => {
    const s = baseSnapshot();
    const codex = s.settings.islands.find(i => i.provider === 'codex')!;
    const claude = s.settings.islands.find(i => i.provider === 'claude')!;
    const acp = s.settings.islands.find(i => i.provider === 'acp')!;

    // 1. Native CoopLand thread on Claude
    const native = makeThread(s, { id: 't-native', island: claude.id });
    s.logs[native.id] = [
        ev(native.id, 1, 'turn.started', { effort: 'high' }, 'u1'),
        ev(
            native.id,
            2,
            'usage',
            {
                scope: 'final',
                source: 'cli-final',
                input: 1000,
                cacheRead: 200,
                cacheWrite: 0,
                output: 300,
                reasoning: 0,
                costUsd: 0.12,
            },
            'u1',
        ),
        ev(native.id, 3, 'turn.ended', { status: 'completed' }, 'u1'),
    ];

    // 2. External Codex thread with captured pre-attach baseline (145,000) and post-attach turns (2,300 + 1,700)
    const extCodex = makeThread(s, {
        id: 't-ext-codex',
        island: codex.id,
        externalOrigin: {
            provider: 'codex',
            island: codex.id,
            identity: 'fp-codex',
            binding: 'b-codex',
            remoteId: 'remote-codex-1',
            attachMode: 'resume',
            sourceTitle: 'Codex session',
            sourceCwd: 'D:/work/DemoRepo',
            attachedAt: 2000,
            historyMode: 'replayed',
            checkpointStartSeq: 1,
            usageBaselineState: 'captured',
            originBaselineTokens: {
                input: 100000,
                cacheRead: 40000,
                cacheWrite: 0,
                output: 5000,
                reasoning: 0,
            },
        },
    });
    s.logs[extCodex.id] = [
        ev(extCodex.id, 1, 'turn.started', { effort: 'high' }, 'u1'),
        ev(
            extCodex.id,
            2,
            'usage',
            {
                scope: 'final',
                source: 'cli-final',
                input: 2000,
                cacheRead: 0,
                cacheWrite: 0,
                output: 300,
                reasoning: 0,
            },
            'u1',
        ),
        ev(extCodex.id, 3, 'turn.ended', { status: 'completed' }, 'u1'),
        ev(extCodex.id, 4, 'turn.started', { effort: 'high' }, 'u2'),
        ev(
            extCodex.id,
            5,
            'usage',
            {
                scope: 'final',
                source: 'cli-final',
                input: 1500,
                cacheRead: 0,
                cacheWrite: 0,
                output: 200,
                reasoning: 0,
            },
            'u2',
        ),
        ev(extCodex.id, 6, 'turn.ended', { status: 'completed' }, 'u2'),
    ];

    // 3. External Claude fork with unknown baseline: Turn 1 has tokens but unknown USD, Turn 2 reports USD 0.04
    const extClaude = makeThread(s, {
        id: 't-ext-claude',
        island: claude.id,
        externalOrigin: {
            provider: 'claude',
            island: claude.id,
            identity: 'fp-claude',
            binding: 'b-claude',
            remoteId: 'uuid-parent',
            attachMode: 'fork',
            sourceTitle: 'Claude fork',
            sourceCwd: 'D:/work/DemoRepo',
            attachedAt: 3000,
            historyMode: 'unavailable',
            checkpointStartSeq: 1,
            usageBaselineState: 'unknown',
        },
    });
    s.logs[extClaude.id] = [
        ev(extClaude.id, 1, 'turn.started', { effort: 'high' }, 'u1'),
        ev(
            extClaude.id,
            2,
            'usage',
            {
                scope: 'final',
                source: 'cli-final',
                input: 800,
                cacheRead: 0,
                cacheWrite: 0,
                output: 200,
                reasoning: 0,
            },
            'u1',
        ),
        ev(extClaude.id, 3, 'turn.ended', { status: 'completed' }, 'u1'),
        ev(extClaude.id, 4, 'turn.started', { effort: 'high' }, 'u2'),
        ev(
            extClaude.id,
            5,
            'usage',
            {
                scope: 'final',
                source: 'cli-final',
                input: 400,
                cacheRead: 0,
                cacheWrite: 0,
                output: 100,
                reasoning: 0,
                costUsd: 0.04,
            },
            'u2',
        ),
        ev(extClaude.id, 6, 'turn.ended', { status: 'completed' }, 'u2'),
    ];

    // 4. External ACP/DSH thread with unreported tokens, local character estimate (18,000), and bogus estimated cost
    const extDsh = makeThread(s, {
        id: 't-ext-dsh',
        island: acp.id,
        externalOrigin: {
            provider: 'acp',
            preset: 'dsh',
            island: acp.id,
            identity: 'fp-dsh',
            binding: 'b-dsh',
            attachMode: 'handoff',
            sourceTitle: 'DSH handoff',
            sourceCwd: 'D:/work/DemoRepo',
            attachedAt: 4000,
            historyMode: 'unavailable',
            checkpointStartSeq: 1,
            usageBaselineState: 'not_applicable',
        },
    });
    s.logs[extDsh.id] = [
        ev(extDsh.id, 1, 'turn.started', { effort: 'high' }, 'u1'),
        ev(
            extDsh.id,
            2,
            'usage',
            { scope: 'final', unreported: true, estimatedInput: 18000, costEstimated: true, costUsd: 9.99 },
            'u1',
        ),
        ev(extDsh.id, 3, 'turn.ended', { status: 'completed' }, 'u1'),
    ];

    // Verify Codex external split: 145k pre-attach stays strictly separate from 4k post-attach.
    const codexView = buildThreadInsights(s, extCodex);
    expect(codexView.usage.isExternal).toBe(true);
    expect(codexView.usage.external?.beforeAttach).toMatchObject({
        state: 'captured',
        tokens: 145000,
        costStatus: 'unknown',
    });
    expect(codexView.usage.external?.sinceAttach).toMatchObject({
        tokens: 4000,
        cliCostUsd: null,
        costStatus: 'not_applicable',
    });
    expect(codexView.usage.external?.currentTurn).toMatchObject({ tokens: 1700 });

    // Verify Claude external fork: baseline unknown, partial cost flags 1 unknown-cost turn.
    const claudeView = buildThreadInsights(s, extClaude);
    expect(claudeView.usage.external?.beforeAttach).toMatchObject({
        state: 'unknown',
        tokens: null,
        costStatus: 'unknown',
    });
    expect(claudeView.usage.external?.sinceAttach).toMatchObject({
        tokens: 1500,
        cliCostUsd: 0.04,
        costStatus: 'partial',
        unknownCostTurns: 1,
    });

    // Verify DSH handoff: estimate (18k) and costEstimated (9.99) never enter official totals or billing.
    const dshView = buildThreadInsights(s, extDsh);
    expect(dshView.usage.billingDisclaimer).toBe('estimate_not_bill');
    expect(dshView.usage.external?.beforeAttach.state).toBe('not_applicable');
    expect(dshView.usage.threadTotal).toMatchObject({
        tokens: null,
        cliCostUsd: null,
        costStatus: 'not_applicable',
        unreportedTurns: 1,
    });
    expect(dshView.usage.localEstimateOnlyTokens).toBe(18000);
    expect(dshView.usage.quota).toMatchObject({ available: false, observedAt: null, windows: [] });

    // Verify project-level split separates native (1,500 / $0.12), external post-attach (5,500 / $0.04),
    // and external pre-attach baseline (145,000 captured, 1 unknown, 1 not_applicable).
    const split = summarizeProjectUsageSplit(s, 'p1');
    expect(split.native).toMatchObject({
        threads: 1,
        turns: 1,
        tokens: 1500,
        cliCostUsd: 0.12,
        costStatus: 'reported',
    });
    expect(split.externalPostAttach).toMatchObject({
        threads: 3,
        turns: 5,
        tokens: 5500,
        cliCostUsd: 0.04,
        costStatus: 'partial',
        unreportedTurns: 1,
        unknownCostTurns: 1,
        estimatedOnlyTokens: 18000,
    });
    expect(split.externalPreAttach).toEqual({
        capturedThreads: 1,
        unknownThreads: 1,
        notApplicableThreads: 1,
        capturedTokens: 145000,
    });
});

test('WORKSPACE: uses existing read-only worktree, diff, and tool data without running Git', () => {
    const s = baseSnapshot();
    const codex = s.settings.islands.find(i => i.provider === 'codex')!;
    const mainThread = makeThread(s, { id: 't-main', island: codex.id });
    const siblingBusy = makeThread(s, { id: 't-sibling', island: codex.id });
    s.busyThreads = [siblingBusy.id];
    s.logs[mainThread.id] = [
        ev(mainThread.id, 1, 'turn.started', {}, 'u1'),
        ev(mainThread.id, 2, 'checkpoint', { phase: 'before', commit: 'c0', ms: 10 }, 'u1'),
        ev(
            mainThread.id,
            3,
            'tool.done',
            {
                type: 'fileChange',
                relativePaths: ['src/a.ts', 'src/b.ts'],
                fullPaths: ['D:/work/DemoRepo/src/a.ts', 'D:/work/DemoRepo/src/b.ts'],
            },
            'u1',
        ),
        ev(mainThread.id, 4, 'checkpoint', { phase: 'after', commit: 'c1', ms: 12 }, 'u1'),
        ev(mainThread.id, 5, 'turn.ended', { status: 'completed' }, 'u1'),
    ];

    // Without FilesPanel diff loaded: branch stays unknown (Git not run), tool_events gives recorded file count.
    const noDiff = buildWorkspaceInsightsOnly(s, mainThread);
    expect(noDiff).toMatchObject({
        kind: 'project',
        projectName: 'DemoRepo',
        branch: null,
        branchSource: 'unknown',
        checkpointTurns: 1,
        extraFoldersCount: 2,
        extraFoldersExcluded: false,
        concurrentThreads: 1,
        gitExecuted: false,
        changes: { source: 'tool_events', total: 2 },
    });

    // With FilesPanel's already-loaded Diff & trashed set: exact breakdown with zero extra IPC/Git.
    const diff: Diff = {
        overlap: ['Sibling'],
        rows: [
            { path: 'src/new.ts', status: 'added', byTurn: true, restorable: true },
            { path: 'src/a.ts', status: 'modified', byTurn: true, restorable: true },
            { path: 'src/old.ts', status: 'deleted', byTurn: true, restorable: true },
            {
                path: 'src/renamed.ts',
                oldPath: 'src/was.ts',
                status: 'renamed',
                byTurn: true,
                restorable: true,
            },
            { path: 'assets/huge.bin', status: 'tooBig', byTurn: false, restorable: false },
            { path: 'src/trashed.ts', status: 'added', byTurn: true, restorable: true },
        ],
    };
    const withDiff = buildWorkspaceInsightsOnly(s, mainThread, {
        diff,
        diffScope: '',
        trashedPaths: new Set(['src/trashed.ts']),
        files: { files: ['src/new.ts', 'src/a.ts', 'src/trashed.ts'], truncated: false },
    });
    expect(withDiff.changes).toEqual({
        source: 'checkpoint_diff',
        scope: 'whole_thread',
        turnId: undefined,
        total: 5,
        added: 1,
        modified: 1,
        deleted: 1,
        renamed: 1,
        other: 1,
    });
    expect(withDiff.listedFilesCount).toBe(2);
    expect(withDiff.diffOverlapNames).toEqual(['Sibling']);

    // Historical turn scope keeps trashed files visible (matching FilesPanel behavior).
    const turnScope = buildWorkspaceInsightsOnly(s, mainThread, {
        diff,
        diffScope: 'u1',
        trashedPaths: new Set(['src/trashed.ts']),
    });
    expect(turnScope.changes.total).toBe(6);
    expect(turnScope.changes.scope).toBe('turn');

    // Error / disabled diff reason stays honest (total: null).
    const disabledDiff = buildWorkspaceInsightsOnly(s, mainThread, {
        diff: { rows: [], reason: 'Checkpoints disabled' },
    });
    expect(disabledDiff.changes).toMatchObject({
        source: 'checkpoint_diff',
        total: null,
        reason: 'Checkpoints disabled',
    });

    // Worktree thread exposes branch directly from existing Snapshot worktree state and isolates concurrency.
    const wtThread = makeThread(s, { id: 't-wt', island: codex.id, task: 'tk-wt', assignment: 'a-wt' });
    s.state.tasks.push({
        id: 'tk-wt',
        project: 'p1',
        title: 'WT Task',
        goal: 'Isolate',
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: 1,
        phase: 'active',
        createdAt: 1,
        assignments: [
            {
                ...fresh(codex.id, 'W'),
                id: 'a-wt',
                task: 'tk-wt',
                title: 'Isolated work',
                brief: 'Isolated',
                attempts: [],
                worktree: {
                    root: 'D:/wt/w1',
                    folder: 'D:/wt/w1',
                    top: 'D:/work/DemoRepo',
                    branch: 'coopland/W-1234',
                    base: 'deadbeef',
                    createdAt: 1,
                    state: 'merged',
                    mergedAt: 2,
                    files: ['a.ts', 'b.ts', 'c.ts'],
                },
            },
        ],
    });
    const wtView = buildWorkspaceInsightsOnly(s, wtThread);
    expect(wtView).toMatchObject({
        kind: 'worktree',
        branch: 'coopland/W-1234',
        branchSource: 'worktree_state',
        worktreeBase: 'deadbeef',
        worktreeState: 'merged',
        concurrentThreads: 0,
        gitExecuted: false,
        changes: { source: 'worktree_merged', total: 3 },
    });
});

test('MAIN: opt-in readPassiveGitHead parses .git/HEAD without touching .git/index or escaping root', () => {
    const root = tempDir(path.resolve('.cache/test/insights-git-'));
    // 1. Standard .git directory with branch ref and untouched index mtime
    const repo = path.join(root, 'repo');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/q35-insights\n');
    const indexPath = path.join(repo, '.git', 'index');
    fs.writeFileSync(indexPath, 'fake-index');
    const beforeMtime = fs.statSync(indexPath).mtimeMs;
    expect(readPassiveGitHead(repo)).toEqual({ kind: 'branch', branch: 'feat/q35-insights' });
    expect(fs.statSync(indexPath).mtimeMs).toBe(beforeMtime);

    // 2. Detached HEAD
    const detached = path.join(root, 'detached');
    fs.mkdirSync(path.join(detached, '.git'), { recursive: true });
    fs.writeFileSync(path.join(detached, '.git', 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n');
    expect(readPassiveGitHead(detached)).toEqual({ kind: 'detached', detached: '0123456789ab' });

    // 3. .git file escaping outside root is rejected
    const outside = path.join(root, 'outside-git');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'HEAD'), 'ref: refs/heads/secret-branch\n');
    const escapeRepo = path.join(root, 'escape');
    fs.mkdirSync(escapeRepo, { recursive: true });
    fs.writeFileSync(path.join(escapeRepo, '.git'), `gitdir: ${outside}\n`);
    expect(readPassiveGitHead(escapeRepo)).toEqual({ kind: 'none' });

    // 4. Non-git folder returns none
    const plain = path.join(root, 'plain');
    fs.mkdirSync(plain, { recursive: true });
    expect(readPassiveGitHead(plain)).toEqual({ kind: 'none' });

    // 5. inspectThreadInsights and inspectProjectInsights default to readGitHead=false (no disk read)
    const s = baseSnapshot();
    s.state.projects[0].path = repo;
    const t = makeThread(s, { id: 't-main-opt' });
    expect(inspectThreadInsights(s, t.id)?.workspace).toMatchObject({
        branch: null,
        branchSource: 'unknown',
        gitExecuted: false,
    });
    expect(inspectThreadInsights(s, t.id, { readGitHead: true })?.workspace).toMatchObject({
        branch: 'feat/q35-insights',
        branchSource: 'passive_git_head',
        gitExecuted: false,
    });
    expect(inspectProjectInsights(s, 'p1')?.branch).toBeNull();
    expect(inspectProjectInsights(s, 'p1', { readGitHead: true })).toMatchObject({
        branch: 'feat/q35-insights',
        branchSource: 'passive_git_head',
        gitExecuted: false,
    });
});

test('BOUNDARY: insights modules never import child_process, git runners, providers, or account readers; CSS has no hardcoded colors', () => {
    const readImports = (file: string) => {
        const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
            fileName: file,
            compilerOptions: {
                jsx: ts.JsxEmit.ReactJSX,
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2022,
            },
        });
        return ts
            .preProcessFile(outputText, true, true)
            .importedFiles.map(({ fileName }) =>
                fileName.startsWith('.')
                    ? path.posix.join(path.posix.dirname(file), fileName).replace(/\.[jt]sx?$/, '')
                    : fileName,
            );
    };

    const allFiles = [
        'src/shared/insights.ts',
        'src/main/insights/index.ts',
        'src/main/insights/git-head.ts',
        'src/renderer/insights/ThreadInsights.tsx',
        'src/renderer/insights/WorkspaceSummary.tsx',
        'src/renderer/insights/draft-summary.ts',
    ];
    for (const file of allFiles) {
        const deps = readImports(file);
        for (const forbidden of [
            /child_process/,
            /electron/,
            /src\/main\/shadow/,
            /src\/main\/worktree/,
            /src\/main\/limits/,
            /src\/main\/providers\//,
            /src\/main\/external\//,
            /src\/main\/service/,
        ]) {
            expect(
                deps.filter(d => forbidden.test(d)),
                `${file} imported ${forbidden}`,
            ).toEqual([]);
        }
        if (!file.startsWith('src/main/')) {
            expect(
                deps.filter(d => /^(node:|src\/main\/)/.test(d)),
                `${file} must stay platform/main free`,
            ).toEqual([]);
        }
    }

    const css = fs.readFileSync('src/renderer/insights/insights.css', 'utf8');
    expect(css).not.toMatch(/#[a-f0-9]{3,8}\b|\brgba?\(|\bhsla?\(/i);
});

test('RENDER & L10N: all 8 languages render all 4 insight tabs and WorkspaceSummary cleanly with no missing keys or fabricated 0 token', () => {
    const s = baseSnapshot();
    const codex = s.settings.islands.find(i => i.provider === 'codex')!;
    const t = makeThread(s, {
        id: 't-render',
        island: codex.id,
        externalOrigin: {
            provider: 'codex',
            island: codex.id,
            identity: 'fp',
            binding: 'b',
            remoteId: 'r1',
            attachMode: 'resume',
            sourceTitle: 'External Session',
            sourceCwd: 'D:/work/DemoRepo',
            attachedAt: 1000,
            historyMode: 'replayed',
            checkpointStartSeq: 1,
            usageBaselineState: 'unknown',
        },
    });
    s.logs[t.id] = [
        ev(t.id, 1, 'instructions', { sources: ['D:/work/DemoRepo/AGENTS.md'] }),
        ev(t.id, 2, 'turn.started', { effort: 'high' }, 'u1'),
        ev(t.id, 3, 'usage', { scope: 'final', unreported: true, estimatedInput: 1200 }, 'u1'),
        ev(t.id, 4, 'turn.ended', { status: 'completed' }, 'u1'),
    ];
    const insights = buildThreadInsights(s, t);

    for (const lang of languages) {
        setLanguage(lang);
        for (const tab of ['usage', 'goal', 'context', 'workspace'] as InsightTab[]) {
            const html = render(
                React.createElement(ThreadInsights, {
                    insights,
                    defaultTab: tab,
                    onOpenFiles: () => {},
                }),
            );
            expect(html, `${lang}:${tab}`).toContain(`data-testid="insights-panel-${tab}"`);
            expect(html, `${lang}:${tab}`).not.toContain('insights.');
            expect(html, `${lang}:${tab}`).not.toMatch(/\b0 token/i);
        }
        const barHtml = render(
            React.createElement(WorkspaceSummary, { insights: insights.workspace, variant: 'panel' }),
        );
        expect(barHtml, lang).toContain(tr('insights.workspace.branchUnknown'));
        expect(barHtml, lang).not.toContain('insights.');
    }

    // Direct classifyRuleSource coverage for POSIX and Windows paths
    expect(classifyRuleSource('/home/bob/repo/AGENTS.md', '/home/bob/repo')).toEqual({
        category: 'project_rule',
        name: 'AGENTS.md',
    });
    expect(classifyRuleSource('/home/bob/AGENTS.md', '/home/bob/repo')).toEqual({
        category: 'parent_rule',
        name: 'AGENTS.md',
    });
    expect(classifyRuleSource('/home/bob/.claude/CLAUDE.md', '/home/bob/repo')).toEqual({
        category: 'user_config_rule',
        name: 'CLAUDE.md',
    });
    expect(classifyRuleSource('D:/work/DemoRepo/AGENTS.md', ['D:/wt/a1', 'D:/work/DemoRepo'])).toEqual({
        category: 'project_rule',
        name: 'AGENTS.md',
    });
});

test('EDGE CASES: delegated worker, draft coordinator, told extra folders, removed usage dedupe, quota snapshot, media drafts, and gitdir inside root', () => {
    const s = baseSnapshot();
    const claude = s.settings.islands.find(i => i.provider === 'claude')!;
    const codex = s.settings.islands.find(i => i.provider === 'codex')!;

    // 1. Draft coordinator + delegated worker inheriting parent assignment budget
    const draftCo = makeThread(s, {
        id: 't-draft-co',
        island: claude.id,
        task: 'tk-draft',
        role: 'coordinator',
    });
    const parentAssignThread = makeThread(s, {
        id: 't-parent-assign',
        island: codex.id,
        task: 'tk-draft',
        assignment: 'a-p',
        extraTold: s.state.projects[0].extra!.join('\n'),
    });
    const delegated = makeThread(s, {
        id: 't-delegated',
        island: claude.id,
        delegatedFrom: { thread: parentAssignThread.id, turn: 'u1', depth: 1 },
    });
    s.state.tasks.push({
        id: 'tk-draft',
        project: 'p1',
        title: 'Draft Plan',
        goal: 'DRAFT_GOAL_SECRET_TEXT',
        autoDispatch: false,
        reportToCoordinator: false,
        maxParallel: 2,
        phase: 'draft',
        coordinator: { island: claude.id, thread: draftCo.id, options: draftCo.options },
        assignments: [
            {
                ...fresh(codex.id, 'P'),
                id: 'a-p',
                task: 'tk-draft',
                title: 'Parent A',
                brief: 'Parent brief',
                budget: 5000,
                attempts: [
                    {
                        id: 'att-p',
                        n: 1,
                        thread: parentAssignThread.id,
                        kind: 'dispatch',
                        startedAt: 100,
                        turns: ['u1'],
                        status: 'running',
                    },
                ],
            },
        ],
        createdAt: 100,
    });
    s.logs[parentAssignThread.id] = [
        ev(parentAssignThread.id, 1, 'turn.started', { effort: 'high' }, 'u1'),
        ev(
            parentAssignThread.id,
            2,
            'usage',
            {
                scope: 'final',
                source: 'cli-final',
                input: 1000,
                cacheRead: 0,
                cacheWrite: 0,
                output: 500,
                reasoning: 0,
            },
            'u1',
        ),
        ev(parentAssignThread.id, 3, 'turn.ended', { status: 'completed' }, 'u1'),
    ];
    // Existing read-only quota snapshot (never queried actively)
    s.quota = {
        [claude.id]: {
            island: claude.id,
            provider: 'claude',
            observedAt: 1_700_000_000_000,
            source: 'claude-usage',
            allowed: true,
            plan: 'max',
            windows: [{ id: 'five_hour', label: '5h', usedPct: 35, resetsAt: null }],
        },
    };
    // Removed usage includes one deleted thread (included) and one duplicate of a live thread (deduped).
    s.removedUsage = [
        {
            thread: 't-deleted',
            turn: 'u-del',
            island: claude.id,
            provider: 'claude',
            model: 'claude-opus-5-5',
            effort: 'high',
            kind: 'chat',
            project: 'p1',
            startedAt: 10,
            endedAt: 20,
            status: 'completed',
            counts: { input: 600, output: 100 },
            unreported: false,
            cliCostUsd: 0.05,
        },
        {
            thread: parentAssignThread.id,
            turn: 'u1',
            island: codex.id,
            provider: 'codex',
            model: 'gpt-6.3-astra',
            effort: 'high',
            kind: 'assignment',
            project: 'p1',
            startedAt: 10,
            endedAt: 20,
            status: 'completed',
            counts: { input: 999999, output: 0 },
            unreported: false,
        },
    ];

    const coInsights = buildThreadInsights(s, draftCo);
    expect(coInsights.goal.statusCode).toBe('draft');
    expect(coInsights.goal.criteria.find(c => c.kind === 'task_phase')?.status).toBe('pending');
    expect(coInsights.context.attachments.find(a => a.category === 'extra_folders')).toMatchObject({
        status: 'attached',
        delivery: 'cli_flag',
        estimatedTokens: null,
        basis: 'provider_owned',
    });
    expect(coInsights.context.attachments.find(a => a.category === 'task_prompt')?.status).toBe('pending');
    expect(findSensitiveLeaks(coInsights, ['DRAFT_GOAL_SECRET_TEXT'])).toEqual([]);
    expect(coInsights.usage.quota).toMatchObject({ available: true, plan: 'max', allowed: true });
    // Native split = parentAssignThread (1,500) + t-deleted (700) = 2,200 (live duplicate 999,999 ignored!)
    expect(coInsights.usage.projectSplit.native.tokens).toBe(2200);
    expect(coInsights.usage.projectSplit.native.cliCostUsd).toBe(0.05);

    // Parent thread already told extra folders -> status 'attached'
    const parentInsights = buildThreadInsights(s, parentAssignThread);
    expect(parentInsights.context.attachments.find(a => a.category === 'extra_folders')?.status).toBe(
        'attached',
    );

    // Delegated worker carries role='delegated', inherits parent assignment budget (1500/5000)
    const delInsights = buildThreadInsights(s, delegated);
    expect(delInsights.goal.role).toBe('delegated');
    expect(delInsights.goal.hasGoal).toBe(false);
    expect(delInsights.goal.budgets.find(b => b.scope === 'assignment')).toMatchObject({
        used: 1500,
        cap: 5000,
        pct: 30,
        exceeded: false,
    });
    expect(delInsights.usage.threadTotal.tokens).toBeNull();

    // Media draft attachments: reference vs crop with note (note estimated, raw note never stored)
    const mediaParts: MediaPart[] = [
        {
            file: { name: 'img.png', path: 'art/img.png' },
            media: {
                source: { identity: 'id1', thread: 't1', path: 'art/img.png' },
                version: 'v1',
                bytes: 1200,
                width: 64,
                height: 64,
                note: 'MEDIA_NOTE_SECRET',
                delivery: 'reference',
            },
        },
        {
            image: { name: 'crop.png', mime: 'image/png', data: 'AAAA' },
            media: {
                source: { identity: 'id2', thread: 't1', path: 'art/crop.png' },
                version: 'v2',
                bytes: 2400,
                width: 32,
                height: 32,
                note: '',
                delivery: 'crop',
            },
        },
    ];
    const mediaDraft = summarizeDraftParts(mediaParts);
    expect(mediaDraft.pathOnlyFiles).toBe(1);
    expect(mediaDraft.images).toBe(1);
    expect(mediaDraft.estimatedTokens).toBeGreaterThan(0);
    expect(findSensitiveLeaks(mediaDraft, ['MEDIA_NOTE_SECRET'])).toEqual([]);

    // readPassiveGitHead accepts an in-root gitdir pointer and rejects oversized HEAD (> 1 KiB)
    const root = tempDir(path.resolve('.cache/test/insights-edge-'));
    const sub = path.join(root, 'subrepo');
    fs.mkdirSync(path.join(sub, '.internal-git'), { recursive: true });
    fs.writeFileSync(path.join(sub, '.internal-git', 'HEAD'), 'ref: refs/heads/in-root-branch\n');
    fs.writeFileSync(path.join(sub, '.git'), 'gitdir: .internal-git\n');
    expect(readPassiveGitHead(sub)).toEqual({ kind: 'branch', branch: 'in-root-branch' });

    const huge = path.join(root, 'huge-head');
    fs.mkdirSync(path.join(huge, '.git'), { recursive: true });
    fs.writeFileSync(path.join(huge, '.git', 'HEAD'), 'ref: refs/heads/' + 'a'.repeat(2048));
    expect(readPassiveGitHead(huge)).toEqual({ kind: 'none' });
});
