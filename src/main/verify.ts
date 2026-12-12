import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Service } from './service';
import type { Project, Thread } from '../shared/types';
import { check, id, uuid } from './store';
import { stopTree } from './providers/wire';
import { tr } from '../shared/i18n';
import { place } from './worktree';
import {
    OUTPUT_CHARS,
    plainOutput,
    validVerify,
    type Verification,
    type VerifyConfig,
} from '../shared/verify';

// 24b: runs a project's verification command. Never a model call, so it costs no tokens.
// One verification per project at a time; the rest wait in that project's queue.
export class Verifier {
    private queues = new Map<string, Promise<unknown>>();
    private children = new Set<ChildProcessWithoutNullStreams>();
    // Queued or running in this App session.
    readonly live = new Map<string, { thread: string; auto: boolean }>();
    constructor(private s: Service) {}
    private project(t: Thread) {
        return this.s.db.state.projects.find(p => p.id === t.project);
    }
    config(t: Thread) {
        return this.project(t)?.verify;
    }
    // Only the renderer's Settings › Projects reaches this (IPC projectVerify). No agent tool does.
    configure(project: string, value: VerifyConfig | null) {
        check(id(project) && (value === null || validVerify(value)), tr('verify.invalid'));
        const p = this.s.db.state.projects.find(x => x.id === project);
        check(p, tr('verify.invalid'));
        if (value) p.verify = { command: value.command, timeoutMin: value.timeoutMin };
        else delete p.verify;
        this.s.db.save();
        this.s.changed();
    }
    // The Verify button: whatever the project folder holds now, recorded under the last turn.
    manual(thread: string) {
        const t = this.s.thread(thread);
        check(this.config(t), tr('verify.noCommand'));
        check(![...this.live.values()].some(x => x.thread === t.id && !x.auto), tr('verify.alreadyQueued'));
        void this.run(t, this.s.limits.last(t)?.turnId, false);
    }
    run(
        t: Thread,
        turn: string | undefined,
        auto: boolean,
        progress?: (v: Verification) => void,
    ): Promise<Verification | undefined> {
        const p = this.project(t),
            cfg = p?.verify;
        if (!p || !cfg || this.s.closing) return Promise.resolve(undefined);
        const v: Verification = {
            id: uuid(),
            status: 'queued',
            command: cfg.command,
            timeoutMin: cfg.timeoutMin,
            at: Date.now(),
            ...(auto ? { auto: true } : {}),
        };
        this.live.set(v.id, { thread: t.id, auto });
        this.s.record(t.id, turn, 'verify', { ...v });
        progress?.(v);
        this.s.pushIndex();
        const job: Promise<Verification> = (this.queues.get(p.id) ?? Promise.resolve())
            .then(() => this.exec(t, turn, p, v, progress))
            .finally(() => {
                this.live.delete(v.id);
                if (this.queues.get(p.id) === job) this.queues.delete(p.id);
                if (!this.s.closing) this.s.pushIndex();
            });
        this.queues.set(
            p.id,
            job.catch(() => undefined),
        );
        return job;
    }
    private exec(
        t: Thread,
        turn: string | undefined,
        p: Project,
        queued: Verification,
        progress?: (v: Verification) => void,
    ): Promise<Verification> {
        if (this.s.closing) return Promise.resolve({ ...queued, status: 'interrupted' });
        const start = Date.now(),
            busy = () => [...this.s.active.values()].some(r => r.thread.project === p.id);
        const v: Verification = { ...queued, status: 'running', at: start };
        this.s.record(t.id, turn, 'verify', { ...v });
        progress?.(v);
        let others = busy(),
            out = '',
            timedOut = false,
            exit: { code: number | null } | undefined,
            done = false;
        return new Promise<Verification>(resolve => {
            const env = { ...process.env };
            delete env.ELECTRON_RUN_AS_NODE;
            let child: ChildProcessWithoutNullStreams | undefined;
            const finish = (x: Partial<Verification>) => {
                if (done) return;
                done = true;
                clearInterval(poll);
                clearTimeout(timer);
                clearTimeout(drain);
                if (child) this.children.delete(child);
                const r: Verification = {
                    ...v,
                    ms: Date.now() - start,
                    output: plainOutput(out).slice(-OUTPUT_CHARS),
                    ...(others || busy() ? { others: true } : {}),
                    ...x,
                };
                if (!this.s.closing) this.s.record(t.id, turn, 'verify', r);
                resolve(r);
            };
            const result = (): Partial<Verification> =>
                timedOut
                    ? { status: 'timeout', exitCode: exit?.code ?? null }
                    : this.s.closing
                      ? { status: 'interrupted' }
                      : { status: exit?.code === 0 ? 'passed' : 'failed', exitCode: exit?.code ?? null };
            const poll = setInterval(() => {
                if (busy()) others = true;
            }, 500);
            const timer = setTimeout(() => {
                timedOut = true;
                if (child) stopTree(child);
            }, queued.timeoutMin! * this.s.monitor.minute);
            let drain: ReturnType<typeof setTimeout> | undefined;
            try {
                // The system shell, as in a terminal: cmd on Windows, sh on macOS.
                child = spawn(queued.command, {
                    cwd: place(this.s, t).cwd || p.path,
                    shell: true,
                    windowsHide: true,
                    detached: process.platform !== 'win32',
                    env,
                    stdio: 'pipe',
                });
            } catch (e) {
                finish({ status: 'error', error: e instanceof Error ? e.message : String(e) });
                return;
            }
            this.children.add(child);
            child.stdin.end();
            const add = (b: Buffer) => {
                out = (out + b.toString('utf8')).slice(-OUTPUT_CHARS * 2);
            };
            child.stdout.on('data', add);
            child.stderr.on('data', add);
            child.on('error', e => finish({ status: 'error', error: e.message }));
            // A background process left by the command can hold the pipes open: settle a second after exit.
            child.on('exit', code => {
                exit = { code };
                drain = setTimeout(() => finish(result()), 1000);
            });
            child.on('close', code => {
                exit ??= { code };
                finish(result());
            });
        });
    }
    close() {
        for (const c of this.children) stopTree(c);
    }
}

// What a parent island or the coordinator reads about a verification. Output only when it did not pass.
export function verifyReport(v: Verification) {
    const result =
        v.status === 'passed'
            ? tr('verify.resultPassed')
            : v.status === 'failed'
              ? tr('verify.resultFailed', { code: String(v.exitCode ?? '?') })
              : v.status === 'timeout'
                ? tr('verify.resultTimeout', { n: v.timeoutMin ?? '' })
                : v.status === 'error'
                  ? tr('verify.resultError', { error: v.error ?? '' })
                  : tr('verify.resultInterrupted');
    const lines = [
        tr('verify.report', { command: v.command, result, seconds: Math.round((v.ms ?? 0) / 1000) }),
    ];
    if (v.status !== 'passed') lines.push(tr('verify.reportNotDone'));
    if (v.others) lines.push(tr('verify.others'));
    if (v.status !== 'passed' && v.output?.trim())
        lines.push(tr('verify.reportOutput') + '\n```\n' + v.output.trim() + '\n```');
    return lines.join('\n');
}
