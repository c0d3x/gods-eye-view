import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { localProviderPlugins } from '../server/providers/local.js';
import { militaryInstallationDiskPruner } from '../server/providers/military-installations/cache.js';
import { overpassDiskPruner } from '../server/providers/overpass/cache.js';
import { tomtomDiskPruner } from '../server/providers/traffic.js';

test('the per-query disk caches are limited, TomTom keeps its budget, and the janitor is installed', () => {
  const pruners = {
    overpass: overpassDiskPruner,
    militaryInstallations: militaryInstallationDiskPruner,
    tomtom: tomtomDiskPruner,
  };
  for (const [name, pruner] of Object.entries(pruners)) {
    assert.ok(
      pruner.directory.includes(`${path.sep}.gev-cache${path.sep}`),
      name,
    );
    assert.equal(typeof pruner.afterWrite, 'function', name);
    assert.equal(typeof pruner.runNow, 'function', name);
    assert.ok(pruner.maxAgeMs > 0 && pruner.maxBytes > 0, name);
  }
  assert.deepEqual(tomtomDiskPruner.keep, ['budget.json']);
  const names = localProviderPlugins().map((plugin) => plugin?.name);
  assert.ok(names.includes('gev-disk-cache-janitor'));
});
