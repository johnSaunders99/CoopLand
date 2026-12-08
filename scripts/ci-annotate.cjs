// CI only: node scripts/ci-annotate.cjs <vitest-json> <title>
// Prints each failed unit test as a GitHub annotation and one summary notice, so failures can be read from the
// public annotations without opening the job log.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const [file, title = 'unit'] = process.argv.slice(2);
// GitHub workflow-command escaping: message text escapes %, CR and LF; property values also escape : and ,.
const clean = s => String(s).replace(/\x1b\[[0-9;]*m/g, '').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const prop = s => clean(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
if (!file || !fs.existsSync(file)) {
  console.log(`::error title=${prop(title)}::No test report was written`);
  process.exit(1);
}
const report = JSON.parse(fs.readFileSync(file, 'utf8'));
let failed = 0;
for (const suite of report.testResults ?? []) {
  const rel = path.relative(process.cwd(), suite.name ?? '').split(path.sep).join('/');
  const tests = suite.assertionResults ?? [];
  if (suite.status === 'failed' && !tests.some(t => t.status === 'failed')) {
    failed++;
    console.log(`::error file=${prop(rel)},title=${prop(title)}::${clean((suite.message ?? 'Suite failed').split('\n').slice(0, 6).join('\n'))}`);
  }
  for (const t of tests.filter(t => t.status === 'failed')) {
    failed++;
    const message = (t.failureMessages ?? []).join('\n').split('\n').slice(0, 6).join('\n');
    console.log(`::error file=${prop(rel)},title=${prop(t.fullName ?? t.title)}::${clean(message)}`);
  }
}
console.log(`::notice title=${prop(title)}::${report.numPassedTests ?? 0} passed, ${report.numFailedTests ?? 0} failed, ${report.numPendingTests ?? 0} skipped`);
process.exitCode = failed || report.success === false ? 1 : 0;
