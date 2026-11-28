import test from 'node:test';
import assert from 'node:assert/strict';
import { closing } from '../lib/closing.mjs';

const urls = {
  idp: 'https://wf-id.netlify.app',
  ldp: 'https://wf-pod.netlify.app',
  ap: 'https://wf-social.netlify.app',
  hooks: 'https://wf-hooks.netlify.app',
};

test('the closing message leads with the site', () => {
  const lines = closing({ instance: 'water-futures', urls, statePath: '/x/state/water-futures.json' });
  const text = lines.join('\n');
  assert.equal(lines[1], 'water-futures is live.');
  assert.equal(lines[3].trim(), `${urls.ldp}/`);
  assert.match(text, /^ {4}pages {2,}https:\/\/wf-pod\.netlify\.app\/ {2,}HTML and Turtle/m);
  assert.match(text, /identity/);
  assert.match(text, /webhooks/);
  assert.match(text, /\/x\/state\/water-futures\.json/);
});

test('the URLs line up so the block reads as a list', () => {
  const lines = closing({ instance: 'wf', urls, statePath: '/s.json' });
  const rows = lines.filter((line) => /^ {4}(pages|identity|actors|webhooks) /.test(line));
  assert.equal(rows.length, 4);
  const columns = rows.map((row) => row.indexOf(row.match(/https:\/\/\S+/)[0]));
  assert.equal(new Set(columns).size, 1, 'every URL starts in the same column');
});

test('a known WebID is named, with the command that tests that identity', () => {
  const lines = closing({
    instance: 'wf',
    urls,
    statePath: '/s.json',
    signInAs: 'https://pod.example/profile/card#me',
  }).join('\n');
  assert.match(lines, /your WebID is https:\/\/pod\.example\/profile\/card#me/);
  assert.match(lines, /node infra\/e2e\.mjs --as 'https:\/\/pod\.example\/profile\/card#me'/);
});
