import React from 'react';
import { tr } from '../shared/i18n';
import type { Options, Provider, Snapshot } from '../shared/types';

const icons = {
    back: <path d="M13.5 8h-11m5-5-5 5 5 5" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
    refresh: (
        <path
            d="M13.5 6.3A5.7 5.7 0 1 0 13 11m.5-8.8v4.1H9.4"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
        />
    ),
    search: (
        <g strokeWidth="1.6" strokeLinecap="round">
            <circle cx="6.7" cy="6.7" r="4.5" />
            <path d="m10 10 4 4" />
        </g>
    ),
    tools: (
        <path
            d="M5.1 4.5 1.6 8l3.5 3.5m5.8-7L14.4 8l-3.5 3.5m-2-9L7.1 13.5"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
        />
    ),
    thought: (
        <g strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round">
            <path d="M5 11.6C.6 8.7 2.2 2 8 2c5.5 0 7.1 6.4 3.3 9.2H9M6.5 6.6h.1m2.8 0h.1" />
            <circle cx="4" cy="13.6" r=".7" />
        </g>
    ),
    signIn: (
        <path
            d="M9 2h4.5v12H9M2 8h8M6.5 4.5 10 8l-3.5 3.5"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
        />
    ),
    plus: <path d="M8 2.5v11M2.5 8h11" strokeWidth="1.7" strokeLinecap="round" />,
    folder: (
        <path
            d="M1.5 4a1 1 0 0 1 1-1H6l1.5 1.7h6a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1Z"
            strokeWidth="1.4"
            strokeLinejoin="round"
        />
    ),
    more: (
        <g fill="currentColor" stroke="none">
            <circle cx="3" cy="8" r="1.2" />
            <circle cx="8" cy="8" r="1.2" />
            <circle cx="13" cy="8" r="1.2" />
        </g>
    ),
    wait: (
        <>
            <path d="M8 2.6v6.6" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="8" cy="12.9" r="1.45" fill="currentColor" stroke="none" />
        </>
    ),
    ask: (
        <>
            <path
                d="M5.3 5.3a2.75 2.75 0 1 1 4 2.45c-.85.45-1.3.95-1.3 1.85v.35"
                strokeWidth="2.1"
                strokeLinecap="round"
            />
            <circle cx="8" cy="13.1" r="1.35" fill="currentColor" stroke="none" />
        </>
    ),
    done: (
        <>
            <path d="M3 8.5l3.2 3.2L13 4.6" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
        </>
    ),
    error: (
        <>
            <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" strokeWidth="2.3" strokeLinecap="round" />
        </>
    ),
    pause: (
        <>
            <path d="M5.4 3.4v9.2M10.6 3.4v9.2" strokeWidth="2.5" strokeLinecap="round" />
        </>
    ),
    clock: (
        <>
            <circle cx="8" cy="8" r="5.7" strokeWidth="1.8" />
            <path d="M8 4.8V8l2.3 1.7" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </>
    ),
    limit: (
        <>
            <path
                d="M2.4 8h7.8M7.2 4.9 10.3 8l-3.1 3.1"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
            <path d="M13.4 3v10" strokeWidth="2.1" strokeLinecap="round" />
        </>
    ),
    stop: (
        <>
            <rect x="3.8" y="3.8" width="8.4" height="8.4" rx="1.4" fill="currentColor" stroke="none" />
        </>
    ),
    relay: (
        <>
            <path
                d="M2.6 8h9.8M8.6 4.2 12.4 8l-3.8 3.8"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </>
    ),
    info: (
        <>
            <circle cx="8" cy="3.9" r="1.4" fill="currentColor" stroke="none" />
            <path d="M8 7v6" strokeWidth="2.2" strokeLinecap="round" />
        </>
    ),
    caution: (
        <>
            <path d="M8 1.8 14.8 13.6H1.2Z" strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M8 6v3.6" strokeWidth="1.8" strokeLinecap="round" />
            <circle cx="8" cy="11.6" r="1.05" fill="currentColor" stroke="none" />
        </>
    ),
    bolt: (
        <>
            <path d="M9.4 1.3 3.4 9.1h4l-1.1 5.6 6.3-8.1H8.5Z" fill="currentColor" stroke="none" />
        </>
    ),
    unlock: (
        <>
            <rect x="2.8" y="7.2" width="10.4" height="7.2" rx="1.6" fill="currentColor" stroke="none" />
            <path d="M5.2 7.2V5a2.8 2.8 0 0 1 5.5-.8" strokeWidth="1.8" strokeLinecap="round" />
        </>
    ),
    eye: (
        <>
            <path d="M1.3 8S3.8 3.6 8 3.6 14.7 8 14.7 8 12.2 12.4 8 12.4 1.3 8 1.3 8Z" strokeWidth="1.6" />
            <circle cx="8" cy="8" r="2.1" fill="currentColor" stroke="none" />
        </>
    ),
    plan: (
        <>
            <path d="M6.6 4.4h7M6.6 8h7M6.6 11.6h7" strokeWidth="1.7" strokeLinecap="round" />
            <path
                d="M1.9 4.3l1.1 1.1 1.8-2M1.9 7.9l1.1 1.1 1.8-2"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
            <circle cx="3.3" cy="11.6" r="1.05" fill="currentColor" stroke="none" />
        </>
    ),
    branch: (
        <>
            <circle cx="4.4" cy="3.5" r="1.75" strokeWidth="1.5" />
            <circle cx="4.4" cy="12.5" r="1.75" strokeWidth="1.5" />
            <circle cx="11.6" cy="5.4" r="1.75" strokeWidth="1.5" />
            <path d="M4.4 5.3v5.4M11.6 7.2c0 2.6-2.4 3.2-5.6 4.1" strokeWidth="1.5" />
        </>
    ),
    terminal: (
        <>
            <path d="M2.4 4 6.4 8l-4 4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M8.2 12.4h5.4" strokeWidth="2" strokeLinecap="round" />
        </>
    ),
    focus: (
        <>
            <path
                d="M2.4 6V3.6c0-.7.5-1.2 1.2-1.2H6M10 2.4h2.4c.7 0 1.2.5 1.2 1.2V6M13.6 10v2.4c0 .7-.5 1.2-1.2 1.2H10M6 13.6H3.6c-.7 0-1.2-.5-1.2-1.2V10"
                strokeWidth="1.7"
                strokeLinecap="round"
            />
            <circle cx="8" cy="8" r="1.7" fill="currentColor" stroke="none" />
        </>
    ),
    down: (
        <>
            <path
                d="M8 2.4v10.2M4 8.8l4 4 4-4"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </>
    ),
    mail: (
        <>
            <rect x="1.7" y="3.4" width="12.6" height="9.2" rx="1.5" strokeWidth="1.6" />
            <path d="m2.3 4.3 5.7 4.4 5.7-4.4" strokeWidth="1.6" strokeLinejoin="round" />
        </>
    ),
    chevron: (
        <>
            <path d="M6 3.4 10.6 8 6 12.6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </>
    ),
};
type IconName = keyof typeof icons;
export function Icon({ name }: { name: IconName }) {
    return (
        <svg aria-hidden="true" className="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor">
            {icons[name]}
        </svg>
    );
}

export type Tone = 'wait' | 'done' | 'error' | 'hold' | 'busy' | 'quiet';
type Status = { tone: Tone; icon?: IconName; spin?: boolean };
const wait: Status = { tone: 'wait', icon: 'wait' },
    ask: Status = { tone: 'wait', icon: 'ask' },
    done: Status = { tone: 'done', icon: 'done' },
    error: Status = { tone: 'error', icon: 'error' },
    pause: Status = { tone: 'hold', icon: 'pause' },
    quota: Status = { tone: 'hold', icon: 'clock' },
    budget: Status = { tone: 'hold', icon: 'limit' },
    busy: Status = { tone: 'busy' },
    verifying: Status = { tone: 'busy', spin: true },
    stopped: Status = { tone: 'quiet', icon: 'stop' },
    quiet: Status = { tone: 'quiet' };

// threadWatch carries the message code, even when its label has been localized or shortened.
export function toneOfThread({ state, code }: { state: string; code?: string }): Status {
    switch (state) {
        case 'approval':
        case 'missing':
        case 'stuck':
        case 'loop':
            return wait;
        case 'question':
            return ask;
        case 'failed':
            return error;
        case 'limit':
            return quota;
        case 'running':
        case 'thinking':
        case 'quiet':
            return busy;
        case 'done':
            return done;
        case 'stopped':
            return code === 'quota.stoppedValue1LimitExceededValue2Value3' ? budget : stopped;
        case 'relayed':
            return { tone: 'quiet', icon: 'relay' };
        default:
            return quiet;
    }
}
export function toneOfAssignment(code: string, override?: 'budget' | 'quota'): Status {
    if (override) return override === 'budget' ? budget : quota;
    switch (code) {
        case 'running':
            return busy;
        case 'verifying':
            return verifying;
        case 'paused':
            return quota;
        case 'review':
        case 'missing':
            return wait;
        case 'failed':
            return error;
        case 'stopped':
            return stopped;
        case 'done':
            return done;
        default:
            return quiet;
    }
}
export function toneOfTask({
    halted,
    summarizing,
    ended,
    waiting,
    reported,
}: {
    halted?: boolean;
    summarizing: boolean;
    ended: boolean;
    waiting: boolean;
    reported: boolean;
}): Status {
    if (halted) return pause;
    if (summarizing) return busy;
    if (ended && reported) return done;
    if (waiting) return wait;
    return ended ? done : busy;
}
export function toneOfInbox(kind: string, live: boolean): Status {
    const status =
        kind === 'question'
            ? ask
            : ['failed', 'removal', 'ledgerRecovery'].includes(kind)
              ? error
              : ['quota', 'limit'].includes(kind)
                ? quota
                : kind === 'interrupted'
                  ? pause
                  : ['done', 'taskDone'].includes(kind)
                    ? done
                    : wait;
    return live ? status : { tone: 'quiet', icon: status.icon };
}
export const inboxTone = (items: Snapshot['inbox']) =>
    items.some(i => i.state === 'open' && (i.kind === 'approval' || i.kind === 'question'))
        ? 'wait'
        : 'quiet';

type Pose = { rank: number; sign?: string };
export function toneOfPose({ rank, sign }: Pose): Status {
    switch (rank) {
        case 0:
            return wait;
        case 1:
            return ask;
        case 2:
            return sign === '×' ? error : wait;
        case 3:
            return busy;
        case 4:
            return quota;
        case 5:
            return done;
        default:
            return quiet;
    }
}
export function PoseIcon({ pose }: { pose: Pose }) {
    const { icon } = toneOfPose(pose);
    return icon ? <Icon name={icon} /> : null;
}
export function toneOfReceipt(state: string): Status {
    switch (state) {
        case 'sending':
            return busy;
        case 'accepted':
        case 'dismissed':
            return done;
        case 'uncertain':
            return wait;
        case 'failed':
            return error;
        default:
            return quiet;
    }
}
export function toneOfVerification(state: string): Status {
    switch (state) {
        case 'running':
            return verifying;
        case 'passed':
            return done;
        case 'failed':
        case 'timeout':
        case 'error':
            return error;
        case 'interrupted':
            return pause;
        default:
            return quiet;
    }
}
const defaults: Partial<Record<Tone, IconName>> = {
    wait: 'wait',
    done: 'done',
    error: 'error',
    hold: 'pause',
};
type SpanProps = React.HTMLAttributes<HTMLSpanElement>;
export function StatusBadge({
    tone,
    icon = defaults[tone],
    spin,
    small,
    label,
    title = label,
    className = '',
    ...props
}: Status & SpanProps & { label: string; small?: boolean }) {
    return (
        <span
            {...props}
            className={['badge', tone, small && 'sm', className].filter(Boolean).join(' ')}
            title={title || undefined}
        >
            {icon ? (
                <Icon name={icon} />
            ) : (
                <i className={spin ? 'spin' : tone === 'busy' ? 'pulse' : 'ring'} aria-hidden="true" />
            )}
            {label && <span className="t">{label}</span>}
        </span>
    );
}
export function StatusDot({
    tone,
    icon = defaults[tone],
    label,
    className = '',
}: Status & { label?: string; className?: string }) {
    return (
        <span
            className={['sdot', tone, className].filter(Boolean).join(' ')}
            data-tone={tone}
            role={label ? 'img' : undefined}
            aria-hidden={!label}
            aria-label={label}
        >
            {icon && tone !== 'quiet' && <Icon name={icon} />}
        </span>
    );
}
export function Count({
    n,
    tone,
    label,
    className = '',
    ...props
}: SpanProps & { n: number; tone: 'wait' | 'quiet'; label: string }) {
    return n > 0 ? (
        <span {...props} className={['count', tone, className].filter(Boolean).join(' ')} aria-label={label}>
            {n}
        </span>
    ) : null;
}

const modes = {
    ask: ['ask', 'chat.askEachTime'],
    turbo: ['bolt', 'models.turbo'],
    full: ['unlock', 'chat.fullAccess'],
    allow: ['terminal', 'allow.tag'],
    read: ['eye', 'chat.readOnly'],
    plan: ['plan', 'plan.mode'],
    worktree: ['branch', 'worktree.title'],
    focus: ['focus', 'chat.focus'],
} as const;
export function ModeTag({ mode, count }: { mode: keyof typeof modes; count?: number }) {
    const [icon, key] = modes[mode];
    return (
        <span className={'tag ' + (['turbo', 'full', 'allow'].includes(mode) ? 'solid' : 'soft')}>
            <Icon name={icon} />
            <span>
                {tr(key)}
                {count != null && ' × ' + count}
            </span>
        </span>
    );
}
export function accessMode(provider: Provider | undefined, options: Pick<Options, 'permission' | 'mode'>) {
    // In plan mode the stored permission is what Codex restores after planning.
    if (provider === 'acp' && options.permission === 'full') return 'turbo';
    if (options.mode === 'plan') return 'plan';
    if (options.permission === 'full') return 'full';
    if (options.permission === 'read') return 'read';
}
type HintProps = React.HTMLAttributes<HTMLElement> & {
    tone?: 'solid' | 'soft' | 'wait' | 'error';
    icon?: IconName;
    inline?: boolean;
};
export function Hint({
    tone = 'solid',
    inline,
    icon = tone === 'error' ? 'error' : tone === 'wait' ? 'wait' : tone === 'soft' ? 'info' : 'caution',
    className,
    children,
    ...props
}: HintProps) {
    const Tag = inline ? 'span' : 'div';
    return (
        <Tag {...props} className={['hint', tone, inline && 'inline', className].filter(Boolean).join(' ')}>
            <Icon name={icon} />
            {inline ? <span>{children}</span> : <div>{children}</div>}
        </Tag>
    );
}
export function HintBox({
    tone,
    className,
    children,
    ...props
}: React.HTMLAttributes<HTMLElement> & { tone?: 'wait' | 'hold' | 'done' | 'error' }) {
    return (
        <section {...props} className={['hint-box', tone, className].filter(Boolean).join(' ')}>
            {children}
        </section>
    );
}
