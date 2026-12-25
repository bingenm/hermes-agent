#!/usr/bin/env node
// Build a review table of NEW eu.ts keys since HEAD: key path | EN source | EU translation.
// NEW = keys present in working-tree eu.ts but absent in HEAD's eu.ts (git show HEAD).
const ts = require('typescript');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const HEAD_EU = '/tmp/head-eu.ts';
fs.writeFileSync(HEAD_EU, execSync('git show HEAD:apps/desktop/src/i18n/eu.ts', { cwd: path.join(__dirname, '..') }));
const EN = fs.readFileSync(path.join(__dirname, '..', 'src/i18n/en.ts'), 'utf8');
const EU = fs.readFileSync(path.join(__dirname, '..', 'src/i18n/eu.ts'), 'utf8');
const HEAD = fs.readFileSync(HEAD_EU, 'utf8');

function collect(source) {
  const keys = new Set();
  const sf = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  function walk(node, prefix) {
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
      const p = prefix ? `${prefix}.${node.name.text}` : node.name.text;
      keys.add(p);
      walk(node.initializer, p);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      keys.add(prefix ? `${prefix}.${node.name.text}` : node.name.text);
    } else if (ts.isObjectLiteralExpression(node)) {
      node.properties.forEach(pr => walk(pr, prefix));
    } else if (ts.isSpreadAssignment(node)) {
      // cannot resolve spreads — skip (en.ts uses them only at top level)
    } else {
      ts.forEachChild(node, c => walk(c, prefix));
    }
  }
  walk(sf, '');
  return keys;
}

// Collect only STRING-valued leaves with their EN text (functions marked [FN]).
function leaves(source) {
  const out = new Map();
  const sf = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  function walk(node, prefix) {
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
      const p = prefix ? `${prefix}.${node.name.text}` : node.name.text;
      const init = node.initializer;
      if (ts.isStringLiteralLike(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
        out.set(p, init.text);
      } else if (ts.isObjectLiteralExpression(init)) {
        init.properties.forEach(pr => walk(pr, p));
      } else if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
        const t = init.getText(sf).replace(/\s+/g, ' ').slice(0, 200);
        out.set(p, `[FN] ${t}`);
      } else if (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init)) {
        out.set(p, '[REF]');
      } else if (ts.isTemplateExpression(init)) {
        out.set(p, '[TPL]');
      }
    } else if (ts.isShorthandPropertyAssignment(node)) {
      out.set(prefix ? `${prefix}.${node.name.text}` : node.name.text, '[SHORT]');
    } else {
      ts.forEachChild(node, c => walk(c, prefix));
    }
  }
  walk(sf, '');
  return out;
}

const euKeys = collect(EU);
const headKeys = collect(HEAD);
const enLeaves = leaves(EN);
const euLeaves = leaves(EU);

// NEW keys = in working tree, not in HEAD, and leaf-level (no descendants)
const newLeaves = [...euKeys].filter(k => !headKeys.has(k)).filter(k => euLeaves.has(k));

newLeaves.sort();
let out = '| Gakoa | EN jatorrizkoa | EU itzulpena |\n|---|---|---|\n';
for (const k of newLeaves) {
  const en = enLeaves.get(k) ?? '—';
  const eu = euLeaves.get(k) ?? '—';
  const esc = s => s.replace(/\|/g, '\\|').replace(/\n/g, ' ⏎ ');
  out += `| ${k} | ${esc(en === '[FN]' ? en : en)} | ${esc(eu === '[FN]' ? eu : eu)} |\n`;
}
console.log(out);
