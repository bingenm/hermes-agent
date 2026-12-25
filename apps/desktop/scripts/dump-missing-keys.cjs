#!/usr/bin/env node
// Extract EN source text for keys missing from eu.ts (working tree).
// Output: key path + EN value (string literals only; functions marked [FN]).
const ts = require('typescript')
const fs = require('fs')
const path = require('path')

const dir = path.join(__dirname, '..', 'src', 'i18n')
const enSrc = fs.readFileSync(path.join(dir, 'en.ts'), 'utf8')
const euSrc = fs.readFileSync(path.join(dir, 'eu.ts'), 'utf8')

function collect(source, varName, withValues) {
  const sf = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true)
  const keys = {}
  function visit(node, prefix) {
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === varName && decl.initializer) {
          walk(decl.initializer, prefix)
        }
      }
    }
    ts.forEachChild(node, (c) => visit(c, prefix))
  }
  function walk(node, prefix) {
    if (ts.isCallExpression(node) && node.expression.getText(sf).includes('defineLocale')) {
      const arg = node.arguments[0]
      if (arg && ts.isObjectLiteralExpression(arg)) walk(arg, prefix)
      return
    }
    if (!ts.isObjectLiteralExpression(node)) return
    for (const prop of node.properties) {
      if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue
      let name
      if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) name = prop.name.text
      else continue
      const full = prefix ? `${prefix}.${name}` : name
      const init = prop.initializer
      if (init && ts.isObjectLiteralExpression(init)) {
        walk(init, full)
      } else if (init && ts.isCallExpression(init) && init.expression.getText(sf).includes('defineLocale')) {
        const arg = init.arguments[0]
        if (arg && ts.isObjectLiteralExpression(arg)) walk(arg, full)
      } else {
        let val
        if (init && (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init))) {
          val = init.text
        } else if (init && ts.isTemplateExpression(init)) {
          val = init.getText(sf)
        } else if (init) {
          val = '[FN]'
        }
        keys[full] = withValues ? val : true
      }
    }
  }
  visit(sf, '')
  return keys
}

const enKeys = collect(enSrc, 'en', true)
const euKeys = collect(euSrc, 'eu', false)

const euTop = new Set(Object.keys(euKeys).map((k) => k.split('.')[0]))
const missing = []
for (const section of euTop) {
  const pre = section + '.'
  for (const k of Object.keys(enKeys)) {
    if (k.startsWith(pre) && !euKeys[k]) missing.push(k)
  }
}

console.log(`MISSING: ${missing.length}`)
for (const k of missing) {
  let v = enKeys[k]
  if (v === '[FN]') {
    console.log(`${k}\t[FN]`)
  } else {
    v = String(v).replace(/\n/g, '\\n').replace(/\t/g, '\\t')
    console.log(`${k}\t${v}`)
  }
}
