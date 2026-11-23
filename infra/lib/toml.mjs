// A deliberately small TOML reader.
//
// It supports exactly what infra/topology.toml uses: tables, arrays of tables,
// dotted keys, basic and literal strings, integers, floats, booleans, arrays
// and inline tables. It is not a general implementation — multi-line strings,
// date-times and unicode escapes beyond JSON's are rejected with a line number
// rather than silently mis-read.

class TomlError extends Error {
  constructor(message, line) {
    super(line ? `toml: line ${line}: ${message}` : `toml: ${message}`);
    this.name = 'TomlError';
  }
}

export function parseToml(source) {
  const root = {};
  let current = root;

  for (const { text, line } of logicalLines(source)) {
    const trimmed = text.trim();
    if (trimmed === '') continue;

    const arrayTable = trimmed.match(/^\[\[(.+)\]\]$/);
    if (arrayTable) {
      current = openArrayTable(root, splitDotted(arrayTable[1], line), line);
      continue;
    }

    const table = trimmed.match(/^\[(.+)\]$/);
    if (table) {
      current = openTable(root, splitDotted(table[1], line), line);
      continue;
    }

    const eq = indexAtDepth(trimmed, '=');
    if (eq < 0) throw new TomlError(`expected "key = value", got ${JSON.stringify(trimmed)}`, line);

    const keyPath = splitDotted(trimmed.slice(0, eq).trim(), line);
    const value = parseValue(trimmed.slice(eq + 1).trim(), line);
    assign(current, keyPath, value, line);
  }

  return root;
}

// --- lines ----------------------------------------------------------------

// Removes comments and joins continuation lines (inside brackets/braces) into
// one logical line, keeping the source line number of each.
function logicalLines(source) {
  const out = [];
  let buffer = '';
  let startLine = 1;
  let line = 1;
  let depth = 0;
  let quote = null;

  const push = () => {
    if (buffer.trim() !== '') out.push({ text: buffer, line: startLine });
    buffer = '';
  };

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];

    if (quote) {
      buffer += ch;
      if (quote === '"' && ch === '\\') {
        buffer += source[i + 1] ?? '';
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      if (ch === '\n') line += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (source.startsWith(ch.repeat(3), i)) {
        throw new TomlError('multi-line strings are not supported', line);
      }
      quote = ch;
      buffer += ch;
      continue;
    }

    if (ch === '#') {
      while (i < source.length && source[i] !== '\n') i += 1;
      i -= 1;
      continue;
    }

    if (ch === '[' || ch === '{') depth += 1;
    if (ch === ']' || ch === '}') depth -= 1;

    if (ch === '\n') {
      line += 1;
      if (depth > 0) {
        buffer += ' ';
        continue;
      }
      push();
      startLine = line;
      continue;
    }

    if (buffer === '' && ch !== ' ' && ch !== '\t') startLine = line;
    buffer += ch;
  }

  push();
  return out;
}

function splitDotted(path, line) {
  const parts = splitAtDepth(path, '.');
  if (parts.some((p) => p.trim() === '')) throw new TomlError(`empty key in ${JSON.stringify(path)}`, line);
  return parts.map((p) => p.trim());
}

function assign(target, keyPath, value, line) {
  let node = target;
  for (const key of keyPath.slice(0, -1)) {
    if (node[key] === undefined) node[key] = {};
    node = node[key];
    if (Array.isArray(node)) node = node[node.length - 1];
    if (typeof node !== 'object' || node === null) throw new TomlError(`key ${key} is not a table`, line);
  }
  const last = keyPath[keyPath.length - 1];
  if (node[last] !== undefined) throw new TomlError(`duplicate key ${JSON.stringify(keyPath.join('.'))}`, line);
  node[last] = value;
}

function openTable(root, keyPath, line) {
  let node = root;
  for (const key of keyPath) {
    if (node[key] === undefined) node[key] = {};
    node = node[key];
    if (Array.isArray(node)) node = node[node.length - 1];
    if (typeof node !== 'object' || node === null) throw new TomlError(`key ${key} is not a table`, line);
  }
  return node;
}

function openArrayTable(root, keyPath, line) {
  const parent = openTable(root, keyPath.slice(0, -1), line);
  const last = keyPath[keyPath.length - 1];
  if (parent[last] === undefined) parent[last] = [];
  if (!Array.isArray(parent[last])) throw new TomlError(`${last} is not an array of tables`, line);
  const table = {};
  parent[last].push(table);
  return table;
}

// --- values ---------------------------------------------------------------

function parseValue(raw, line) {
  if (raw === '') throw new TomlError('missing value', line);

  if (raw.startsWith('"')) {
    const end = endOfString(raw, 0, line);
    if (end !== raw.length - 1) throw new TomlError(`trailing text after string: ${raw}`, line);
    try {
      return JSON.parse(raw);
    } catch {
      throw new TomlError(`bad string literal: ${raw}`, line);
    }
  }

  if (raw.startsWith("'")) {
    const end = raw.indexOf("'", 1);
    if (end !== raw.length - 1) throw new TomlError(`bad literal string: ${raw}`, line);
    return raw.slice(1, -1);
  }

  if (raw === 'true') return true;
  if (raw === 'false') return false;

  if (raw.startsWith('[')) {
    if (!raw.endsWith(']')) throw new TomlError(`unterminated array: ${raw}`, line);
    const inner = raw.slice(1, -1).trim();
    if (inner === '') return [];
    return splitAtDepth(inner, ',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map((part) => parseValue(part, line));
  }

  if (raw.startsWith('{')) {
    if (!raw.endsWith('}')) throw new TomlError(`unterminated inline table: ${raw}`, line);
    const inner = raw.slice(1, -1).trim();
    const table = {};
    if (inner === '') return table;
    for (const part of splitAtDepth(inner, ',')) {
      const entry = part.trim();
      if (entry === '') continue;
      const eq = indexAtDepth(entry, '=');
      if (eq < 0) throw new TomlError(`bad inline table entry: ${entry}`, line);
      const key = entry.slice(0, eq).trim();
      assign(table, splitDotted(key, line), parseValue(entry.slice(eq + 1).trim(), line), line);
    }
    return table;
  }

  if (/^[+-]?\d+$/.test(raw)) return Number.parseInt(raw, 10);
  if (/^[+-]?(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?$/.test(raw)) return Number.parseFloat(raw);

  throw new TomlError(`unsupported value: ${raw}`, line);
}

function endOfString(raw, start, line) {
  for (let i = start + 1; i < raw.length; i += 1) {
    if (raw[i] === '\\') {
      i += 1;
      continue;
    }
    if (raw[i] === '"') return i;
  }
  throw new TomlError(`unterminated string: ${raw}`, line);
}

// Splits on a separator that appears outside strings and nested brackets.
function splitAtDepth(text, separator) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }

  parts.push(text.slice(start));
  return parts;
}

function indexAtDepth(text, needle) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
    else if (ch === needle && depth === 0) return i;
  }
  return -1;
}
