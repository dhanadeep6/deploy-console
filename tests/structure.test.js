import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'

test('commands and web assets resolve in a clean checkout', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  for (const command of Object.values(pkg.scripts)) {
    const path = command.match(/^node ([\w./-]+\.js)\b/)?.[1]
    if (path) assert.ok(existsSync(path), path)
  }
  const html = readFileSync('web/public/index.html', 'utf8')
  for (const [, path] of html.matchAll(/(?:src|href)="\.\/([^"?]+)/g))
    assert.ok(existsSync(join('web/public', path)), path)
  assert.ok(existsSync('web/src/git-branches/page.js'))
  assert.ok(existsSync('database/sqlite/schema.sql'))
  const migrations = readdirSync('database/sql-server').filter(p => p.endsWith('.sql')).sort()
  assert.ok(migrations.length >= 5)
  migrations.forEach((file, i) => assert.ok(file.startsWith(String(i + 1).padStart(2,'0') + '-'), file))
})

test('relative links in project documentation resolve', () => {
  const docs = ['README.md','CONTRIBUTING.md','SECURITY.md', ...readdirSync('docs').filter(n=>n.endsWith('.md')).map(n=>join('docs',n))]
  for (const doc of docs) {
    const text = readFileSync(doc,'utf8')
    for (const [, path] of text.matchAll(/\]\((?!https?:|#)([^)#\s]+)/g))
      assert.ok(existsSync(resolve(dirname(doc),path)), doc + ' links to ' + path)
  }
})
