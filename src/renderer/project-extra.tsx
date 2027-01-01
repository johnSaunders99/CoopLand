import React, { useEffect, useRef, useState } from 'react';
import { tr } from '../shared/i18n';
import { extraLimit } from '../shared/extra';
import type { Api, Project } from '../shared/types';

const plain = (e: unknown) =>
    String(e).replace(/^Error: Error invoking remote method '[^']+': (?:Error: )?/, '');

// The sidebar shortcut edits just the selected project, using the same live state as Settings.
export function ProjectExtrasDialog({
    api,
    project,
    close,
}: {
    api: Api;
    project: Project;
    close: () => void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    return (
        <dialog
            ref={ref}
            className="m4dialog project-extras-dialog"
            aria-label={tr('extra.title')}
            onClose={close}
        >
            <ProjectExtras api={api} projects={[project]} />
            <button className="primary" onClick={() => ref.current?.close()}>
                {tr('chat.close')}
            </button>
        </dialog>
    );
}

// Extra folder changes are saved right away, independently from other preferences.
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
                            <small className="path" title={p.path}>
                                {p.path}
                            </small>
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
