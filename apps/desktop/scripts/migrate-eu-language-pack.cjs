#!/usr/bin/env node
'use strict'

// Migrate the working-tree Basque catalog to a Hermes language pack.
// The reference JSON is pinned to one Hermes commit; do not reuse it with a
// different catalog without regenerating keys, value kinds and signatures.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const ts = require('typescript')
const yaml = require('js-yaml')

const REFERENCE_COMMIT = '064c0c9df2d1df27a813b5978bcd11fd757dcb2d'
const DEFAULT_REPO = path.resolve(__dirname, '../../..')
const DEFAULT_REFERENCE = path.join(__dirname, 'eu-migration-reference.json')
const DEFAULT_REPORT = path.join(__dirname, 'eu-migration-report.json')

const CORE_OVERRIDES = {
  'approval.timeout': '      ⏱ Erantzunik ez {waited} — komandoa ez da exekutatu. Saiatu berriro, edo handitu muga: hermes config set approvals.timeout {suggested}',
  'gateway.commands.nav_prev': '`/{command} {page}` ← aurrekoa',
  'gateway.commands.nav_next': 'hurrengoa → `/{command} {page}`',
  'gateway.reasoning.status': '🧠 **Arrazoiketaren ezarpenak**\n\n**Ahalegina:** `{level}`\n**Eremua:** {scope}\n**Erakustea:** {display}\n\n_Erabilera:_ `/reasoning <{levels}|reset|show|hide> [--global]`',
}

// Reviewed against the pinned English catalog on 2026-12-25.
// These cases need explicit text because of changed signatures, optional or
// computed logic, or string/function mismatches. Raw values use {0}; Basque
// plural-invariant wording avoids conditionals. Other cases remain in the
// migration report for further review.
const DESKTOP_OVERRIDES = {
  'titlebar.layoutEditorTitle': 'Diseinu editorea — {0}-klikak diseinua berrezartzen du',
  'settings.plugins.installModal.agentTargetLocal': '{0} backend-ean instalatzen da ({1})',
  'settings.plugins.installModal.missingEnv': '{0} instalatuta dago, baina funtzionatzeko gako bat behar du: {1}. Gehitu orain, bestela plugin-aren tresnak huts egingo du.',
  'settings.appearance.embedsReset': 'Berrezarri baimendutako {0} zerbitzu',
  'skills.bulkUpdated': 'Eguneratuta {0} elementu saio berri baterako.',
  'commandCenter.maintenance.bytes': '{0}',
  'composer.attachments': '{0} eranskin',
  'statusStack.subagents': '{0} azpiagente',
  'rightSidebar.folderTip': '{0}',
  'preview.web.addComments': 'Gehitu {0} iruzkin',
  'assistant.thread.resumeWhenBackgroundDone': '{0} atzeko lan amaitzean jarraituko du',
  'assistant.mcpSetup.installTitle': 'Gehitu MCP zerbitzariak',
  'assistant.mcpSetup.enableTitle': 'Gaitu MCP zerbitzariak',
  'assistant.mcpSetup.authorizeTitle': 'Baimendu MCP zerbitzariak',
}

function unwrap(node, sf) {
  let current = node
  while (current) {
    if (ts.isCallExpression(current) && current.expression.getText(sf).includes('defineLocale')) {
      current = current.arguments[0]
      continue
    }
    if (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current)) {
      current = current.expression
      continue
    }
    break
  }
  return current
}

function propertyName(property, sf) {
  if (!property.name) return null
  if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) || ts.isNumericLiteral(property.name)) {
    return property.name.text
  }
  return property.name.getText(sf)
}

function parseLegacyCatalog(source, filename = 'eu.ts') {
  const sf = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true)
  let root
  function findRoot(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(sf) === 'eu' && node.initializer) {
      root = node.initializer
    }
    ts.forEachChild(node, findRoot)
  }
  findRoot(sf)
  if (!root) throw new Error(`Could not find the eu catalog in ${filename}`)

  const leaves = {}
  function walk(node, prefix) {
    const current = unwrap(node, sf)
    if (!current || !ts.isObjectLiteralExpression(current)) return
    for (const property of current.properties) {
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue
      const name = propertyName(property, sf)
      if (!name) continue
      const fullKey = prefix ? `${prefix}.${name}` : name
      const initializer = unwrap(property.initializer, sf)
      if (!initializer) continue
      if (ts.isObjectLiteralExpression(initializer)) {
        walk(initializer, fullKey)
        continue
      }

      if (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer)) {
        leaves[fullKey] = { kind: 'string', value: initializer.text }
        continue
      }
      if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) {
        const params = initializer.parameters.map((parameter) => parameter.name.getText(sf))
        let simple = false
        let direct = false
        let template = null
        if (ts.isTemplateExpression(initializer.body)) {
          const spans = []
          simple = true
          for (const span of initializer.body.templateSpans) {
            if (!ts.isIdentifier(span.expression)) {
              simple = false
              break
            }
            const index = params.indexOf(span.expression.text)
            if (index < 0) {
              simple = false
              break
            }
            spans.push({ index, text: span.literal.text })
          }
          if (simple) {
            direct = true
            template = { head: initializer.body.head.text, spans }
          }
        }
        leaves[fullKey] = { kind: 'function', params, simple, direct, template }
        continue
      }
      leaves[fullKey] = { kind: 'other' }
    }
  }
  walk(root, '')
  return leaves
}

function templateToPositional(leaf) {
  if (!leaf.template) throw new Error('Leaf does not contain a simple template')
  let result = leaf.template.head
  for (const span of leaf.template.spans) result += `{${span.index}}${span.text}`
  return result
}

function migrateDesktop(legacy, reference, options = {}) {
  const referenceKeys = new Set(reference.desktopKeys || [])
  const valueKinds = reference.valueKinds || {}
  const functionParams = reference.functionParams || {}
  const overrides = options.overrides || DESKTOP_OVERRIDES
  const messages = {}
  const report = {
    included: 0,
    directStrings: 0,
    convertedFunctions: 0,
    overrides: [],
    dead: [],
    review: [],
    reasons: {},
  }
  function review(key, reason) {
    report.review.push(key)
    report.reasons[key] = reason
  }

  for (const [key, leaf] of Object.entries(legacy)) {
    if (!referenceKeys.has(key)) {
      report.dead.push(key)
      continue
    }
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      messages[key] = overrides[key]
      report.overrides.push(key)
      continue
    }
    const referenceKind = valueKinds[key]
    if (leaf.kind === 'string') {
      if (referenceKind !== 'string') {
        review(key, `reference type is ${referenceKind || 'unknown'}, not string`)
        continue
      }
      messages[key] = leaf.value
      report.directStrings += 1
      continue
    }
    if (leaf.kind === 'function') {
      if (referenceKind !== 'function') {
        review(key, `reference type is ${referenceKind || 'unknown'}, not function`)
        continue
      }
      if (!leaf.simple || !leaf.direct) {
        review(key, 'complex or computed function')
        continue
      }
      const currentParams = functionParams[key]
      if (!currentParams || JSON.stringify(currentParams) !== JSON.stringify(leaf.params)) {
        review(key, 'function signature or argument order changed')
        continue
      }
      messages[key] = templateToPositional(leaf)
      report.convertedFunctions += 1
      continue
    }
    review(key, `legacy value kind is ${leaf.kind}`)
  }
  report.included = Object.keys(messages).length
  return { messages, report }
}

function flattenTextYaml(value, prefix = '', out = {}, nonText = []) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenTextYaml(child, prefix ? `${prefix}.${key}` : key, out, nonText)
    }
  } else if (typeof value === 'string') {
    out[prefix] = value
  } else {
    nonText.push(prefix)
  }
  return { messages: out, nonText }
}

function applyCoreOverrides(core) {
  return { ...core, ...CORE_OVERRIDES }
}

function yamlDump(value) {
  return yaml.dump(value, { noRefs: true, lineWidth: 120, quotingType: '"' })
}

function parseArgs(argv) {
  const args = {
    repo: DEFAULT_REPO,
    reference: DEFAULT_REFERENCE,
    report: DEFAULT_REPORT,
    output: path.join(process.env.HERMES_HOME || path.join(os.homedir(), '.hermes'), 'plugins', 'hermes-lang-eu'),
  }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === '--help' || flag === '-h') return { help: true }
    const key = { '--repo': 'repo', '--reference': 'reference', '--report': 'report', '--output': 'output' }[flag]
    if (!key || index + 1 >= argv.length) throw new Error(`Unknown or incomplete argument: ${flag}`)
    args[key] = path.resolve(argv[++index])
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('Usage: node migrate-eu-language-pack.cjs [--repo PATH] [--reference PATH] [--output PATH] [--report PATH]')
    return
  }
  const reference = JSON.parse(fs.readFileSync(args.reference, 'utf8'))
  if (reference.commit !== REFERENCE_COMMIT) {
    throw new Error(`Reference commit ${reference.commit} does not match ${REFERENCE_COMMIT}`)
  }
  const legacySource = fs.readFileSync(path.join(args.repo, 'apps/desktop/src/i18n/eu.ts'), 'utf8')
  const coreSource = fs.readFileSync(path.join(args.repo, 'locales/eu.yaml'), 'utf8')
  const legacy = parseLegacyCatalog(legacySource)
  const desktop = migrateDesktop(legacy, reference)
  const coreFlat = flattenTextYaml(yaml.load(coreSource))
  const coreKeys = new Set(reference.coreKeys || [])
  const core = {}
  const coreDead = []
  for (const [key, value] of Object.entries(coreFlat.messages)) {
    if (coreKeys.size && !coreKeys.has(key)) coreDead.push(key)
    else core[key] = value
  }
  Object.assign(core, applyCoreOverrides(core))

  fs.mkdirSync(path.join(args.output, 'locales'), { recursive: true })
  const manifest = {
    name: 'hermes-lang-eu',
    version: '0.1.0',
    description: 'Euskara language pack for Hermes Agent — migrated core and Desktop translations',
    provides_locales: [{ id: 'eu', endonym: 'Euskara', rtl: false }],
  }
  fs.writeFileSync(path.join(args.output, 'plugin.yaml'), yamlDump(manifest))
  fs.writeFileSync(path.join(args.output, 'locales/eu.yaml'), yamlDump(core))
  fs.writeFileSync(path.join(args.output, 'locales/eu.desktop.yaml'), yamlDump(desktop.messages))

  const report = {
    referenceCommit: reference.commit,
    sourceRepo: args.repo,
    output: args.output,
    core: { included: Object.keys(core).length, dead: coreDead, nonText: coreFlat.nonText },
    desktop: desktop.report,
    note: 'Complex functions, changed signatures, non-text leaves and dead keys are omitted so English fallback remains.',
  }
  fs.writeFileSync(args.report, `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify({
    output: args.output,
    report: args.report,
    referenceCommit: reference.commit,
    coreIncluded: Object.keys(core).length,
    desktopIncluded: desktop.report.included,
    desktopDirectStrings: desktop.report.directStrings,
    desktopConvertedFunctions: desktop.report.convertedFunctions,
    desktopOverrides: desktop.report.overrides.length,
    desktopDead: desktop.report.dead.length,
    desktopReview: desktop.report.review.length,
  }, null, 2))
}

module.exports = {
  REFERENCE_COMMIT,
  CORE_OVERRIDES,
  DESKTOP_OVERRIDES,
  parseLegacyCatalog,
  templateToPositional,
  migrateDesktop,
  flattenTextYaml,
  applyCoreOverrides,
}

if (require.main === module) {
  try {
    main()
  } catch (error) {
    console.error(error.stack || error.message)
    process.exitCode = 1
  }
}
