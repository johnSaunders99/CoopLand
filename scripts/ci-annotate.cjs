// CI only: node scripts/ci-annotate.cjs <vitest-or-playwright-json> <title> [step outcome] [step output]
// Prints failed tests as GitHub annotations and one summary notice, so failures can be read from the public
// annotations without opening the job log.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const [file, title = 'unit', outcome = '', log = ''] = process.argv.slice(2);
// GitHub workflow-command escaping: message text escapes %, CR and LF; property values also escape : and ,.
const clean = s =>
    String(s)
        .replace(/\x1b\[[0-9;]*m/g, '')
        .replace(/%/g, '%25')
        .replace(/\r/g, '%0D')
        .replace(/\n/g, '%0A');
const prop = s => clean(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
// The test step exited non-zero although no test failed, for example on an unhandled error after the tests. The
// public annotations are all there is without signing in, so show the end of the step's output and fail like the
// release workflow would.
function unexplained() {
    if (outcome !== 'failure') return false;
    const lines =
        log && fs.existsSync(log)
            ? fs
                  .readFileSync(log, 'utf8')
                  .replace(/\x1b\[[0-9;]*m/g, '')
                  .split(/\r?\n/)
                  .filter(l => l.trim())
            : [];
    const at = lines.findIndex(l => /unhandled|uncaught/i.test(l));
    const tail = (at >= 0 ? lines.slice(at, at + 60) : lines.slice(-60)).join('\n');
    console.log(
        `::error title=${prop(title + ' exited with an error but no test failed')}::${clean(tail.slice(-20000) || 'No output was kept')}`,
    );
    return true;
}
if (!file || !fs.existsSync(file)) {
    console.log(`::error title=${prop(title)}::No test report was written`);
    process.exit(1);
}
const report = JSON.parse(fs.readFileSync(file, 'utf8'));
if (report.suites && report.stats) {
    // Playwright: GitHub keeps only 10 error annotations per step, so all failures go into one.
    const failures = [];
    const walk = (suite, trail) => {
        for (const spec of suite.specs ?? [])
            for (const t of spec.tests ?? [])
                if (t.status === 'unexpected') {
                    const r = t.results?.[t.results.length - 1] ?? {};
                    const name = [...trail, spec.title].filter(Boolean).join(' › ');
                    failures.push(
                        `${spec.file}:${spec.line} › ${name}\n${String(r.error?.message ?? r.status)
                            .split('\n')
                            .slice(0, 8)
                            .join('\n')}`,
                    );
                }
        for (const child of suite.suites ?? []) walk(child, [...trail, child.title]);
    };
    for (const suite of report.suites) walk(suite, []);
    const runner = (report.errors ?? []).map(e =>
        String(e.message ?? e)
            .split('\n')
            .slice(0, 6)
            .join('\n'),
    );
    if (failures.length)
        console.log(
            `::error title=${prop(title + ' failures')}::${clean(failures.join('\n\n').slice(0, 60000))}`,
        );
    if (runner.length)
        console.log(
            `::error title=${prop(title + ' runner errors')}::${clean(runner.join('\n\n').slice(0, 20000))}`,
        );
    const st = report.stats;
    console.log(
        `::notice title=${prop(title)}::${st.expected ?? 0} passed, ${st.unexpected ?? 0} failed, ${st.flaky ?? 0} flaky, ${st.skipped ?? 0} skipped`,
    );
    process.exit(failures.length || runner.length || unexplained() ? 1 : 0);
}
let failed = 0;
for (const suite of report.testResults ?? []) {
    const rel = path
        .relative(process.cwd(), suite.name ?? '')
        .split(path.sep)
        .join('/');
    const tests = suite.assertionResults ?? [];
    if (suite.status === 'failed' && !tests.some(t => t.status === 'failed')) {
        failed++;
        console.log(
            `::error file=${prop(rel)},title=${prop(title)}::${clean((suite.message ?? 'Suite failed').split('\n').slice(0, 6).join('\n'))}`,
        );
    }
    for (const t of tests.filter(t => t.status === 'failed')) {
        failed++;
        const message = (t.failureMessages ?? []).join('\n').split('\n').slice(0, 6).join('\n');
        console.log(`::error file=${prop(rel)},title=${prop(t.fullName ?? t.title)}::${clean(message)}`);
    }
}
console.log(
    `::notice title=${prop(title)}::${report.numPassedTests ?? 0} passed, ${report.numFailedTests ?? 0} failed, ${report.numPendingTests ?? 0} skipped`,
);
process.exitCode = failed || report.success === false || unexplained() ? 1 : 0;
