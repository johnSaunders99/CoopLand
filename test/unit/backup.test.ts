import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, defaults, backupOldData, dataMarker, oldBackup } from '../../src/main/store';

const base = path.resolve('.cache/test');
const folder = () => {
    fs.mkdirSync(base, { recursive: true });
    return tempDir(path.join(base, 'backup-'));
};
const read = (...p: string[]) => fs.readFileSync(path.join(...p), 'utf8');

test('first 1.3 start on old data copies settings and state before anything is written', () => {
    const root = folder();
    const { appearance: _, ...old } = defaults('zh-TW');
    const settings = JSON.stringify({ ...old, onboarded: true }, null, 2),
        state = JSON.stringify({ projects: [], threads: [], tasks: [] });
    fs.writeFileSync(path.join(root, 'settings.json'), settings);
    fs.writeFileSync(path.join(root, 'state.json'), state);
    new Store(root);
    expect(read(root, oldBackup, 'settings.json')).toBe(settings);
    expect(read(root, oldBackup, 'state.json')).toBe(state);
    // The store did migrate the live state (receipts added), the backup kept the old bytes.
    expect(read(root, 'state.json')).not.toBe(state);
    fs.writeFileSync(path.join(root, oldBackup, 'state.json'), 'kept');
    new Store(root);
    expect(read(root, oldBackup, 'state.json')).toBe('kept');
});

test('a fresh folder gets the marker and no backup', () => {
    const root = folder();
    new Store(root);
    expect(fs.existsSync(path.join(root, dataMarker))).toBe(true);
    expect(fs.existsSync(path.join(root, oldBackup))).toBe(false);
});

test('an existing backup folder is never overwritten', () => {
    const root = folder();
    fs.writeFileSync(path.join(root, 'settings.json'), '{}');
    fs.mkdirSync(path.join(root, oldBackup));
    fs.writeFileSync(path.join(root, oldBackup, 'settings.json'), 'mine');
    expect(backupOldData(root)).toBe(false);
    expect(read(root, oldBackup, 'settings.json')).toBe('mine');
    expect(fs.existsSync(path.join(root, dataMarker))).toBe(true);
});
