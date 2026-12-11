import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BACKDROP_SCENES,
  applyBackdropCommand,
  getEntryBackdropState,
  isBackdropScene,
  parseBackdropArg,
  pickRandomBackdropScene,
  resetEntryBackdropMemory,
} from '../src/lib/entryBackdrop';
import { EntryBackdropEngine } from '../src/lib/entryBackdropEngine';

function withMockStorage(fn: (stores: { session: Map<string, string>; local: Map<string, string> }) => void) {
  const session = new Map<string, string>();
  const local = new Map<string, string>();
  const prevSession = globalThis.sessionStorage;
  const prevLocal = globalThis.localStorage;
  const makeStore = (map: Map<string, string>) => ({
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key),
  });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: makeStore(session) });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: makeStore(local) });
  resetEntryBackdropMemory();
  try {
    fn({ session, local });
  } finally {
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: prevSession });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLocal });
    resetEntryBackdropMemory();
  }
}

test('parseBackdropArg accepts toggle, on, off, random, and all six scene names', () => {
  assert.equal(parseBackdropArg(''), 'toggle');
  assert.equal(parseBackdropArg('   '), 'toggle');
  assert.equal(parseBackdropArg('ON'), 'on');
  assert.equal(parseBackdropArg('off'), 'off');
  assert.equal(parseBackdropArg('Random'), 'random');
  for (const scene of BACKDROP_SCENES) {
    assert.equal(parseBackdropArg(scene), scene);
    assert.equal(parseBackdropArg(scene.toUpperCase()), scene);
    assert.equal(isBackdropScene(scene), true);
  }
  assert.equal(parseBackdropArg('matrix'), null);
  assert.equal(isBackdropScene('matrix'), false);
});

test('pickRandomBackdropScene avoids repeating the previous scene when given', () => {
  for (const avoid of BACKDROP_SCENES) {
    for (const r of [0, 0.25, 0.5, 0.75, 0.99]) {
      const picked = pickRandomBackdropScene(avoid, () => r);
      assert.notEqual(picked, avoid);
      assert.equal(isBackdropScene(picked), true);
    }
  }
});

test('backdrop state persists per browser session, obeys /backdrop commands, and never writes to app preferences', () => {
  withMockStorage(({ session, local }) => {
    const initial = getEntryBackdropState(() => 0);
    assert.equal(initial.enabled, true);
    assert.equal(initial.scene, 'fields');
    // Repeated reads within the same session return the exact same scene.
    assert.deepEqual(getEntryBackdropState(() => 0.9), initial);

    const pinned = applyBackdropCommand('cards');
    assert.equal(pinned?.state.enabled, true);
    assert.equal(pinned?.state.scene, 'cards');
    assert.equal(pinned?.message, 'backdrop: cards');

    const off = applyBackdropCommand('off');
    assert.equal(off?.state.enabled, false);
    assert.equal(off?.state.scene, 'cards');
    assert.equal(off?.message, 'backdrop: off');

    // Empty /backdrop toggles back on to the current scene.
    const toggledOn = applyBackdropCommand('');
    assert.equal(toggledOn?.state.enabled, true);
    assert.equal(toggledOn?.state.scene, 'cards');

    // /backdrop random switches to a different scene.
    const randomized = applyBackdropCommand('random', () => 0);
    assert.equal(randomized?.state.enabled, true);
    assert.notEqual(randomized?.state.scene, 'cards');
    assert.match(randomized?.message ?? '', /^backdrop: [a-z]+ \(random\)$/);

    assert.equal(applyBackdropCommand('nope'), null);

    // Stored in sessionStorage, never in stepthrough.app-prefs.v1
    assert.ok(session.has('stepthrough.entry-backdrop.v1'));
    assert.equal(local.has('stepthrough.app-prefs.v1'), false);
  });
});

test('all six ASCII scenes step and render pure 7-bit ASCII without throwing', () => {
  const drawn: string[] = [];
  const fakeCtx = {
    font: '',
    textBaseline: 'top',
    fillStyle: '',
    clearRect: () => undefined,
    fillRect: () => undefined,
    fillText: (text: string) => drawn.push(text),
  } as unknown as CanvasRenderingContext2D;

  for (const scene of BACKDROP_SCENES) {
    drawn.length = 0;
    const engine = new EntryBackdropEngine();
    engine.setViewport(1200, 760, 7.4);
    engine.setSafeZones(
      {
        content: { left: 380, top: 240, width: 440, height: 280 },
        corners: [
          { left: 24, top: 24, width: 110, height: 30 },
          { left: 1020, top: 700, width: 150, height: 28 },
        ],
      },
      true,
    );
    engine.handlePointerMove(120, 120, scene, 100);
    engine.handlePointerMove(185, 145, scene, 125);
    for (let i = 0; i < 6; i++) {
      engine.step(scene, 130 + i * 95);
    }
    engine.render(fakeCtx, scene, false);
    engine.render(fakeCtx, scene, true);
    assert.ok(drawn.length > 20, `${scene} should draw visible ASCII cells`);
    for (const token of drawn) {
      for (let i = 0; i < token.length; i++) {
        const code = token.charCodeAt(i);
        assert.ok(code >= 32 && code <= 126, `${scene} drew non-ASCII char ${JSON.stringify(token)}`);
      }
    }
  }
});

test('batched renderer keeps fillStyle switches tiny even on 1920x1080 viewports', () => {
  for (const scene of BACKDROP_SCENES) {
    let styleWrites = 0;
    let textCalls = 0;
    let currentStyle = '';
    const fakeCtx = {
      font: '',
      textBaseline: 'top',
      get fillStyle() {
        return currentStyle;
      },
      set fillStyle(val: string) {
        currentStyle = val;
        styleWrites++;
      },
      clearRect: () => undefined,
      fillRect: () => undefined,
      fillText: () => {
        textCalls++;
      },
    } as unknown as CanvasRenderingContext2D;

    const engine = new EntryBackdropEngine();
    engine.setViewport(1920, 1080, 7.4);
    engine.setSafeZones(
      {
        content: { left: 550, top: 300, width: 820, height: 420 },
        corners: [
          { left: 24, top: 24, width: 110, height: 30 },
          { left: 1700, top: 1010, width: 190, height: 28 },
        ],
      },
      true,
    );
    engine.handlePointerMove(160, 160, scene, 100);
    engine.handlePointerMove(320, 210, scene, 120);
    engine.step(scene, 195);
    styleWrites = 0;
    textCalls = 0;
    engine.render(fakeCtx, scene, false);

    assert.ok(textCalls > 50, `${scene} should render glyphs on 1080p`);
    assert.ok(styleWrites <= 96, `${scene} should batch fillStyle writes (got ${styleWrites} for ${textCalls} glyphs)`);
  }
});
