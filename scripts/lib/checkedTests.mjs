/**
 * What this fork adds to the unit-test runner (scripts/run-unit-tests.mjs):
 * a deadline for every test, coverage, and a run that fails when a test file's
 * process stops before all of its tests have run.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Per-test deadline. A hung test fails here instead of holding the job.
 * Upstream's slowest, the detection goldens, takes 20 s on a laptop and over
 * a minute on CI's runners.
 */
export const UNIT_TEST_TIMEOUT_MS = 180_000;

/**
 * Flags every unit-test run passes: the per-test deadline. Not
 * --test-force-exit, which ends a test file's process as soon as Node
 * decides its tests are done; a file cut short reports only the tests it
 * reached, and passes.
 */
export function unitTestFlags({ timeoutMs = UNIT_TEST_TIMEOUT_MS } = {}) {
  return [`--test-timeout=${timeoutMs}`];
}

/** Where `--coverage` writes lcov.info. */
export const COVERAGE_DIRECTORY = 'coverage';

/** Flags that measure coverage, of the test files' own processes only. */
export const COVERAGE_FLAGS = Object.freeze([
  '--experimental-test-coverage',
  `--import=${new URL('./ownCoverageOnly.mjs', import.meta.url).href}`,
]);

/** The reporter that lists queued tests that never finished. */
export const UNFINISHED_TESTS_REPORTER = new URL(
  './unfinishedTestsReporter.mjs',
  import.meta.url,
).href;

/**
 * Reporters for one run: spec results on stdout, an lcov report when
 * measuring coverage, and the list of queued tests that never finished,
 * written to `summaryFile`.
 * @param {string} summaryFile
 */
export function reporterFlags(summaryFile, { coverage = false } = {}) {
  return [
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    ...(coverage
      ? [
          '--test-reporter=lcov',
          `--test-reporter-destination=${COVERAGE_DIRECTORY}/lcov.info`,
        ]
      : []),
    `--test-reporter=${UNFINISHED_TESTS_REPORTER}`,
    `--test-reporter-destination=${summaryFile}`,
  ];
}

/**
 * Split `--coverage`, the fork's own option, from upstream's.
 * @param {string[]} [argv]
 */
export function takeCoverageOption(argv = []) {
  const rest = argv.filter((arg) => arg !== '--coverage');
  if (argv.length - rest.length > 1)
    throw new Error('--coverage is given more than once');
  return { coverage: rest.length !== argv.length, rest };
}

/**
 * Runs node with the arguments `buildArgs(summaryFile)` returns, then fails
 * the run if any test was queued but never finished: Node counts a test file
 * whose process stopped early as passing, with only the tests it reached.
 * @param {(summaryFile: string) => string[]} buildArgs
 * @param {{stdio?: import('node:child_process').StdioOptions, env?: NodeJS.ProcessEnv, log?: (line: string) => void}} [options]
 * @returns {{ status: number, unfinished: { file: string, name: string }[] }}
 */
export function runCheckedTests(
  buildArgs,
  { stdio = 'inherit', env = process.env, log = console.error } = {},
) {
  const directory = mkdtempSync(path.join(tmpdir(), 'gev-unit-'));
  const summaryFile = path.join(directory, 'unfinished.json');
  try {
    const result = spawnSync(process.execPath, buildArgs(summaryFile), {
      cwd: process.cwd(),
      stdio,
      env,
    });
    if (result.error) throw result.error;
    const status = result.status ?? 1;
    // No report means the run itself broke off; its status says how.
    if (!existsSync(summaryFile))
      return { status: status || 1, unfinished: [] };
    const { unfinished } = JSON.parse(readFileSync(summaryFile, 'utf8'));
    if (unfinished.length === 0) return { status, unfinished };
    log(
      `[unit] ${unfinished.length} queued tests never finished; their file's process stopped early:`,
    );
    for (const { file, name } of unfinished.slice(0, 20)) {
      log(`  ${path.relative(process.cwd(), file || '')} :: ${name}`);
    }
    return { status: 1, unfinished };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Run `node --test` over the given arguments with the deadline, the checked
 * reporters and, when asked, coverage.
 * @param {string[]} args Node flags, `--test` and the files.
 * @returns {number} The exit status.
 */
export function runTestsChecked(args, { coverage = false } = {}) {
  if (coverage) mkdirSync(COVERAGE_DIRECTORY, { recursive: true });
  return runCheckedTests((summaryFile) => [
    ...unitTestFlags(),
    ...(coverage ? COVERAGE_FLAGS : []),
    ...reporterFlags(summaryFile, { coverage }),
    ...args,
  ]).status;
}
