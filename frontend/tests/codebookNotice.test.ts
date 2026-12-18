import assert from 'node:assert/strict';
import test from 'node:test';

import {
  codebookNoticeAnswered,
  keepCodebookNoticeAnswered,
  keepSecondSchemeNoticeAnswered,
  resetCodebookNoticeMemory,
  secondSchemeNoticeAnswered,
} from '../src/lib/codebookNotice';

function withSession(storage: unknown, fn: () => void) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage });
  resetCodebookNoticeMemory();
  try {
    fn();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    resetCodebookNoticeMemory();
  }
}

test('the codebook question is answered per project, and stays answered after a reload', () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
  };
  withSession(storage, () => {
    assert.equal(codebookNoticeAnswered('a'), false);
    keepCodebookNoticeAnswered('a');
    keepCodebookNoticeAnswered('a');
    assert.equal(codebookNoticeAnswered('a'), true);
    assert.equal(codebookNoticeAnswered('b'), false);
    resetCodebookNoticeMemory(); // the page reloads
    assert.equal(codebookNoticeAnswered('a'), true);
    keepCodebookNoticeAnswered('b');
    assert.deepEqual([...kept.values()].map((value) => JSON.parse(value)), [['a', 'b']]);
  });
});

test('without session storage, or with something odd in it, the answer still counts for this page', () => {
  const refuses = () => {
    throw new Error('blocked');
  };
  for (const storage of [{ getItem: refuses, setItem: refuses }, { getItem: () => '{"a":1}', setItem: () => undefined }, { getItem: () => 'no json', setItem: refuses }]) {
    withSession(storage, () => {
      assert.equal(codebookNoticeAnswered('a'), false);
      keepCodebookNoticeAnswered('a');
      assert.equal(codebookNoticeAnswered('a'), true);
    });
  }
});

test('the question about a second coding scheme is kept apart from the one about a first codebook', () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
  };
  withSession(storage, () => {
    keepCodebookNoticeAnswered('a');
    assert.equal(secondSchemeNoticeAnswered('a'), false);
    keepSecondSchemeNoticeAnswered('b');
    assert.equal(secondSchemeNoticeAnswered('b'), true);
    assert.equal(codebookNoticeAnswered('b'), false);
    resetCodebookNoticeMemory(); // the page reloads
    assert.equal(secondSchemeNoticeAnswered('b'), true);
    assert.equal(kept.size, 2);
  });
});
