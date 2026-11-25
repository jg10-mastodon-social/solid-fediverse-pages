// Edits values inside a TOML document without disturbing its comments.
//
// The topology is a document people read, so rewriting it wholesale from a
// parser would throw away every explanation in it. This replaces the value of
// one key inside one table and leaves everything else byte-identical.
//
// Only what the topology uses is supported: strings, numbers, booleans, arrays
// of strings, and the single-line or bracketed multi-line forms those take.

function serialise(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every((item) => typeof item === 'string')) {
      return `[${value.map((item) => JSON.stringify(item)).join(', ')}]`;
    }
    throw new Error('only arrays of strings are supported');
  }
  throw new Error(`cannot serialise ${typeof value}`);
}

function sectionRange(lines, section) {
  const header = `[${section}]`;
  const start = lines.findIndex((line) => line.trim() === header);
  if (start < 0) throw new Error(`no [${section}] table`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\s*\[/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { start, end };
}

export function setTomlValue(source, section, key, value) {
  const lines = source.split('\n');
  const { start, end } = sectionRange(lines, section);
  const keyPattern = new RegExp(`^(\\s*)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`);

  for (let i = start + 1; i < end; i += 1) {
    const match = lines[i].match(keyPattern);
    if (!match) continue;

    let lastLine = i;
    // A bracketed value may span lines; swallow until brackets balance.
    let depth = countBrackets(lines[i].slice(match[0].length));
    while (depth > 0 && lastLine + 1 < end) {
      lastLine += 1;
      depth += countBrackets(lines[lastLine]);
    }

    lines.splice(i, lastLine - i + 1, `${match[1]}${key} = ${serialise(value)}`);
    return lines.join('\n');
  }

  throw new Error(`no ${key} in [${section}]`);
}

function countBrackets(text) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
  }
  return depth;
}

export { serialise };
