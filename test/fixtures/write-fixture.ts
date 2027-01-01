import fs from 'node:fs';

// Windows may briefly lock a just-inspected fixture. Only retry setup writes;
// never retry the product action, a failed assertion or another I/O error.
export function writeFixture(file: string, text: string) {
    for (let n = 0; ; n++) {
        try {
            return fs.writeFileSync(file, text);
        } catch (error) {
            if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EBUSY' || n >= 10)
                throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        }
    }
}
