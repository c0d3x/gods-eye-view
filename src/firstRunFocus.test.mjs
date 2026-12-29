// Focus leaves the first-run card before the card is hidden: Chrome refuses
// aria-hidden on a subtree that holds focus, and a screen reader can be left on
// content that is gone.
import './testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { createApp, nextTick, watch } from 'vue';
import { initFirstRunExperience } from './firstRunExperience.js';
import { useFirstRunStore } from './ui/stores/firstRun.js';
import WelcomeView from './ui/views/WelcomeView.vue';

const storage = () => ({
  getItem: () => null,
  setItem() {},
  removeItem() {},
});

/** The revealed launcher; `closedOn()` is what had focus as it began to close. */
async function reveal(t) {
  document.body.replaceChildren();
  document.body.className = '';
  const opener = document.body.appendChild(document.createElement('button'));
  const surface = document.body.appendChild(document.createElement('button'));
  opener.focus();
  const frames = [];
  t.mock.method(globalThis, 'requestAnimationFrame', (callback) =>
    frames.push(callback),
  );
  const pinia = createPinia();
  const store = useFirstRunStore(pinia);
  const app = createApp(WelcomeView).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  const launcher = initFirstRunExperience({
    styleManager: {},
    dataManager: { setEnabled: async () => true },
    documentRef: document,
    storage: storage(),
    sessionStorageRef: storage(),
    location: { search: '' },
    store,
  });
  let closedOn = null;
  watch(
    () => store.launcher?.closing,
    (closing) => {
      if (closing) closedOn = document.activeElement;
    },
    { flush: 'sync' },
  );
  t.after(() => {
    launcher.destroy();
    app.unmount();
    document.body.className = '';
  });
  await nextTick();
  for (const frame of frames.splice(0)) frame();
  await nextTick();
  const root = document.getElementById('first-run-launcher');
  assert.ok(root.contains(document.activeElement), 'the card has focus');
  return { launcher, opener, surface, root, closedOn: () => closedOn };
}

test('closing the card gives focus back before it is hidden', async (t) => {
  const { launcher, opener, root, closedOn } = await reveal(t);
  launcher.dismiss();
  assert.ok(closedOn() === opener);
  await nextTick();
  assert.equal(root.getAttribute('aria-hidden'), 'true');
  assert.equal(root.inert || root.hasAttribute('inert'), true);
});

test('yielding drops focus out of the card and never pulls it back', async (t) => {
  const { opener, root, closedOn } = await reveal(t);
  document.body.classList.add('cockpit-mode');
  await new Promise((resolve) => setTimeout(resolve));
  assert.ok(closedOn(), 'the card yielded');
  assert.equal(root.contains(closedOn()), false);
  assert.notEqual(closedOn(), opener);
});

test('a surface that already took focus keeps it', async (t) => {
  const { surface, closedOn } = await reveal(t);
  surface.focus();
  document.body.classList.add('cockpit-mode');
  await new Promise((resolve) => setTimeout(resolve));
  assert.ok(closedOn() === surface);
  assert.ok(document.activeElement === surface);
});
