import type { ModelList } from '../../shared/types';
import { tr } from '../../shared/i18n';

// Old catalogs omit modalities. Missing metadata is not a text-only declaration.
export function imageModalities(value: unknown): { images?: boolean } {
    return Array.isArray(value) && value.length && value.every(v => typeof v === 'string')
        ? { images: value.includes('image') }
        : {};
}

export function modelRefusesImages(rows: ModelList, model?: string) {
    return rows.find(row => (model ? row.model === model : row.default))?.images === false;
}

// A validation error may quote the rejected block. Do not keep its bytes in diagnostics.
export function imageDiagnostic(text: string) {
    return /image\/(?:png|jpeg|webp)/i.test(text) && /base64|["']data["']/i.test(text)
        ? tr('attach.unsupported')
        : text;
}
