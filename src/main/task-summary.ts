import fs from 'node:fs';
import path from 'node:path';
import { modelEfforts, modelEntry } from '../shared/agents';
import { chatMember } from '../shared/group-chat';
import { t, tr } from '../shared/i18n';
import { promotionPlan, summaryGoal, type SummaryRequest, type TaskSummary } from '../shared/tasks';
import { teaChoices } from '../shared/tea';
import type { Event, Island } from '../shared/types';
import { dshChatPatch } from './acp-chat-config';
import { chatArgs, chatEffort, codexMcpNames, runAcpChat, runChat, runCodexChat } from './group-chat';
import type { Service } from './service';
import { check, id, text } from './store';

const clip = (s: string, n: number) => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

// Main owns the transcript. No renderer-supplied prompts, unsent drafts, tool output, worker
// logs or reasoning. Keep corrections and the newest exchanges ahead of long earlier replies.
export function summaryContext(events: readonly Event[]) {
    const plan = promotionPlan(events);
    const messages: { role: string; text: string }[] = [];
    const completed = new Set<string>();
    const workers = new Map<string, { title: string; status: string; verification?: string }>();
    let remaining = 18000;
    for (let n = events.length - 1; n >= 0 && messages.length < 24 && remaining > 0; n--) {
        const { kind, data, turnId } = events[n];
        if (kind === 'turn.ended' && turnId && data.status === 'completed') completed.add(turnId);
        // Only the latest visible worker card, not the child thread. A completed turn is
        // distinct from a successful verification and neither establishes desktop acceptance.
        if (
            kind === 'work.updated' &&
            data.worker &&
            data.workerStatus &&
            typeof data.title === 'string' &&
            workers.size < 8 &&
            !workers.has(data.worker)
        ) {
            workers.set(data.worker, {
                title: clip(data.title, 180),
                status: data.workerStatus,
                verification: data.verify?.status,
            });
        }
        if (data.parent || data.auto || typeof data.text !== 'string') continue;
        if (kind !== 'message.done' && kind !== 'steer') continue;
        const role = kind === 'steer' ? 'user' : data.role;
        if (role !== 'user' && !(role === 'assistant' && turnId && completed.has(turnId))) continue;
        const body = data.text
            .replace(/^(~{3,})\r?\n[\s\S]*?^\1\r?$/gm, '')
            .replace(/```json\s*([\s\S]*?)```/gi, (raw: string) => (raw.includes('"assignments"') ? '' : raw))
            .trim();
        if (!body) continue;
        const content = clip(body, Math.min(remaining, 3000));
        messages.push({ role, text: content });
        remaining -= content.length;
    }
    check(messages.length || plan, tr('promote.failed'));
    return JSON.stringify({
        messages: messages.reverse(),
        workers: [...workers.values()],
        plan: plan && Object.fromEntries(Object.entries(plan.fields).map(([k, v]) => [k, clip(v, 1000)])),
    });
}

export function parseSummary(raw: string): TaskSummary {
    const failed = tr('promote.failed');
    check(text(raw, 64000), failed);
    const body = raw.trim();
    let value;
    try {
        value = JSON.parse(/^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(body)?.[1] ?? body);
    } catch {
        throw Error(failed);
    }
    const field = (key: keyof TaskSummary) => {
        const v = value?.[key];
        check(text(v, key === 'title' ? 100 : 32000), failed);
        return (v as string).trim();
    };
    const result = {
        title: field('title').replace(/\s+/g, ' '),
        goal: field('goal'),
        completed: field('completed'),
        pending: field('pending'),
        acceptance: field('acceptance'),
    };
    check(result.title && result.goal && text(summaryGoal(result), 32000), failed);
    return result;
}

type Live = { request: string; stop?: () => void };
export class TaskSummaries {
    private active = new Map<string, Live>();
    constructor(private s: Service) {}

    running(thread: string) {
        return this.active.has(thread);
    }
    cancel(request: string) {
        check(id(request));
        for (const [key, live] of this.active) {
            if (live.request !== request) continue;
            this.active.delete(key);
            live.stop?.();
        }
    }
    close() {
        for (const live of this.active.values()) this.cancel(live.request);
    }

    private resolve(r: SummaryRequest) {
        const source = this.s.tasks.promotionSource(r.thread, r.through);
        const island = this.s.island(source.island);
        const model = source.options.model;
        check(island.id === r.island && model === r.model, tr('promote.changed'));
        check(chatMember(island) && !this.s.limits.executionHeld(island.id, model), tr('promote.failed'));
        // Reuse the tea room's transport allowlist. Never pass arbitrary ACP access flags.
        if (island.provider === 'acp') {
            const choices = teaChoices({
                settings: this.s.db.settings,
                models: this.s.models,
                quota: this.s.limits.values,
            });
            check(
                choices.some(
                    c => c.island === island.id && !c.unavailable && (!model || c.model === model),
                ) &&
                    (island.preset !== 'dsh' || !!model),
                tr('promote.failed'),
            );
        }
        return island;
    }

    async generate(r: SummaryRequest) {
        check(r && id(r.request) && id(r.thread) && r.consent === true && Number.isSafeInteger(r.through));
        check(
            !this.running(r.thread) && ![...this.active.values()].some(v => v.request === r.request),
            tr('polish.busy'),
        );
        const island = this.resolve(r);
        const prompt = summaryContext(this.s.db.logs[r.thread] ?? []);
        const live: Live = { request: r.request };
        const current = () => {
            check(this.active.get(r.thread) === live && this.resolve(r) === island, tr('promote.changed'));
        };
        this.active.set(r.thread, live);
        try {
            const reply = await this.run(island, r.model, prompt, live, current);
            current();
            check(!reply.error && !reply.limit && !reply.modelUnavailable, tr('promote.failed'));
            return parseSummary(reply.text);
        } finally {
            if (this.active.get(r.thread) === live) this.active.delete(r.thread);
        }
    }

    // One isolated text turn, never Service.send: no resume, quota probes, automatic approvals,
    // collab tools, task events, coordinator budget or changes to the conversation's permissions.
    private async run(island: Island, model: string, prompt: string, live: Live, current: () => void) {
        const { root, state, settings } = this.s.db;
        const parent = fs.realpathSync.native(root);
        for (const project of state.projects) {
            for (const folder of [project.path, ...(project.extra ?? [])]) {
                const rel = path.relative(
                    fs.existsSync(folder) ? fs.realpathSync.native(folder) : folder,
                    parent,
                );
                check(
                    path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep),
                    tr('promote.failed'),
                );
            }
        }
        const system = t(settings.language, 'promote.directive');
        const entry = modelEntry({ ...island, model }, this.s.models[island.id], model);
        const effort = chatEffort(entry && modelEfforts(island, entry));
        const options = { live, tea: true, timeoutMs: 120000 };
        const cwd = fs.mkdtempSync(path.join(parent, 'task-summary-'));
        let patch: string | undefined;
        try {
            if (island.provider === 'codex') {
                const mcpOff = await codexMcpNames(island, cwd, system, 1000, live);
                current();
                return await runCodexChat(island, { system, model, effort, mcpOff }, cwd, prompt, options);
            }
            if (island.provider === 'claude') {
                const args = [...chatArgs({ system, model, effort }), '--no-session-persistence'];
                return await runChat(island, args, cwd, prompt, options);
            }
            if (island.preset === 'dsh') {
                const file = cwd + '.json';
                fs.writeFileSync(file, dshChatPatch(system), { flag: 'wx' });
                patch = file;
            }
            return await runAcpChat(island, { system, model, patch }, cwd, prompt, options);
        } finally {
            try {
                if (patch) fs.unlinkSync(patch);
                fs.rmdirSync(cwd);
            } catch {
                // Never recursively delete files created by an external CLI.
            }
        }
    }
}
