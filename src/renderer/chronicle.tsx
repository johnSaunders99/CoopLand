import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Snapshot } from '../shared/types';
import type { TurnRow } from '../shared/history';
import { chronicle } from '../shared/chronicle';
import { dayKey, journalMax, setNote, type Journal } from '../shared/journal';
import { tokens } from '../shared/i18n';
import { date, duration, num, tokenSummary } from '../shared/i18n/format';
import { threadTitle } from '../shared/i18n/legacy';
import { useT } from './language';

// One day's work chronicle under the stats heatmap: local, zero tokens, computed only when you pick the day.
// The day's 手記 is the user's own words: kept in the data folder through window.coop.journal, never in the snapshot.
export function ChronicleDay({
    s,
    rows,
    day,
    close,
}: {
    s: Snapshot;
    rows: TurnRow[];
    day: number;
    close: () => void;
}) {
    const t = useT(),
        lang = s.settings.language,
        c = useMemo(() => chronicle(s, rows, day), [s.logs, s.state, rows, day]);
    const n = (x: number) => num(lang, x),
        clock = (ms: number) => date(lang, ms, { hour: '2-digit', minute: '2-digit' });
    const th = c.longest && s.state.threads.find(x => x.id === c.longest!.thread);
    const key = dayKey(day),
        today = key === dayKey(Date.now()),
        [notes, setNotes] = useState<Journal>(),
        [status, say] = useState('');
    const pending = useRef<{ key: string; text: string }>(),
        timer = useRef<ReturnType<typeof setTimeout>>();
    const fail = (e: unknown) =>
        say(String(e).replace(/^Error: Error invoking remote method '[^']+': (?:Error: )?/, ''));
    // Saved after a short pause, on blur, and when the day changes or the chronicle closes.
    const flush = () => {
        clearTimeout(timer.current);
        const p = pending.current;
        pending.current = undefined;
        return p ? window.coop.journal.write(p.key, p.text).catch(fail) : Promise.resolve();
    };
    const write = (text: string) => {
        setNotes(j => setNote(j ?? {}, key, text));
        say('');
        pending.current = { key, text };
        clearTimeout(timer.current);
        timer.current = setTimeout(flush, 800);
    };
    const save = () =>
        void flush()
            .then(() => window.coop.journal.export())
            .then(f => {
                if (f) say(t('journal.exported'));
            }, fail);
    useEffect(() => {
        let live = true;
        window.coop.journal.read().then(j => {
            if (live) setNotes(j);
        }, fail);
        return () => {
            live = false;
        };
    }, []);
    useEffect(() => () => void flush(), [key]);
    const usage = tokenSummary(lang, c.tokens, value =>
        t('chronicle.tokens', { tokens: tokens(c.tokens, value) }),
    );
    const lines =
        c.turns || c.first != null
            ? [
                  t('chronicle.turns', {
                      n: n(c.turns),
                      done: n(c.completed),
                      failed: n(c.failed),
                      limit: n(c.limit),
                  }),
                  c.tokens > 0 && usage,
                  c.assignments > 0 && t('chronicle.assignments', { n: n(c.assignments) }),
                  c.files > 0 && t('chronicle.files', { n: n(c.files) }),
                  (c.workers > 0 || c.relays > 0) &&
                      t('chronicle.collab', { workers: n(c.workers), relays: n(c.relays) }),
                  c.longest &&
                      t('chronicle.longest', {
                          time: duration(lang, c.longest.ms),
                          title: th ? threadTitle(lang, s.state, th) : '',
                      }),
                  c.first != null &&
                      c.last != null &&
                      t('chronicle.span', { first: clock(c.first), last: clock(c.last) }),
              ].filter((x): x is string | typeof usage => !!x)
            : [];
    const note = notes?.[key] ?? '',
        noteShown = !!notes && (lines.length > 0 || today || !!note);
    return (
        <section
            className="chronicle"
            data-testid="chronicle"
            aria-label={t('chronicle.title', {
                date: date(lang, day, { year: 'numeric', month: 'short', day: 'numeric' }),
            })}
        >
            <div className="chronicle-head">
                <h3>
                    {t('chronicle.title', {
                        date: date(lang, day, { year: 'numeric', month: 'short', day: 'numeric' }),
                    })}
                </h3>
                {notes && (
                    <button className="journal-export" disabled={!Object.keys(notes).length} onClick={save}>
                        {t('journal.export')}
                    </button>
                )}
                <button aria-label={t('chat.close')} onClick={close}>
                    ✕
                </button>
            </div>
            {lines.length ? (
                <ul>
                    {lines.map(x =>
                        typeof x === 'string' ? (
                            <li key={x}>{x}</li>
                        ) : (
                            <li key="tokens" title={x.title}>
                                {x.text}
                            </li>
                        ),
                    )}
                </ul>
            ) : (
                <p>{t('chronicle.empty')}</p>
            )}
            {noteShown && (
                <textarea
                    className="journal"
                    data-testid="journal"
                    aria-label={t('journal.label')}
                    title={t('journal.private')}
                    placeholder={t(today ? 'journal.today' : 'journal.day')}
                    value={note}
                    maxLength={journalMax}
                    onChange={e => write(e.target.value)}
                    onBlur={() => void flush()}
                />
            )}
            {status && <small role="status">{status}</small>}
            <small>{t('chronicle.note')}</small>
        </section>
    );
}
