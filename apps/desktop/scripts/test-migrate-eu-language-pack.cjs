const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const scriptPath = path.join(__dirname, 'migrate-eu-language-pack.cjs')

function loadApi() {
  let api
  assert.doesNotThrow(() => {
    api = require(scriptPath)
  }, 'migration script should load')
  return api
}

test('migration script parses legacy catalogs and converts safe leaves', () => {
  const api = loadApi()
  const legacy = api.parseLegacyCatalog(`
    const eu = defineLocale({
      common: {
        apply: 'Aplikatu',
        tryHint: (term: string) => \`Saiatu "\${term}"\`,
      },
      titlebar: {
        layoutEditorTitle: (modifier: string) => \`Diseinu editorea — \${modifier}-klikak\`,
      },
      dead: { key: 'Zaharkitua' },
    })
  `)
  assert.equal(legacy['common.apply'].kind, 'string')
  assert.equal(legacy['common.tryHint'].kind, 'function')
  assert.equal(legacy['common.tryHint'].simple, true)
  assert.equal(legacy['dead.key'].kind, 'string')

  const reference = {
    desktopKeys: ['common.apply', 'common.tryHint', 'titlebar.layoutEditorTitle'],
    valueKinds: {
      'common.apply': 'string',
      'common.tryHint': 'function',
      'titlebar.layoutEditorTitle': 'function',
    },
    functionParams: {
      'common.tryHint': ['term'],
      'titlebar.layoutEditorTitle': ['mod'],
    },
  }
  const result = api.migrateDesktop(legacy, reference, {
    overrides: { 'titlebar.layoutEditorTitle': 'Diseinu editorea — {0}-klikak' },
  })
  assert.equal(result.messages['common.apply'], 'Aplikatu')
  assert.equal(result.messages['common.tryHint'], 'Saiatu "{0}"')
  assert.equal(result.messages['titlebar.layoutEditorTitle'], 'Diseinu editorea — {0}-klikak')
  assert.equal(result.messages['dead.key'], undefined)
  assert.ok(result.report.dead.includes('dead.key'))
})

test('migration script omits changed signatures and non-text leaves', () => {
  const api = loadApi()
  const legacy = api.parseLegacyCatalog(`
    const eu = defineLocale({
      changed: { title: (label: string) => \`Aldatu \${label}\` },
      complex: { title: (count: number) => count === 1 ? 'Bat' : \`\${count}\` },
      list: { values: ['Bat', 'Bi'] },
    })
  `)
  const reference = {
    desktopKeys: ['changed.title', 'complex.title', 'list.values'],
    valueKinds: { 'changed.title': 'function', 'complex.title': 'function', 'list.values': 'array' },
    functionParams: { 'changed.title': ['label', 'enabled'], 'complex.title': ['count'] },
  }
  const result = api.migrateDesktop(legacy, reference)
  assert.deepEqual(result.messages, {})
  assert.ok(result.report.review.includes('changed.title'))
  assert.ok(result.report.review.includes('complex.title'))
  assert.ok(result.report.review.includes('list.values'))
})

test('core overrides preserve every English named placeholder', () => {
  const api = loadApi()
  const core = api.applyCoreOverrides({
    'gateway.commands.nav_prev': '`/commands {page}` ← aurrekoa',
    'gateway.reasoning.status': '`/reasoning <none|reset>`',
  })
  assert.equal(core['gateway.commands.nav_prev'], '`/{command} {page}` ← aurrekoa')
  assert.match(core['gateway.reasoning.status'], /\{levels\}/)
  assert.match(core['gateway.reasoning.status'], /\{level\}/)
  assert.match(core['gateway.reasoning.status'], /\{scope\}/)
  assert.match(core['gateway.reasoning.status'], /\{display\}/)
})

test('reviewed complex cases use explicit text overrides', () => {
  const api = loadApi()
  const expected = {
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
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(api.DESKTOP_OVERRIDES[key], value, key)
  }
})
