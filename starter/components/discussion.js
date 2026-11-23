// <sfp-discussion actor="…" outbox="…"> renders the ActivityPub collection
// behind a page: notes addressed to the page's actor, newest first.
//
// It is deliberately small and defensive. ActivityPub documents vary in shape —
// `first` may be a URI or an inline page, items may be embedded objects or
// references — so it resolves both and gives up quietly, leaving a link to the
// actor rather than an error. Note content is inserted as text, never HTML: it
// arrives from other servers.

const AS = 'https://www.w3.org/ns/activitystreams';
const MAX_NOTES = 25;

function asArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function isNote(node) {
  return node && typeof node === 'object' && asArray(node.type).includes('Note');
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { accept: 'application/activity+json, application/ld+json;profile="https://www.w3.org/ns/activitystreams"' },
  });
  if (!response.ok) throw new Error(`${url} → ${response.status}`);
  return response.json();
}

// Walks `first`, then `next`, collecting notes until the limit. Bounded on both
// pages and requests so a broken or hostile collection cannot spin the page.
async function collectNotes(outboxUrl, limit = MAX_NOTES) {
  const notes = [];
  const seen = new Set();
  let page = await fetchJson(outboxUrl);
  let requests = 0;

  while (page && requests < 5 && notes.length < limit) {
    let current = page;

    if (typeof current.first === 'string') {
      current = await fetchJson(current.first);
      requests += 1;
    } else if (current.first) {
      current = current.first;
    }

    for (const item of [...asArray(current.orderedItems), ...asArray(current.items)]) {
      if (notes.length >= limit) break;
      const candidate = typeof item === 'string' ? null : item.object ?? item;
      if (isNote(candidate)) {
        notes.push(candidate);
      } else if (typeof item === 'string' && !seen.has(item)) {
        seen.add(item);
        try {
          const fetched = await fetchJson(item);
          requests += 1;
          if (isNote(fetched)) notes.push(fetched);
        } catch {
          // A note we cannot read is skipped, not fatal.
        }
      }
    }

    const next = current.next;
    if (!next || notes.length >= limit) break;
    page = typeof next === 'string' ? await fetchJson(next) : next;
    requests += 1;
  }

  return notes;
}

function textOf(note) {
  const raw = note.content ?? note.summary ?? '';
  return String(raw)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function authorOf(note) {
  const author = note.attributedTo;
  const uri = typeof author === 'string' ? author : author?.id ?? author?.url ?? '';
  try {
    return new URL(uri).host;
  } catch {
    return 'someone';
  }
}

export class SfpDiscussion extends HTMLElement {
  async connectedCallback() {
    if (this.dataset.ready === 'true') return;
    this.dataset.ready = 'true';

    const actor = this.getAttribute('actor');
    const outbox = this.getAttribute('outbox');
    if (!outbox) {
      this.hidden = true;
      return;
    }

    this.innerHTML = '<h2>Open discussion</h2><p class="sfp-muted">Loading replies…</p>';

    let notes;
    try {
      notes = await collectNotes(outbox);
    } catch (error) {
      this.renderUnavailable(actor, error);
      return;
    }

    if (notes.length === 0) {
      this.renderEmpty(actor);
    } else {
      this.renderNotes(notes, actor);
    }
  }

  renderNotes(notes, actor) {
    const heading = document.createElement('h2');
    heading.textContent = `Open discussion (${notes.length})`;

    const list = document.createElement('ol');
    list.className = 'sfp-notes';
    for (const note of notes) {
      const item = document.createElement('li');

      const meta = document.createElement('p');
      meta.className = 'sfp-note-meta';
      const published = note.published ? new Date(note.published) : null;
      meta.textContent = [
        authorOf(note),
        published && !Number.isNaN(published.valueOf()) ? published.toISOString().slice(0, 10) : '',
      ]
        .filter(Boolean)
        .join(' · ');

      const body = document.createElement('p');
      body.className = 'sfp-note-body';
      body.textContent = textOf(note);

      item.append(meta, body);
      if (typeof note.url === 'string') {
        const link = document.createElement('a');
        link.href = note.url;
        link.rel = 'noopener';
        link.textContent = 'permalink';
        item.append(link);
      }
      list.append(item);
    }

    this.replaceChildren(heading, list);
    this.append(this.contribute(actor));
  }

  renderEmpty(actor) {
    const heading = document.createElement('h2');
    heading.textContent = 'Open discussion';
    const empty = document.createElement('p');
    empty.className = 'sfp-muted';
    empty.textContent = 'No replies yet.';
    this.replaceChildren(heading, empty, this.contribute(actor));
  }

  renderUnavailable(actor, error) {
    console.warn('sfp-discussion:', error);
    const heading = document.createElement('h2');
    heading.textContent = 'Open discussion';
    const note = document.createElement('p');
    note.className = 'sfp-muted';
    note.textContent = 'Replies could not be loaded right now.';
    this.replaceChildren(heading, note, this.contribute(actor));
  }

  contribute(actor) {
    const paragraph = document.createElement('p');
    paragraph.className = 'sfp-contribute';
    if (actor) {
      const link = document.createElement('a');
      link.href = actor;
      link.rel = 'noopener';
      link.textContent = 'Follow this page in the fediverse';
      paragraph.append(link);
      paragraph.append(
        document.createTextNode(
          ' — search for its address in Mastodon, then reply there; replies appear here.',
        ),
      );
    } else {
      paragraph.textContent = 'This page has no fediverse actor yet.';
    }
    return paragraph;
  }
}

customElements.define('sfp-discussion', SfpDiscussion);
