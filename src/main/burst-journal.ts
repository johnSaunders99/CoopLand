import fs from 'node:fs';

// Reuse append handles across adjacent readline bursts, not the data. Every
// conversation row is still written before it is published.
// Only best-effort, already redacted CLI diagnostics are combined before writing.
export class BurstJournal {
    private handles = new Map<string, { fd: number; pass: number; identity?: fs.BigIntStats }>();
    private pass = 0;
    private expiry?: NodeJS.Timeout;
    private diagnostics = new Map<string, string>();
    private bytes = 0;
    private timer?: NodeJS.Immediate;
    private schedule() {
        this.timer ??= setImmediate(() => {
            this.timer = undefined;
            this.flushDiagnostics();
            this.pass++;
        });
    }
    private handle(file: string) {
        const entry = this.handles.get(file);
        if (entry) {
            if (entry.pass === this.pass) return entry.fd;
            // Don't keep appending to an unlinked or replaced file across passes.
            try {
                const current = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
                const opened = (entry.identity ??= fs.fstatSync(entry.fd, { bigint: true }));
                if (
                    current &&
                    opened.ino !== 0n &&
                    current.dev === opened.dev &&
                    current.ino === opened.ino
                ) {
                    entry.pass = this.pass;
                    return entry.fd;
                }
            } catch {
                // Metadata unavailable: fall back to the usual append by path.
            }
            this.handles.delete(file);
            fs.closeSync(entry.fd);
        }
        if (this.handles.size >= 32) this.closeHandles();
        const fd = fs.openSync(file, 'a');
        this.handles.set(file, { fd, pass: this.pass });
        // A fixed lifetime, not an idle debounce: continuous traffic cannot pin files.
        this.expiry ??= setTimeout(this.closeHandles, 96).unref();
        return fd;
    }
    event(file: string, line: string) {
        this.schedule();
        try {
            fs.appendFileSync(this.handle(file), line, 'utf8');
        } catch (error) {
            this.flush();
            throw error;
        }
    }
    diagnostic(file: string, line: string) {
        this.diagnostics.set(file, (this.diagnostics.get(file) ?? '') + line);
        this.bytes += Buffer.byteLength(line);
        this.schedule();
        if (this.bytes >= 128 * 1024) this.flushDiagnostics();
    }
    flushDiagnostics() {
        for (const [file, body] of this.diagnostics) {
            try {
                fs.appendFileSync(this.handle(file), body, 'utf8');
            } catch {
                // A missing diagnostic directory must not abort a conversation.
                this.closeHandles();
            }
        }
        this.diagnostics.clear();
        this.bytes = 0;
    }
    private closeHandles = () => {
        clearTimeout(this.expiry);
        this.expiry = undefined;
        for (const { fd } of this.handles.values()) {
            try {
                fs.closeSync(fd);
            } catch (err) {
                console.error(err);
            }
        }
        this.handles.clear();
    };
    flush = () => {
        clearImmediate(this.timer);
        this.timer = undefined;
        this.flushDiagnostics();
        this.closeHandles();
    };
}
