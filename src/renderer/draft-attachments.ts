import { tr } from '../shared/i18n';
import { splitLines } from '../shared/diff-lines';
import {
    imageMax,
    imageTotal,
    imageBytes,
    imageMime,
    maxImages,
    type ChatImage,
    type CodeQuote,
} from '../shared/attachments';
import type { FileText } from '../shared/project-view';
import type { DraftPart } from './perf/drafts';
import { imageBase64, mediaText, readOriginal, type MediaPart } from './media/source';

const textMax = 128 * 1024;
const invalidName = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
const binary =
    /\.(?:pdf|zip|7z|rar|tgz|gz|tar|exe|dll|docx?|xlsx?|pptx?|od[stp]|mp[34]|wav|avi|mov|woff2?|ttf|bmp|gif|avif|heic|ico|tiff?)$/i;
export const imagesIn = (parts: readonly DraftPart[]) => parts.flatMap(p => ('image' in p ? [p.image] : []));
export function checkBatch(parts: readonly DraftPart[], extra: { size: number }[], count = extra.length) {
    if (parts.filter(p => !('quote' in p)).length + count > 8) throw Error(tr('attach.fileLimit'));
    const existing = imagesIn(parts);
    if (extra.some(f => f.size > imageMax)) throw Error(tr('attach.tooLarge'));
    if (
        existing.length + extra.length > maxImages ||
        existing.reduce((n, p) => n + imageBytes(p), 0) + extra.reduce((n, f) => n + f.size, 0) > imageTotal
    )
        throw Error(tr('attach.limit'));
}

export async function imageFile(file: File): Promise<ChatImage> {
    if (file.size > imageMax) throw Error(tr('attach.tooLarge'));
    const mime = imageMime(new Uint8Array(await file.arrayBuffer()));
    if (!mime) throw Error(tr('panel.badImage'));
    try {
        const bitmap = await createImageBitmap(file);
        bitmap.close();
    } catch {
        throw Error(tr('panel.badImage'));
    }
    const data = await imageBase64(file);
    return { name: file.name || 'image', mime, data };
}

function filePart(name: string, size?: number, path?: string, text?: string, thread?: string): DraftPart {
    if (!name || invalidName.test(name) || (path && invalidName.test(path)))
        throw Error(tr('attach.unavailable'));
    if (
        binary.test(name) ||
        (size ?? 0) > textMax ||
        (text !== undefined && /[\x00-\x08\x0b\x0e-\x1f]/.test(text))
    )
        text = undefined;
    if (text === undefined && !path) throw Error(tr('attach.unavailable'));
    return { file: { name, size, path, text }, thread };
}

export function projectPart(thread: string, path: string, now: FileText) {
    if (now.link || now.missing) throw Error(tr('attach.unavailable'));
    return filePart(
        path,
        now.text === undefined ? now.tooBig : new TextEncoder().encode(now.text).length,
        path,
        now.text,
        thread,
    );
}
const imageCandidate = (f: File) =>
    /\.(?:png|jpe?g|webp)$/i.test(f.name) || /^image\/(?:png|jpeg|webp)$/i.test(f.type);
export async function fileParts(parts: readonly DraftPart[], files: File[]) {
    checkBatch(parts, files.filter(imageCandidate), files.length);
    return Promise.all(
        files.map(async (f): Promise<DraftPart> => {
            const path = window.coop.attachmentPath?.(f) || undefined;
            if (imageCandidate(f)) return { image: await imageFile(f), path };
            let text: string | undefined;
            if (f.size <= textMax && !binary.test(f.name)) {
                const bytes = await f.arrayBuffer();
                try {
                    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
                } catch {
                    /* Binary and legacy encodings: path only. */
                }
            }
            return filePart(f.name, f.size, path, text);
        }),
    );
}

function fenced(text: string) {
    const fence = '~'.repeat((text.match(/~+/g) ?? []).reduce((n, x) => Math.max(n, x.length + 1), 3));
    return [fence, text, fence].join('\n');
}
export function codeContext(q: CodeQuote) {
    return [
        q.path + ':' + q.start + '–' + q.end + (q.turn ? ' · ' + tr('files.atTurnEnd') : ''),
        fenced(q.text),
        q.note.trim(),
    ]
        .join('\n')
        .trimEnd();
}
export async function withContext(text: string, parts: readonly DraftPart[]) {
    const blocks: string[] = [];
    for (const p of parts) {
        if (isMedia(p)) {
            await readOriginal(p.media.source, p.media.version);
            blocks.push(fenced(mediaText(p.media)));
            continue;
        }
        if ('image' in p) continue;
        if ('file' in p) {
            const { path, name, text: content } = p.file;
            if (p.thread && path) {
                const live = await window.coop.projectView.read(p.thread, path);
                if (live.missing || live.link || (content !== undefined && live.text !== content))
                    throw Error(tr('panel.changed'));
            }
            if (content === undefined && !path) throw Error(tr('attach.unavailable'));
            blocks.push(
                content === undefined
                    ? tr('attach.reference') + '\n' + fenced(path!)
                    : name + '\n' + fenced(content),
            );
        } else {
            const q = p.quote;
            if (!q.turn) {
                const live = await window.coop.projectView.read(p.thread, q.path);
                const lines = live.text === undefined ? [] : splitLines(live.text);
                if (q.end > lines.length || lines.slice(q.start - 1, q.end).join('\n') !== q.text)
                    throw Error(tr('panel.changed'));
            }
            blocks.push(codeContext(q));
        }
    }
    if (!blocks.length) return text.trim() ? text : tr('attach.inspect');
    const result = [text, ...blocks].filter(Boolean).join('\n\n');
    if (result.length > 200000) throw Error(tr('thread.messageIsEmptyOrTooLong'));
    return result;
}
export function isMedia(part: DraftPart): part is MediaPart {
    return 'media' in part;
}
