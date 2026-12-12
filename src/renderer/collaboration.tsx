import React, { useState } from 'react';
import { languageNames, tr } from '../shared/i18n';
import { collabDefaults } from '../shared/collab';
import type { Settings } from '../shared/types';
const templates = ['handoff', 'opinion', 'panel', 'until'];
export function Collaborate({
    s,
    source,
    insert,
}: {
    s: Settings;
    source: string;
    insert: (text: string) => void;
}) {
    const targets = [...s.islands.filter(i => i.id !== source), ...s.islands.filter(i => i.id === source)],
        [open, O] = useState(false),
        [kind, K] = useState('handoff'),
        [a, A] = useState(''),
        [b, B] = useState('');
    const first = targets.find(i => i.id === a) ?? targets[0],
        others = targets.filter(i => i !== first),
        second = others.find(i => i.id === b) ?? others[0],
        two = ['panel', 'until'].includes(kind);
    if (s.collab?.enabled === false) return null;
    return (
        <div className="collab-picker">
            <button aria-expanded={open} data-testid="collab-menu" onClick={() => O(!open)}>
                {tr('collab.menu')}
            </button>
            {open && (
                <div className="collab-choices">
                    <select aria-label={tr('collab.menu')} value={kind} onChange={e => K(e.target.value)}>
                        {templates.map(k => (
                            <option key={k} value={k}>
                                {tr('collab.' + k)}
                            </option>
                        ))}
                    </select>
                    {[targets, ...(two ? [others] : [])].map((list, n) => (
                        <select
                            key={n}
                            aria-label={n ? 'B' : 'A'}
                            value={(n ? second : first)?.id ?? ''}
                            onChange={e => (n ? B : A)(e.target.value)}
                        >
                            {list.map(i => (
                                <option key={i.id} value={i.id}>
                                    {i.name}
                                </option>
                            ))}
                        </select>
                    ))}
                    <button
                        disabled={!first || (two && !second)}
                        onClick={() => {
                            insert(
                                tr('collab.prompt.' + kind, {
                                    language: languageNames[s.language],
                                    a: `${first.name} (${first.id})`,
                                    b: second ? `${second.name} (${second.id})` : '',
                                }),
                            );
                            O(false);
                        }}
                    >
                        {tr('collab.insert')}
                    </button>
                </div>
            )}
        </div>
    );
}
export function CollaborationSettings({ s, set }: { s: Settings; set: (s: Settings) => void }) {
    const c = s.collab ?? collabDefaults,
        edit = (v: Partial<typeof c>) => set({ ...s, collab: { ...c, ...v } });
    return (
        <section data-testid="collab-settings">
            <h2>{tr('collab.name')}</h2>
            <div className="collab-preferences">
                {(['enabled', 'nested', 'autoResume'] as const).map(k => (
                    <label key={k}>
                        <input
                            type="checkbox"
                            checked={c[k]}
                            onChange={e => edit({ [k]: e.target.checked })}
                        />
                        {tr('collab.' + (k === 'autoResume' ? 'auto' : k))}
                    </label>
                ))}
                <label>
                    {tr('collab.max')}
                    <input
                        type="number"
                        min={1}
                        max={32}
                        value={c.maxWorkers}
                        onChange={e => edit({ maxWorkers: Number(e.target.value) })}
                    />
                </label>
            </div>
            <strong>{tr('collab.pairs')}</strong>
            {c.pairs.length === 0
                ? ' —'
                : c.pairs.map(p => (
                      <div key={p}>
                          {p
                              .split('>')
                              .map(id => s.islands.find(i => i.id === id)?.name ?? id)
                              .join(' → ')}{' '}
                          <button onClick={() => edit({ pairs: c.pairs.filter(pair => pair !== p) })}>
                              {tr('collab.revoke')}
                          </button>
                      </div>
                  ))}
        </section>
    );
}
