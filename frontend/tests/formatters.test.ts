import assert from 'node:assert/strict';
import test from 'node:test';

import { lowerOutsideQuotes } from '../src/lib/formatters';

test('lowerOutsideQuotes lower-cases plain text and keeps text inside curly quotes unchanged', () => {
  assert.equal(lowerOutsideQuotes('Could not save the description.'), 'could not save the description.');
  assert.equal(
    lowerOutsideQuotes('Changed in another browser. Your text: “Keep THIS Exact Case!”'),
    'changed in another browser. your text: “Keep THIS Exact Case!”',
  );
  assert.equal(
    lowerOutsideQuotes('Renamed to “Post Type” elsewhere. Your text: “My Label”'),
    'renamed to “Post Type” elsewhere. your text: “My Label”',
  );
  assert.equal(
    lowerOutsideQuotes('Outer “Keep “Nested CAPS” Here” After'),
    'outer “Keep “Nested CAPS” Here” after',
  );
  assert.equal(
    lowerOutsideQuotes('Unclosed “Keep CAPS Here'),
    'unclosed “Keep CAPS Here',
  );
  assert.equal(lowerOutsideQuotes(''), '');
});
