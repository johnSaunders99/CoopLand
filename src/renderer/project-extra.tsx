import React, { useState } from 'react';
import { tr } from '../shared/i18n';
import { extraLimit } from '../shared/extra';
import type { Api, Project } from '../shared/types';

const plain = (e: unknown) =>
    String(e).replace(/^Error: Error invoking remote method '[^']+': (?:Error: )?/, '');

// Settings › Projects: each project's extra folders, the only place they change. Saved right away.
export function ProjectExtras({ api, projects }: { api: Api; projects: Project[] }) {
    const [note, setNote] = useState<Record<string, string>>({});
    if (!projects.length) return null;
    const save = async (p: Project, folders: string[]) => {
        try {
            await api.projectExtra(p.id, folders);
            setNote(n => ({ ...n, [p.id]: '' }));
        } catch (e) {
            setNote(n => ({ ...n, [p.id]: plain(e) }));
        }
    };
    return (
        <>
            <h2>{tr('extra.title')}</h2>
            <p>{tr('extra.hint')}</p>
            <div className="project-verify-list">
                {projects.map(p => {
                    const dirs = p.extra ?? [];
                    return (
                        <div key={p.id} className="project-extra" data-testid="project-extra">
                            <h3>{p.name}</h3>
                            {dirs.length ? (
                                <ul>
                                    {dirs.map(d => (
                                        <li key={d}>
                                            <code title={d}>{d}</code>
                                            <button
                                                data-testid="extra-remove"
                                                aria-label={tr('extra.remove') + tr('punct.dot') + d}
                                                onClick={() =>
                                                    void save(
                                                        p,
                                                        dirs.filter(x => x !== d),
                                                    )
                                                }
                                            >
                                                {tr('extra.remove')}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="empty">{tr('extra.none')}</p>
                            )}
                            <div className="row">
                                <button
                                    data-testid="extra-add"
                                    disabled={dirs.length >= extraLimit}
                                    onClick={async () => {
                                        try {
                                            const d = await api.pickFolder();
                                            if (d) await save(p, [...dirs, d]);
                                        } catch (e) {
                                            setNote(n => ({ ...n, [p.id]: plain(e) }));
                                        }
                                    }}
                                >
                                    {tr('extra.add')}
                                </button>
                                {note[p.id] && <small role="alert">{note[p.id]}</small>}
                            </div>
                        </div>
                    );
                })}
            </div>
        </>
    );
}
