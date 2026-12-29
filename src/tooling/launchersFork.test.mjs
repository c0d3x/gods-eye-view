// The fork's launcher behaviour: keys stay out of argument lists, the secure
// launcher, and the Keychain table. devCctv.test.mjs covers the rest.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { makeFixtureRoot } from './fixtureRoot.mjs';

const run = promisify(execFile);
const bashTest = process.platform === 'win32' ? test.skip : test;

async function launch(
  overrides = {},
  dotenv = '',
  script = 'dev-cctv.sh',
  keychain = {},
) {
  // Physical path: the launched process reports its cwd resolved, and macOS
  // reaches the temp directory through a symlink.
  const root = await makeFixtureRoot('gev-cctv-launch-');
  try {
    await fs.mkdir(path.join(root, 'scripts', 'lib'), { recursive: true });
    await fs.mkdir(path.join(root, 'bin'));
    await fs.mkdir(path.join(root, 'src', 'data'), { recursive: true });
    await fs.copyFile(
      new URL('../data/cctv.js', import.meta.url),
      path.join(root, 'src', 'data', 'cctv.js'),
    );
    for (const name of [
      'dev-cctv.sh',
      'dev-fresh.sh',
      'dev-secure.sh',
      'read-dotenv-value.mjs',
      'read-keychain-value.mjs',
      'lib/credentials.mjs',
    ]) {
      await fs.copyFile(
        new URL(`../../scripts/${name}`, import.meta.url),
        path.join(root, 'scripts', name),
      );
    }
    await fs.mkdir(path.join(root, 'src', 'standalone'), { recursive: true });
    const catalog = await fs.readFile(
      new URL('../standalone/catalog.js', import.meta.url),
      'utf8',
    );
    await fs.writeFile(
      path.join(root, 'src', 'standalone', 'catalog.js'),
      catalog,
    );
    await fs.mkdir(path.join(root, 'src', 'app'), { recursive: true });
    const assembly = await fs.readFile(
      new URL('../app/constructCatalog.js', import.meta.url),
      'utf8',
    );
    await fs.writeFile(
      path.join(root, 'src', 'app', 'constructCatalog.js'),
      assembly,
    );
    await fs.mkdir(path.join(root, 'node_modules'));
    await fs.symlink(
      fileURLToPath(new URL('.', import.meta.resolve('vite/package.json'))),
      path.join(root, 'node_modules', 'vite'),
      'dir',
    );
    await fs.writeFile(path.join(root, '.env'), dotenv);
    // Stub only external programs; both production launchers and dotenv parsing run.
    for (const command of ['security', 'pkill', 'lsof']) {
      await fs.writeFile(
        path.join(root, 'bin', command),
        '#!/bin/sh\nexit 1\n',
        { mode: 0o755 },
      );
    }
    // `security find-generic-password -s SERVICE -a ACCOUNT -w` answers from
    // `keychain`, keyed by SERVICE/ACCOUNT.
    const items = Object.entries(keychain).map(
      ([item, value]) => `  ${item}) printf '%s\\n' '${value}'; exit 0 ;;`,
    );
    if (items.length)
      await fs.writeFile(
        path.join(root, 'bin', 'security'),
        `#!/bin/sh\ncase "$3/$5" in\n${items.join('\n')}\nesac\nexit 44\n`,
        { mode: 0o755 },
      );
    // Record every call to `env`, then run the real one: a launcher that
    // passed keys to it as KEY=value arguments would show them to `ps`.
    const envCalls = path.join(root, 'env-calls.log');
    await fs.writeFile(
      path.join(root, 'bin', 'env'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${envCalls}'\nexec /usr/bin/env "$@"\n`,
      { mode: 0o755 },
    );
    await fs.writeFile(
      path.join(root, 'bin', 'pnpm'),
      `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(process.env.CCTV_TEST_CAPTURE, JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd() }));
`,
      { mode: 0o755 },
    );
    const capture = path.join(root, 'capture.json');
    const result = await run('bash', [path.join(root, 'scripts', script)], {
      cwd: os.tmpdir(),
      env: {
        PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
        CCTV_TEST_CAPTURE: capture,
        ...overrides,
      },
      timeout: 30_000,
    });
    const envArgs = await fs.readFile(envCalls, 'utf8').catch(() => '');
    return {
      ...JSON.parse(await fs.readFile(capture, 'utf8')),
      output: result.stdout + result.stderr,
      root,
      envArgs,
    };
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

bashTest(
  'the launcher hands keys to the dev server without putting them in an argument list',
  async () => {
    const result = await launch({
      OPENAI_API_KEY: 'fixture-argv-probe-voice',
      TOMTOM_API_KEY: 'fixture-argv-probe-traffic',
    });
    assert.equal(result.env.OPENAI_API_KEY, 'fixture-argv-probe-voice');
    assert.equal(result.env.TOMTOM_API_KEY, 'fixture-argv-probe-traffic');
    assert.doesNotMatch(result.envArgs, /fixture-argv-probe/);
    assert.doesNotMatch(JSON.stringify(result.args), /fixture-argv-probe/);
  },
);

bashTest(
  'the secure launcher pins the loopback address, whatever HOST says, and starts keyless',
  async () => {
    const result = await launch({ HOST: '0.0.0.0' }, '', 'dev-secure.sh');
    assert.deepEqual(result.args.slice(-5), [
      '--host',
      '127.0.0.1',
      '--port',
      '4173',
      '--force',
    ]);
    assert.equal(result.env.GOOGLE_MAPS_API_KEY, undefined);
    assert.match(result.output, /Local-only mode/);
    assert.doesNotMatch(result.output, /!! WARNING/);
  },
);

bashTest(
  'the secure launcher reads keys from .env like the normal launcher',
  async () => {
    const result = await launch(
      {},
      'OPENAI_API_KEY=fixture-secure-voice\nGOOGLE_MAPS_API_KEY=fixture-secure-maps\nMAPILLARY_CLIENT_TOKEN=fixture-secure-street\n',
      'dev-secure.sh',
    );
    assert.equal(result.env.OPENAI_API_KEY, 'fixture-secure-voice');
    assert.equal(result.env.GOOGLE_MAPS_API_KEY, 'fixture-secure-maps');
    assert.equal(result.env.MAPILLARY_CLIENT_TOKEN, 'fixture-secure-street');
    assert.equal(result.env.GEV_KEY_SETUP_EXTERNAL_KEYS, '');
    assert.doesNotMatch(result.output, /fixture-secure/);
  },
);

const keychainTest = process.platform === 'darwin' ? test : test.skip;

keychainTest(
  'the launcher reads a key missing from the environment and .env through the shared Keychain table',
  async () => {
    const result = await launch(
      { OPENAI_API_KEY: 'fixture-shell-voice' },
      '',
      'dev-cctv.sh',
      {
        'google-maps-api/default': 'fixture-keychain-maps',
        'mapillary/token': 'fixture-keychain-street',
        'openai-api/api-key': 'fixture-keychain-voice',
      },
    );
    assert.equal(result.env.GOOGLE_MAPS_API_KEY, 'fixture-keychain-maps');
    assert.equal(result.env.MAPILLARY_CLIENT_TOKEN, 'fixture-keychain-street');
    assert.equal(result.env.OPENAI_API_KEY, 'fixture-shell-voice');
    assert.match(result.output, /Google Maps key source: keychain/);
    assert.doesNotMatch(result.output, /fixture-/);
  },
);
