import { pathFor } from './path-for';
import type { Preview, PreviewFile } from '../shared/flow';
type Mark = PreviewFile['lines'][number]['t'];
// Work only from protocol data, including for paths which no longer exist.
export function preview(tool: string, input: any, cwd: string): Preview | undefined {
    if (!input || typeof input !== 'object') return;
    const result: Preview = { files: [] };
    let total = 0;
    const path = pathFor(cwd);
    const label = (p: string) =>
        cwd
            ? path
                  .relative(cwd, path.resolve(cwd, tool === 'acp' ? p.replace(/^\/(?=[A-Za-z]:\/)/, '') : p))
                  .replace(/\\/g, '/')
            : p;
    function file(
        p: unknown,
        kind: PreviewFile['kind'],
        parts: [Mark | 'hunk', unknown][],
        note?: PreviewFile['note'],
        move?: string,
    ) {
        if (typeof p !== 'string' || !p) return;
        const f: PreviewFile = {
            path: label(p),
            kind,
            lines: [],
            ...(note ? { note } : {}),
            ...(typeof move === 'string' && move ? { movePath: label(move) } : {}),
        };
        const header = Buffer.byteLength(f.path) + Buffer.byteLength(f.movePath ?? '') + 1;
        if (total + header > 65536) {
            result.truncated = true;
            return;
        }
        total += header;
        result.files.push(f);
        if (parts.some(([, v]) => typeof v === 'string' && v.includes('\0'))) {
            f.note = 'binary';
            return;
        }
        let bytes = 0;
        for (const [type, value] of parts) {
            if (typeof value !== 'string') continue;
            for (let pos = 0; pos < value.length || (type === '@' && pos === 0);) {
                const lf = value.indexOf('\n', pos),
                    end = lf < 0 ? value.length : lf;
                let start = pos,
                    t: Mark;
                if (type === 'hunk') {
                    const c = value[pos];
                    t = c === '+' || c === '-' || c === '@' ? c : ' ';
                    if ('+-@ '.includes(c)) start++;
                } else t = type;
                const stop = end > start && value[end - 1] === '\r' ? end - 1 : end;
                let s = value.slice(start, Math.min(stop, start + 500));
                if (stop - start > 500) {
                    f.truncated = true;
                    if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1);
                }
                const cost = Buffer.byteLength(s) + 2;
                if (total + cost > 65536 || bytes + cost > 32768 || f.lines.length >= 400) {
                    f.truncated = true;
                    if (total + cost > 65536) result.truncated = true;
                    return;
                }
                f.lines.push({ t, s });
                total += cost;
                bytes += cost;
                pos = end + 1;
            }
        }
    }
    if (tool === 'Write' && typeof input.content === 'string')
        file(input?.file_path, 'write', [['+', input.content]]);
    else if (tool === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string')
        file(
            input?.file_path,
            'update',
            [
                ['-', input.old_string],
                ['+', input.new_string],
            ],
            input.replace_all ? 'replaceAll' : undefined,
        );
    else if (tool === 'MultiEdit' && Array.isArray(input?.edits)) {
        const parts: [Mark, unknown][] = [];
        for (const e of input.edits) {
            if (parts.length) parts.push(['@', '']);
            parts.push(['-', e?.old_string], ['+', e?.new_string]);
        }
        file(
            input.file_path,
            'update',
            parts,
            input.edits.some((e: any) => e?.replace_all) ? 'replaceAll' : undefined,
        );
    } else if (tool === 'NotebookEdit' && typeof input.new_source === 'string')
        file(input?.notebook_path, 'update', [['+', input.new_source]], 'notebook');
    else if (tool === 'fileChange' && Array.isArray(input?.changes)) {
        for (const c of input.changes) {
            if (result.truncated) break;
            const k = c?.kind?.type;
            if (['add', 'delete', 'update'].includes(k))
                file(
                    c.path,
                    c.kind.move_path ? 'move' : k,
                    [[k === 'add' ? '+' : k === 'delete' ? '-' : 'hunk', c.diff]],
                    undefined,
                    c.kind.move_path,
                );
        }
    } else if (tool === 'acp' && Array.isArray(input?.content)) {
        for (const c of input.content) {
            if (result.truncated) break;
            if (c?.type === 'diff')
                file(c.path, typeof c.oldText === 'string' ? 'update' : 'add', [
                    ['-', c.oldText],
                    ['+', c.newText],
                ]);
        }
    }
    return result.files.length || result.truncated ? result : undefined;
}
