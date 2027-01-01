// Keep the Windows-only entry point for callers that explicitly requested that platform.
import { applyCliProxy } from './system-proxy';
export { parseWindowsProxy } from './system-proxy';

export function applyWindowsProxy(...args: Parameters<typeof applyCliProxy>) {
    if ((args[2] ?? process.platform) === 'win32') applyCliProxy(...args);
}
