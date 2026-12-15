import assert from 'node:assert/strict';
import test from 'node:test';

import { commandAsker, moveAtOnce, movesAtOnce, scrollMotion, setCommandAsker } from '../src/lib/commandRun';
import { changeWithTransition } from '../src/lib/viewTransition';

function withClock(start: number, run: (advance: (ms: number) => void) => void) {
  let now = start;
  const originalNow = Date.now;
  Date.now = () => now;
  try {
    run((ms) => {
      now += ms;
    });
  } finally {
    moveAtOnce(0);
    Date.now = originalNow;
  }
}

function withWindow(reducedMotion: boolean, run: () => void) {
  const hadWindow = 'window' in globalThis;
  const previousWindow = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      matchMedia: (query: string) => ({
        matches: reducedMotion && query === '(prefers-reduced-motion: reduce)',
      }),
    },
  });
  try {
    run();
  } finally {
    if (hadWindow) Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    else delete (globalThis as { window?: unknown }).window;
  }
}

test('commandAsker stores, invokes, and clears the active in-bar asker', async () => {
  assert.equal(commandAsker(), null);
  const seen: string[] = [];
  const asker = async (request: { message: string }) => {
    seen.push(request.message);
    return true;
  };
  setCommandAsker(asker);
  try {
    assert.equal(commandAsker(), asker);
    const answer = await commandAsker()?.({ message: 'delete run 2?' });
    assert.equal(answer, true);
    assert.deepEqual(seen, ['delete run 2?']);
  } finally {
    setCommandAsker(null);
  }
  assert.equal(commandAsker(), null);
});

test('moveAtOnce enables instant motion for 600 ms by default and expires cleanly', () => {
  withClock(10_000, (advance) => {
    assert.equal(movesAtOnce(), false);
    assert.equal(scrollMotion(), 'smooth');

    moveAtOnce();
    assert.equal(movesAtOnce(), true);
    assert.equal(scrollMotion(), 'instant');

    advance(599);
    assert.equal(movesAtOnce(), true);
    assert.equal(scrollMotion(), 'instant');

    advance(1);
    assert.equal(movesAtOnce(), false);
    assert.equal(scrollMotion(), 'smooth');
  });
});

test('moveAtOnce respects custom durations without shortening an active window', () => {
  withClock(20_000, (advance) => {
    moveAtOnce(1000);
    advance(200);
    moveAtOnce(100);
    advance(500);
    assert.equal(movesAtOnce(), true);
    advance(300);
    assert.equal(movesAtOnce(), false);

    moveAtOnce(500);
    assert.equal(movesAtOnce(), true);
    moveAtOnce(0);
    assert.equal(movesAtOnce(), false);
  });
});

test('movesAtOnce and scrollMotion honour prefers-reduced-motion', () => {
  withWindow(true, () => {
    assert.equal(movesAtOnce(), true);
    assert.equal(scrollMotion(), 'instant');
  });
  withWindow(false, () => {
    assert.equal(movesAtOnce(), false);
    assert.equal(scrollMotion(), 'smooth');
  });
});

test('changeWithTransition runs the update at once while moveAtOnce is active', () => {
  const hadDocument = 'document' in globalThis;
  const previousDocument = (globalThis as { document?: unknown }).document;
  let transitionsStarted = 0;
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      startViewTransition: (cb: () => void) => {
        transitionsStarted += 1;
        cb();
        return { finished: Promise.resolve() };
      },
    },
  });
  try {
    withWindow(false, () => {
      withClock(30_000, (advance) => {
        let updates = 0;
        moveAtOnce(600);
        changeWithTransition(() => {
          updates += 1;
        });
        assert.equal(updates, 1);
        assert.equal(transitionsStarted, 0);

        advance(600);
        assert.equal(movesAtOnce(), false);
      });
    });
  } finally {
    if (hadDocument) Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
    else delete (globalThis as { document?: unknown }).document;
  }
});
