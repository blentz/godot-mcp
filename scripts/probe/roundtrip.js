// P3 probe: can a naive section/key parser round-trip Godot .tscn/.tres byte-exactly?
// Model: file = ordered list of blocks. Block = optional heading line "[type k=v ...]"
// followed by "key = value" lines (values may span multiple lines for arrays/dicts).
const fs = require('fs');
const path = require('path');

function parse(text) {
  const lines = text.split('\n');
  const blocks = [];
  let cur = { heading: null, entries: [], trailing: [] };
  let pendingKey = null;
  let depth = 0;

  const bracketDelta = (s) => {
    let d = 0, inStr = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') inStr = !inStr;
      if (inStr) continue;
      if (c === '(' || c === '[' || c === '{') d++;
      if (c === ')' || c === ']' || c === '}') d--;
    }
    return d;
  };

  for (const line of lines) {
    if (pendingKey !== null) {
      pendingKey.value += '\n' + line;
      depth += bracketDelta(line);
      if (depth <= 0) { pendingKey = null; depth = 0; }
      continue;
    }
    const headMatch = /^\[([a-z_]+)(\s.*)?\]$/.exec(line);
    if (headMatch) {
      blocks.push(cur);
      cur = { heading: line, entries: [], trailing: [] };
      continue;
    }
    const kvMatch = /^([A-Za-z_][A-Za-z0-9_/.:]*)\s=\s(.*)$/.exec(line);
    if (kvMatch) {
      const e = { key: kvMatch[1], value: kvMatch[2] };
      cur.entries.push(e);
      depth = bracketDelta(kvMatch[2]);
      if (depth > 0) pendingKey = e;
      continue;
    }
    cur.trailing.push(line);
  }
  blocks.push(cur);
  return blocks.filter((b, i) => i > 0 || b.heading !== null || b.entries.length || b.trailing.length);
}

function serialize(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.heading !== null) out.push(b.heading);
    for (const e of b.entries) out.push(`${e.key} = ${e.value}`);
    for (const t of b.trailing) out.push(t);
  }
  return out.join('\n');
}

const targets = process.argv.slice(2);
let files = [];
for (const t of targets) {
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) { if (!f.name.startsWith('.')) walk(p); }
      else if (/\.(tscn|tres|godot)$/.test(f.name)) files.push(p);
    }
  };
  fs.statSync(t).isDirectory() ? walk(t) : files.push(t);
}

let pass = 0, fail = 0;
const failures = [];
for (const f of files) {
  const orig = fs.readFileSync(f, 'utf8');
  const round = serialize(parse(orig));
  if (round === orig) { pass++; }
  else {
    fail++;
    const a = orig.split('\n'), b = round.split('\n');
    let first = -1;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] !== b[i]) { first = i; break; }
    }
    failures.push({ file: path.basename(f), line: first + 1, orig: JSON.stringify(a[first]), got: JSON.stringify(b[first]) });
  }
}
console.log(`P3 ROUND-TRIP: ${pass} byte-identical / ${files.length} files`);
for (const x of failures.slice(0, 8)) console.log(`  FAIL ${x.file}:${x.line}\n    orig=${x.orig}\n    got =${x.got}`);
