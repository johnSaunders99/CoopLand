import type { DraftAttachmentSummary } from '../../shared/insights';
import { estimate } from '../../shared/types';
import { isMedia } from '../draft-attachments';
import type { DraftPart } from '../perf/drafts';

/**
 * Produces a strictly redacted summary (counts + character estimate only) of currently
 * staged composer attachments. Never retains file text, paths, quote bodies or image data.
 */
export function summarizeDraftParts(parts: readonly DraftPart[]): DraftAttachmentSummary {
    let textFiles = 0;
    let pathOnlyFiles = 0;
    let codeQuotes = 0;
    let images = 0;
    let estimated = 0;
    let hasEstimate = false;

    for (const part of parts) {
        if (isMedia(part)) {
            if (part.media.delivery === 'reference') {
                pathOnlyFiles++;
            } else {
                images++;
            }
            if (part.media.note?.trim()) {
                estimated += estimate(part.media.note);
                hasEstimate = true;
            }
            continue;
        }
        if ('image' in part) {
            images++;
            continue;
        }
        if ('file' in part) {
            if (part.file.text !== undefined) {
                textFiles++;
                estimated += estimate(part.file.text);
                hasEstimate = true;
            } else {
                pathOnlyFiles++;
            }
            continue;
        }
        if ('quote' in part) {
            codeQuotes++;
            estimated += estimate(part.quote.text) + estimate(part.quote.note);
            hasEstimate = true;
        }
    }

    return {
        textFiles,
        pathOnlyFiles,
        codeQuotes,
        images,
        estimatedTokens: hasEstimate ? estimated : null,
    };
}
