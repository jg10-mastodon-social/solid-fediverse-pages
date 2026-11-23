import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseToml } from '../lib/toml.mjs';

test('tables, dotted keys and comments', () => {
  const parsed = parseToml(`
# top level
[instance]
name = "water-futures"     # trailing comment
content_repo = "jg10/example"
owner_webids = [
  "https://id.example/profile/1#me",
  "https://id.example/profile/2#me",
]
team = ""
a.b = 1
`);
  assert.equal(parsed.instance.name, 'water-futures');
  assert.equal(parsed.instance.content_repo, 'jg10/example');
  assert.deepEqual(parsed.instance.owner_webids, [
    'https://id.example/profile/1#me',
    'https://id.example/profile/2#me',
  ]);
  assert.equal(parsed.instance.team, '');
  assert.equal(parsed.instance.a.b, 1);
});

test('nested tables and booleans', () => {
  const parsed = parseToml(`
[idp]
subdomain = "wf-id"
base = "sites/idp"

[ldp]
subdomain = "wf-pod"
base = "sites/ldp"
`);
  assert.deepEqual(parsed.idp, { subdomain: 'wf-id', base: 'sites/idp' });
  assert.deepEqual(Object.keys(parsed), ['idp', 'ldp']);
});

test('literal strings, numbers, booleans, inline tables', () => {
  const parsed = parseToml(`
s = 'no \\n escapes here'
i = 42
f = 1.5
yes = true
inline = { a = 1, b = "two" }
empty = []
`);
  assert.equal(parsed.s, 'no \\n escapes here');
  assert.equal(parsed.i, 42);
  assert.equal(parsed.f, 1.5);
  assert.equal(parsed.yes, true);
  assert.deepEqual(parsed.inline, { a: 1, b: 'two' });
  assert.deepEqual(parsed.empty, []);
});

test('arrays of tables', () => {
  const parsed = parseToml(`
[[site]]
name = "one"
[[site]]
name = "two"
`);
  assert.deepEqual(parsed.site, [{ name: 'one' }, { name: 'two' }]);
});

test('hashes inside strings are not comments', () => {
  const parsed = parseToml('url = "https://id.example/profile/0000#me"\n');
  assert.equal(parsed.url, 'https://id.example/profile/0000#me');
});

test('rejects unsupported and malformed input with a line number', () => {
  assert.throws(() => parseToml('a = "unterminated\n'), /line 1/);
  assert.throws(() => parseToml('a = 1\na = 2\n'), /duplicate key/);
  assert.throws(() => parseToml('nonsense\n'), /line 1/);
});

test('the real topology parses', () => {
  const text = readFileSync(join(import.meta.dirname, '..', 'topology.toml'), 'utf8');
  const parsed = parseToml(text);
  assert.ok(parsed.instance.name);
  assert.ok(parsed.idp.subdomain);
  assert.ok(parsed.ldp.subdomain);
  assert.ok(parsed.ap.subdomain);
  assert.ok(parsed.hooks.subdomain);
});
