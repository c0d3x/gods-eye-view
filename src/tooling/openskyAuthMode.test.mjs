import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// The proxy's own auth modes are covered in liveProviders.test.mjs.
test('the launcher neither reads nor passes on an OpenSky username and password', async () => {
  const source = await readFile(
    new URL('../../scripts/dev-fresh.sh', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(source, /OPENSKY_(USERNAME|PASSWORD)/);
});

test('the launcher maps the retired modes to what the proxy does with them', async () => {
  const source = await readFile(
    new URL('../../scripts/dev-fresh.sh', import.meta.url),
    'utf8',
  );
  assert.match(source, /auto\) OPENSKY_AUTH_MODE="oauth" ;;/);
  assert.match(
    source,
    /basic\)\n\s+echo "warning: [^\n]*\n\s+OPENSKY_AUTH_MODE="anon"/,
  );
});
