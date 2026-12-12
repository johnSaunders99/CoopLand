import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import {
    Store,
    defaults,
    backupOldData,
    dataMarker,
    oldBackup,
    backup13,
    dataVersion,
} from '../../src/main/store';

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

// 1.4 writes checkpoint options that 1.3 rejects: data that 1.3 marked is copied to backup-1.3 once.
test('first 1.4 start on 1.3 data copies settings and state to backup-1.3, once', () => {
    const root = folder();
    new Store(root);
    // As 1.3 left it: its marker has no data field.
    fs.writeFileSync(path.join(root, dataMarker), JSON.stringify({ since: '1.3.0' }));
    const settings = read(root, 'settings.json'),
        state = read(root, 'state.json');
    expect(backupOldData(root)).toBe(true);
    expect(read(root, backup13, 'settings.json')).toBe(settings);
    expect(read(root, backup13, 'state.json')).toBe(state);
    expect(fs.existsSync(path.join(root, oldBackup))).toBe(false);
    expect(JSON.parse(read(root, dataMarker))).toEqual({ since: '1.3.0', data: dataVersion });
    fs.writeFileSync(path.join(root, backup13, 'state.json'), 'kept');
    expect(backupOldData(root)).toBe(false);
    new Store(root);
    expect(read(root, backup13, 'state.json')).toBe('kept');
});

test('1.2 data opened by 1.4 goes to backup-1.2 only; a folder a newer version upgraded is left alone', () => {
    const old = folder();
    fs.writeFileSync(path.join(old, 'settings.json'), '{}');
    expect(backupOldData(old)).toBe(true);
    expect(read(old, oldBackup, 'settings.json')).toBe('{}');
    expect(fs.existsSync(path.join(old, backup13))).toBe(false);
    expect(JSON.parse(read(old, dataMarker)).data).toBe(dataVersion);
    const newer = folder();
    fs.writeFileSync(path.join(newer, 'settings.json'), '{}');
    fs.writeFileSync(path.join(newer, dataMarker), JSON.stringify({ since: '1.3.0', data: '9.0.0' }));
    expect(backupOldData(newer)).toBe(false);
    expect(fs.readdirSync(newer).sort()).toEqual([dataMarker, 'settings.json']);
    expect(JSON.parse(read(newer, dataMarker)).data).toBe('9.0.0');
    // An unreadable marker counts as 1.3's.
    const broken = folder();
    fs.writeFileSync(path.join(broken, 'settings.json'), '{}');
    fs.writeFileSync(path.join(broken, dataMarker), 'not json');
    expect(backupOldData(broken)).toBe(true);
    expect(read(broken, backup13, 'settings.json')).toBe('{}');
});
