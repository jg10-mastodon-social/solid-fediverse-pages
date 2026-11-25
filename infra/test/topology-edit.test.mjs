import test from 'node:test';
import assert from 'node:assert/strict';
import { setTomlValue, serialise } from '../lib/topology-edit.mjs';

const source = `# leading comment
[instance]
# the name matters
name = "old"
content_repo = "a/b"
owner_webids = []

[idp]
subdomain = "x-id"
base = "sites/idp"
`;

test('replaces a string and keeps every comment', () => {
  const next = setTomlValue(source, 'instance', 'name', 'new');
  assert.match(next, /^# leading comment$/m);
  assert.match(next, /# the name matters/);
  assert.match(next, /^name = "new"$/m);
  assert.match(next, /^content_repo = "a\/b"$/m);
});

test('replaces an empty array with a multi-item array', () => {
  const next = setTomlValue(source, 'instance', 'owner_webids', ['https://id/#me', 'https://other/#me']);
  assert.match(next, /^owner_webids = \["https:\/\/id\/#me", "https:\/\/other\/#me"\]$/m);
});

test('replaces a multi-line array without swallowing the next table', () => {
  const multi = `[instance]
owner_webids = [
  "https://one/#me",
  "https://two/#me",
]
team = ""

[idp]
subdomain = "x"
`;
  const next = setTomlValue(multi, 'instance', 'owner_webids', ['https://three/#me']);
  assert.match(next, /^owner_webids = \["https:\/\/three\/#me"\]$/m);
  assert.match(next, /^team = ""$/m);
  assert.match(next, /^\[idp\]$/m);
  assert.doesNotMatch(next, /one\/#me/);
});

test('scopes the key to the named table', () => {
  const two = `[a]
name = "one"

[b]
name = "two"
`;
  const next = setTomlValue(two, 'b', 'name', 'changed');
  assert.match(next, /\[a\]\nname = "one"/);
  assert.match(next, /\[b\]\nname = "changed"/);
});

test('refuses keys and tables that are not there', () => {
  assert.throws(() => setTomlValue(source, 'instance', 'missing', 'x'), /no missing in \[instance\]/);
  assert.throws(() => setTomlValue(source, 'nope', 'name', 'x'), /no \[nope\] table/);
});

test('serialises the shapes the topology uses', () => {
  assert.equal(serialise('a"b'), '"a\\"b"');
  assert.equal(serialise(3), '3');
  assert.equal(serialise(true), 'true');
  assert.equal(serialise([]), '[]');
  assert.throws(() => serialise([1, 2]), /arrays of strings/);
});
