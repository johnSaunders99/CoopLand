import fs from 'node:fs';
import { pathFor, escapes } from './path-for';
import { tr } from '../shared/i18n';
const local = (p: string) => !!p && !/^[/\\]{2}/.test(p) && !p.includes('\0');
const deny = (): never => {
    throw Error(tr('flow.outside'));
};

// Apply to both the lexical paths (before probing) and the native resolved paths.
export function inside(root: string, file: string) {
    const path = pathFor(root);
    if (!local(root) || !local(file) || !path.isAbsolute(root) || !path.isAbsolute(file)) return false;
    return !escapes(path, path.relative(root, file));
}
export function revealTarget(root: string, raw: string) {
    if (
        typeof raw !== 'string' ||
        raw.length > 4096 ||
        !local(raw) ||
        /^[a-z]:(?![\\/])/i.test(raw) ||
        /(?:^|[\\/])[^\\/]*\.lnk(?:[\\/]|$)/i.test(raw)
    )
        return deny();
    const path = pathFor(root),
        full = path.resolve(root, raw);
    if (!inside(root, full)) return deny();
    const realRoot = fs.realpathSync.native(root);
    let candidate = full;
    while (inside(root, candidate)) {
        // Only ENOENT permits a fallback. Never walk past a dangling link or access error.
        try {
            fs.lstatSync(candidate);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || candidate === root) return deny();
            const parent = path.dirname(candidate);
            if (parent === candidate) return deny();
            candidate = parent;
            continue;
        }
        let resolved: string;
        try {
            resolved = fs.realpathSync.native(candidate);
        } catch {
            return deny();
        }
        if (!inside(realRoot, resolved) || (candidate !== full && !fs.statSync(resolved).isDirectory()))
            return deny();
        return { path: resolved, revealed: candidate === full ? ('file' as const) : ('parent' as const) };
    }
    return deny();
}
