import { fileMax, type FileText } from '../shared/project-view';
// Bytes to what the read-only project view shows: no NUL in the first 8000 bytes (git's own binary test), UTF-8,
// without a byte order mark. Line endings stay as they are; the view splits on CRLF and LF alike.
export function textOf(bytes: Buffer, max = fileMax): FileText {
    if (bytes.length > max) return { tooBig: bytes.length };
    if (bytes.subarray(0, 8000).includes(0)) return { binary: true };
    return { text: bytes.toString('utf8').replace(/^﻿/, '') };
}
