// Pinned from the 1.4 originals (Flash and small DeepSeek) and the 1.5 art handoff.
// Each image stores 16 measurements: opaque pixels, four bounds, edge pixels, sole runs (-1 for V1).
// Pair rows compare the V2 rig at pitch 42: actors, minimum gap, mirrored A/B gap, B row and length.
import { createHash } from 'node:crypto';
import { integration } from './cast-150.json';
export const oldArt = (key: string) => key === 'deepseek' || key === 'deepseek_s';
export const core = integration.filter(row => row.group === 'core');
export const entries = () =>
    integration.flatMap(row => row.images.flatMap(({ name }) => [name + '.png', name + '.json'])).sort();
export const digest = (bytes: Buffer, json = false) =>
    createHash('sha256')
        .update(json ? bytes.toString().replace(/\r\n/g, '\n') : bytes)
        .digest('hex');
export function verifySheet(name: string, bytes: Buffer) {
    const file = integration
        .flatMap(row => row.images)
        .find(image => name === image.name + '.png' || name === image.name + '.json');
    if (!file) throw Error('Unexpected file: ' + name);
    const json = name.endsWith('.json');
    if (digest(bytes, json) !== (json ? file.json : file.png)) throw Error('Unexpected content: ' + name);
}
