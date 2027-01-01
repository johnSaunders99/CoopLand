import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, Dialog } from 'electron';
import { expect, test, vi } from 'vitest';
import { imageMax } from '../../src/shared/attachments';
import { tr } from '../../src/shared/i18n';
import { actionPath, canOpenFile, canTrashFile } from '../../src/shared/project-view';
import { ProjectView } from '../../src/main/project-view';
import { projectFileActions } from '../../src/main/project-file-actions';
import { islandPng } from '../../src/main/island-png';
import type { Service } from '../../src/main/service';
import { tempDir } from '../fixtures/temp-dir';

function fixture() {
    const dir = fs.realpathSync.native(tempDir(path.resolve('.cache/test/file-actions-')));
    const project = { id: 'project', path: path.join(dir, 'project') };
    fs.mkdirSync(project.path);
    const file = path.join(project.path, 'notes & plans.txt');
    fs.writeFileSync(file, 'before');
    const service = {
        db: { state: { projects: [project] } },
        thread: () => ({ project: project.id }),
        checkpoints: { exclusive: new Set<string>() },
    } as unknown as Service;
    const win = { isDestroyed: () => false } as BrowserWindow;
    const showMessageBox = vi.fn(async () => ({ response: 0 }));
    const dialog = { showMessageBox } as unknown as Pick<Dialog, 'showMessageBox'>;
    const shell = {
        openPath: vi.fn(async (_file: string) => ''),
        showItemInFolder: vi.fn((_file: string) => {}),
        trashItem: vi.fn(async (_file: string) => {}),
    };
    const view = new ProjectView(service, projectFileActions(win, shell, dialog));
    return { dir, project, file, service, win, showMessageBox, dialog, shell, view };
}

test('only known document and image extensions can open; scripts and shortcuts are reveal-only', async () => {
    const { project, view, shell, file, showMessageBox } = fixture();
    for (const name of ['run.CmD', 'run.ps1', 'run.exe', 'photo.jpg.lnk', 'site.url']) {
        fs.writeFileSync(path.join(project.path, name), '');
        expect(canOpenFile(name)).toBe(false);
        expect(canTrashFile(name)).toBe(false);
        for (const action of ['open', 'openWith', 'trash'])
            await expect(view.action('t', name, action)).rejects.toThrow();
        await expect(view.action('t', name, 'reveal')).resolves.toBe(true);
    }
    expect(showMessageBox).not.toHaveBeenCalled();
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.trashItem).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).toHaveBeenCalledTimes(5);
    await expect(view.action('t', path.basename(file), 'open')).resolves.toBe(true);
    expect(shell.openPath).toHaveBeenCalledWith(file);
    shell.openPath.mockResolvedValueOnce('No application');
    await expect(view.action('t', path.basename(file), 'open')).rejects.toThrow();
    await expect(view.action('t', path.basename(file), 'other')).rejects.toThrow();
});

test('preview returns bounded image bytes with a basename, rejecting mislabeled files and non-images', async () => {
    const { project, view, shell } = fixture();
    const png = islandPng(16);
    fs.writeFileSync(path.join(project.path, 'sample.PNG'), png);
    expect(await view.image('t', 'sample.PNG')).toEqual({
        name: 'sample.PNG',
        mime: 'image/png',
        data: png.toString('base64'),
    });
    fs.writeFileSync(path.join(project.path, 'fake.png'), 'plain');
    fs.writeFileSync(path.join(project.path, 'fake.jpg'), png);
    fs.writeFileSync(path.join(project.path, 'big.png'), Buffer.concat([png, Buffer.alloc(imageMax)]));
    for (const name of ['fake.png', 'fake.jpg', 'big.png', 'notes & plans.txt', '../sample.PNG'])
        await expect(view.image('t', name)).rejects.toThrow();
    expect(shell.openPath).not.toHaveBeenCalled();
});

test('actions reject unsafe paths, hard links, intermediate junctions and a redirected project', async () => {
    const { dir, project, shell, view } = fixture();
    for (const name of [
        null,
        '',
        'a/../b',
        'C:/dir/a',
        '//share/a',
        '.git/config',
        'con',
        'a.txt:alt',
        'a.',
        'a ',
        'a\u202etxt',
    ]) {
        expect(actionPath(name)).toBeUndefined();
        await expect(view.action('t', name, 'reveal')).rejects.toThrow();
    }
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(outside);
    const img = path.join(outside, 'sample.png');
    fs.writeFileSync(img, islandPng(16));
    fs.linkSync(img, path.join(project.path, 'link.png'));
    const redirect = path.join(project.path, 'redirect');
    fs.symlinkSync(outside, redirect, 'junction');
    for (const name of ['link.png', 'redirect/sample.png', 'redirect']) {
        await expect(view.action('t', name, 'reveal')).rejects.toThrow();
        await expect(view.image('t', name)).rejects.toThrow();
    }
    project.path = redirect;
    await expect(view.action('t', 'sample.png', 'open')).rejects.toThrow();
    await expect(view.image('t', 'sample.png')).rejects.toThrow();
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
});

test('files.image rejects missing, oversized, forged, absolute and redirected sources independently of Markdown', async () => {
    const { project, view, shell } = fixture();
    const target = (name: string) => path.join(project.path, name);
    const png = islandPng(16);
    const large = Buffer.from(png);
    large.writeUInt32BE(16385, 16);
    fs.writeFileSync(target('wide.png'), large);
    fs.writeFileSync(target('page.png'), '<img src="file:///private.png">');
    fs.writeFileSync(target('big.webp'), Buffer.alloc(imageMax + 1));
    fs.mkdirSync(target('art'));
    fs.writeFileSync(target('art/圖 1.png'), png);
    fs.symlinkSync(target('art'), target('alias'), 'junction');
    expect(await view.image('t', 'art/圖 1.png')).toMatchObject({
        name: '圖 1.png',
        data: png.toString('base64'),
    });
    for (const bad of ['page.png', 'wide.png'])
        await expect(view.image('t', bad)).rejects.toThrow(tr('panel.badImage'));
    await expect(view.image('t', 'big.webp')).rejects.toThrow(tr('attach.tooLarge'));
    for (const bad of [
        'gone.png',
        'alias/圖 1.png',
        target('art/圖 1.png'),
        'file:///x.png',
        'https://example.invalid/x.png',
        'data:image/png;base64,x.png',
    ])
        await expect(view.image('t', bad)).rejects.toThrow(tr('fileAction.unavailable'));
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
    expect(shell.openPath).not.toHaveBeenCalled();
});

test('trash requires main-process confirmation and rechecks the file and workspace before acting', async () => {
    const { file, showMessageBox, shell, view, service, project } = fixture();
    const trash = () => view.action('t', path.basename(file), 'trash');
    expect(await trash()).toBe(false);
    expect(showMessageBox).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
            defaultId: 0,
            cancelId: 0,
            detail: file,
        }),
    );
    expect(shell.trashItem).not.toHaveBeenCalled();
    showMessageBox.mockImplementationOnce(async () => {
        fs.writeFileSync(file, 'changed while confirming');
        return { response: 1 };
    });
    await expect(trash()).rejects.toThrow();
    showMessageBox.mockImplementationOnce(async () => {
        service.checkpoints.exclusive.add(project.id);
        return { response: 1 };
    });
    await expect(trash()).rejects.toThrow();
    expect(shell.trashItem).not.toHaveBeenCalled();
    service.checkpoints.exclusive.clear();
    showMessageBox.mockResolvedValue({ response: 1 });
    shell.trashItem.mockRejectedValueOnce(Error('no recycle bin'));
    await expect(trash()).rejects.toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe('changed while confirming');
    expect(await trash()).toBe(true);
    expect(shell.trashItem).toHaveBeenLastCalledWith(file);
});

test('simulation never starts the system picker, opens or trashes the file', async () => {
    const { file, showMessageBox, shell, dialog, win, service } = fixture();
    const simulate = vi.fn();
    const view = new ProjectView(service, projectFileActions(win, shell, dialog, simulate));
    for (const action of ['open', 'openWith', 'reveal']) await view.action('t', path.basename(file), action);
    expect(simulate).toHaveBeenCalledTimes(3);
    expect(simulate).toHaveBeenCalledWith(file);
    expect(await view.action('t', path.basename(file), 'trash')).toBe(false);
    expect(showMessageBox).not.toHaveBeenCalled();
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
    expect(shell.trashItem).not.toHaveBeenCalled();
});
