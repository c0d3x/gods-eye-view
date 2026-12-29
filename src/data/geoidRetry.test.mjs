import assert from 'node:assert/strict';
import test from 'node:test';

test('a failed grid load is not cached: the next caller tries again', async (t) => {
  const fs = process.getBuiltinModule('node:fs');
  // Its own copy of the module, so no other load is in it.
  const geoid = await import('./geoid.js?retry-after-failure');
  const reads = [
    [fs, 'readFileSync'],
    [fs.promises, 'readFile'],
  ].map(([owner, name]) =>
    t.mock.method(owner, name, () => new Uint8Array(10)),
  );
  await assert.rejects(geoid.ensureGeoidReady(), /not gzip \(10 bytes\)/);
  assert.throws(() => geoid.geoidHeight(0, 0));
  for (const read of reads) read.mock.restore();
  await geoid.ensureGeoidReady();
  assert.ok(Math.abs(geoid.geoidHeight(0, 0) - 17.16) < 0.01);
});
