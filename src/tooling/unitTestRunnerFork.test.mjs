// What this fork adds to the unit-test runner (scripts/lib/checkedTests.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  COVERAGE_FLAGS,
  reporterFlags,
  runCheckedTests,
  takeCoverageOption,
  UNIT_TEST_TIMEOUT_MS,
  unitTestFlags,
} from '../../scripts/lib/checkedTests.mjs';
import unfinishedTestsReporter from '../../scripts/lib/unfinishedTestsReporter.mjs';

/** A nested `node --test` that inherits NODE_TEST_CONTEXT skips running files. */
function nestedTestEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

test('every run gives each test a deadline, and never forces an early exit', () => {
  assert.deepEqual(unitTestFlags(), [`--test-timeout=${UNIT_TEST_TIMEOUT_MS}`]);
  assert.deepEqual(unitTestFlags({ timeoutMs: 500 }), ['--test-timeout=500']);
  // --test-force-exit can end a file's process before all of its queued
  // tests have run, and Node then counts the file as passing.
  for (const file of ['run-unit-tests.mjs', 'lib/checkedTests.mjs']) {
    const source = readFileSync(
      new URL(`../../scripts/${file}`, import.meta.url),
      'utf8',
    );
    assert.doesNotMatch(source, /'--test-force-exit'/, file);
  }
});

test('the unfinished-tests reporter lists queued tests that never passed or failed', async () => {
  const file = '/repo/src/a.test.mjs';
  const events = [
    {
      type: 'test:enqueue',
      data: { file, name: 'src/a.test.mjs', nesting: 0 },
    },
    { type: 'test:enqueue', data: { file, name: 'one', nesting: 0 } },
    { type: 'test:enqueue', data: { file, name: 'twin', nesting: 0 } },
    { type: 'test:enqueue', data: { file, name: 'twin', nesting: 0 } },
    { type: 'test:pass', data: { file, name: 'one', nesting: 0 } },
    { type: 'test:fail', data: { file, name: 'twin', nesting: 0 } },
    {
      type: 'test:complete',
      data: { file, name: 'src/a.test.mjs', nesting: 0 },
    },
  ];
  async function* source() {
    yield* events;
  }
  let output = '';
  for await (const chunk of unfinishedTestsReporter(source())) output += chunk;
  assert.deepEqual(JSON.parse(output), {
    unfinished: [{ file, name: 'twin' }],
  });
});

test('a test file whose process stops early fails the run instead of dropping tests', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'gev-early-exit-'));
  try {
    const file = path.join(directory, 'early-exit.test.mjs');
    writeFileSync(
      file,
      [
        "import { test } from 'node:test';",
        "test('one', () => {});",
        "test('two', () => {});",
        "test('three stops the process', () => { setImmediate(() => process.exit(0)); });",
        "test('four', async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });",
        "test('five', () => {});",
        '',
      ].join('\n'),
    );
    const { status, unfinished } = runCheckedTests(
      (summaryFile) => [
        '--test',
        ...unitTestFlags(),
        ...reporterFlags(summaryFile),
        file,
      ],
      { stdio: 'pipe', env: nestedTestEnv(), log: () => {} },
    );
    assert.equal(status, 1);
    assert.deepEqual(unfinished.map(({ name }) => name).sort(), [
      'five',
      'four',
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a hung test fails at its deadline', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'gev-hung-test-'));
  try {
    const file = path.join(directory, 'hung.test.mjs');
    writeFileSync(
      file,
      [
        "import { test } from 'node:test';",
        "test('never settles in time', () => new Promise((resolve) => setTimeout(resolve, 3_000)));",
        "test('runs after it', () => {});",
        '',
      ].join('\n'),
    );
    const started = Date.now();
    const result = spawnSync(
      process.execPath,
      ['--test', ...unitTestFlags({ timeoutMs: 500 }), file],
      {
        encoding: 'utf8',
        env: nestedTestEnv(),
        timeout: 30_000,
      },
    );
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.signal, null, 'the run ended on its own');
    assert.equal(result.status, 1, output);
    assert.match(output, /test timed out after 500ms/);
    assert.ok(
      Date.now() - started < 15_000,
      'it failed at the deadline, not at the guard',
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a coverage run measures the test file, and nothing it starts', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'gev-coverage-'));
  try {
    writeFileSync(
      path.join(directory, 'covered.mjs'),
      'export const covered = () => 1;\n',
    );
    const file = path.join(directory, 'spawns.test.mjs');
    writeFileSync(
      file,
      [
        "import assert from 'node:assert/strict';",
        "import { spawnSync } from 'node:child_process';",
        "import { test } from 'node:test';",
        "import { covered } from './covered.mjs';",
        "const show = 'process.stdout.write(String(process.env.NODE_V8_COVERAGE))';",
        "test('a child does not record', () => {",
        '  covered();',
        '  for (const env of [undefined, { ...process.env }]) {',
        "    const child = spawnSync(process.execPath, ['-e', show], { encoding: 'utf8', env });",
        "    assert.equal(child.stdout, 'undefined');",
        '  }',
        '});',
        '',
      ].join('\n'),
    );
    const env = nestedTestEnv();
    delete env.NODE_V8_COVERAGE;
    const result = spawnSync(
      process.execPath,
      [...COVERAGE_FLAGS, '--test', '--test-reporter=lcov', file],
      { cwd: directory, encoding: 'utf8', env, timeout: 30_000 },
    );
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.status, 0, output);
    assert.match(result.stdout, /SF:.*covered\.mjs/, 'the file is measured');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the Windows job runs the DACL test, with the same deadline', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/ci.yml', import.meta.url),
    'utf8',
  );
  const job = workflow.slice(workflow.indexOf('\n  windows-onboarding:'));
  const command = /run: (node --test [^\n]+)/.exec(job)?.[1];
  assert.ok(command, 'the Windows job runs node --test');
  const args = command.split(/\s+/);
  for (const flag of unitTestFlags())
    assert.ok(args.includes(flag), `${flag} is passed`);
  assert.equal(
    args.includes('--test-force-exit'),
    false,
    'force-exit can drop tests',
  );
  assert.ok(
    args.includes('server/standalone/keySetupHardening.test.mjs'),
    'the real DACL check only runs on Windows',
  );
  const root = fileURLToPath(new URL('../..', import.meta.url));
  for (const file of args.filter((arg) => arg.endsWith('.test.mjs'))) {
    assert.ok(existsSync(path.join(root, file)), `${file} exists`);
  }
});

test("--coverage is the fork's own option, beside upstream's", () => {
  assert.deepEqual(takeCoverageOption(['--shard', '1/4']), {
    coverage: false,
    rest: ['--shard', '1/4'],
  });
  assert.deepEqual(takeCoverageOption(['--coverage', '--shard', '1/4']), {
    coverage: true,
    rest: ['--shard', '1/4'],
  });
  assert.throws(() => takeCoverageOption(['--coverage', '--coverage']));
  assert.ok(
    reporterFlags('s.json', { coverage: true }).includes(
      '--test-reporter-destination=coverage/lcov.info',
    ),
  );
  assert.equal(reporterFlags('s.json').includes('--test-reporter=lcov'), false);
});
