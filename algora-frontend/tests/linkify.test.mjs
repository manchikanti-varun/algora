// Run: node --test tests/linkify.test.mjs   (Node 22.18+ strips TypeScript types natively)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkParts } from '../src/lib/linkify.ts';
const links = (text) => linkParts(text).filter((part) => part.href).map((part) => [part.text, part.href]);
test('turns http, https and www addresses into links and keeps the surrounding text', () => {
  assert.deepEqual(linkParts('Read https://example.com/a?b=1 first'), [{ text: 'Read ' }, { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' }, { text: ' first' }]);
  assert.deepEqual(links('See www.geeksforgeeks.org/arrays and http://x.dev'), [['www.geeksforgeeks.org/arrays', 'https://www.geeksforgeeks.org/arrays'], ['http://x.dev', 'http://x.dev/']]);
});
test('leaves sentence punctuation out of the link but keeps balanced brackets', () => {
  assert.deepEqual(links('Notes: https://example.com/notes.'), [['https://example.com/notes', 'https://example.com/notes']]);
  assert.deepEqual(links('(see https://example.com/x), then'), [['https://example.com/x', 'https://example.com/x']]);
  assert.deepEqual(links('https://en.wikipedia.org/wiki/Tree_(graph_theory)!'), [['https://en.wikipedia.org/wiki/Tree_(graph_theory)', 'https://en.wikipedia.org/wiki/Tree_(graph_theory)']]);
});
test('never links other schemes, markup or text without an address', () => {
  for (const text of ['javascript:alert(1)', 'data:text/html,hi', '<a href="https://x.com">x</a> and "https://y.com"', 'Arrays and hashing', 'mailto:a@b.com', 'example.com']) {
    assert.ok(links(text).every(([, href]) => href.startsWith('https://') || href.startsWith('http://')), text);
  }
  assert.deepEqual(links('javascript:alert(1) data:text/html,hi example.com'), []);
  assert.equal(linkParts('').length, 0);
  assert.deepEqual(linkParts('Line one\nLine two'), [{ text: 'Line one\nLine two' }]);
});
