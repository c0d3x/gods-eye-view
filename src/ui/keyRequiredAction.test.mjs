// KEY REQUIRED names the missing key and offers the way into Provider Settings.
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import {
  aggregateLayerLoading,
  createLoadingFeedbackState,
  presentLoadingFeedback,
  reduceLoadingFeedback,
} from '../loadingFeedback.js';
import { localizeLoadingPresentation } from './shellFeedback.js';
import { useProviderSettingsStore } from './stores/providerSettings.js';
import { useStatusStore } from './stores/status.js';
import SceneChromeView from './views/SceneChromeView.vue';

const firms = (fields) => ({
  id: 'firms',
  name: 'NASA FIRMS',
  requiresKeyId: 'firms',
  stats: { loading: false, keyRequired: true, error: 'KEY REQUIRED' },
  ...fields,
});

/** The banner after one layer went from `before` to `after`. */
function settled(before, after) {
  const first = aggregateLayerLoading([before]);
  let state = reduceLoadingFeedback(createLoadingFeedbackState(), first, 0);
  state = reduceLoadingFeedback(state, first, 200);
  const last = aggregateLayerLoading([after]);
  state = reduceLoadingFeedback(state, last, 400);
  return presentLoadingFeedback(state, last, 400);
}

const enabling = (fields) =>
  firms({ lifecycleState: 'enabling', stats: { loading: true }, ...fields });
const enabled = (fields) =>
  firms({ enabled: true, lifecycleState: 'enabled', ...fields });

test('a layer that only lacks its key names it from the key registry', () => {
  const view = settled(enabling(), enabled());
  assert.deepEqual(view, {
    state: 'key-required',
    label: 'KEY REQUIRED',
    detail: '',
    requiresKeyId: 'firms',
  });
  assert.match(localizeLoadingPresentation(view).detail, /FIRMS_MAP_KEY/);
});

test('a layer that does not say which key it needs gets no guess', () => {
  const view = settled(
    enabling({ requiresKeyId: undefined }),
    enabled({ requiresKeyId: undefined }),
  );
  assert.equal(view.label, 'KEY REQUIRED');
  assert.equal(view.requiresKeyId, null);
  assert.equal(localizeLoadingPresentation(view).detail, '');
});

test('turning off a keyless layer reports LIVE DATA OFF, not KEY REQUIRED', () => {
  const view = settled(
    firms({ enabled: true, lifecycleState: 'disabling' }),
    firms({ enabled: false, lifecycleState: 'disabled' }),
  );
  assert.equal(view.label, 'LIVE DATA OFF');
});

test('the banner has an ADD button only where Provider Settings exists', async (t) => {
  document.body.replaceChildren();
  const pinia = createPinia();
  const app = createApp(SceneChromeView).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const status = useStatusStore(pinia);
  const settings = useProviderSettingsStore(pinia);
  const button = () => document.getElementById('global-loading-action');
  const banner = localizeLoadingPresentation(settled(enabling(), enabled()));

  status.publishLoading({ ...banner, hidden: false });
  await nextTick();
  assert.match(
    document.getElementById('global-loading-detail').textContent,
    /FIRMS_MAP_KEY/,
  );
  assert.equal(button(), null, 'no Provider Settings, so nowhere to add it');

  let opened = 0;
  settings.publish({ ready: true });
  settings.connect({ open: () => (opened += 1) });
  await nextTick();
  button().click();
  assert.equal(opened, 1);

  // Once the banner moves on, the button goes with it.
  status.publishLoading({
    state: 'complete',
    label: 'LOAD COMPLETE',
    detail: '',
  });
  await nextTick();
  assert.equal(button(), null);
});
