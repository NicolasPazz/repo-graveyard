import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { causeOfDeath, ownershipHint } from './graveyard.js'

const causes = JSON.parse(readFileSync(new URL('./causes.json', import.meta.url), 'utf8'))
const cli = fileURLToPath(new URL('./cli.js', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
const old = '2020-01-15T15:00:00Z'

function repo(dir) {
  mkdirSync(dir, { recursive: true })
  const git = (args, date) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: dir,
      stdio: 'pipe',
      env: { ...process.env, ...(date && { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) },
    })
  git(['init', '-q'])
  const commit = (msg, date) => {
    writeFileSync(join(dir, 'file.txt'), msg)
    git(['add', '.'])
    git(['commit', '-qm', msg], date)
  }
  return { git, commit }
}

test('finds the dead and what you would lose', () => {
  const root = mkdtempSync(join(tmpdir(), 'graveyard-'))
  const zombie = repo(join(root, 'zombie'))
  zombie.commit('init', old)
  zombie.commit('wip', old)
  writeFileSync(join(root, 'zombie', 'notes.txt'), 'finish this')
  mkdirSync(join(root, 'zombie', 'node_modules', 'left-pad'), { recursive: true })
  writeFileSync(join(root, 'zombie', 'node_modules', 'left-pad', 'index.js'), 'x'.repeat(2e6))
  const fresh = repo(join(root, 'fresh'))
  fresh.commit('init')
  fresh.commit('works on my machine')
  repo(join(root, 'empty'))
  const nested = repo(join(root, 'courses', 'final-project'))
  nested.commit('init', old)
  nested.commit('readme', old)
  mkdirSync(join(root, 'not-a-repo'))

  const { stdout, status } = run(root)
  assert.equal(status, 0)
  assert.match(stdout, /zombie/)
  assert.match(stdout, /no remote, all 2 commits live only on this disk/)
  assert.match(stdout, /uncommitted change/)
  assert.match(stdout, /2 MB in node_modules/)
  assert.match(stdout, /empty\s+† before its first commit/)
  assert.match(stdout, /final-project/)
  assert.doesNotMatch(stdout, /🪦 fresh/)
  assert.match(stdout, /4 repos · 3 dead · 1 alive · 2 with work you'd lose/)
  assert.match(stdout, /1 folder with no git at all/)
})

test('--json prints every repo as data', () => {
  const root = mkdtempSync(join(tmpdir(), 'graveyard-'))
  repo(join(root, 'zombie')).commit('init', old)
  repo(join(root, 'fresh')).commit('init')

  const { stdout, status } = run(root, '--json')
  assert.equal(status, 0)
  const list = JSON.parse(stdout)
  assert.equal(list.length, 2)
  const zombie = list.find(r => r.name === 'zombie')
  assert.equal(zombie.dead, true)
  assert.equal(zombie.lastCommit, new Date(old).toISOString())
  assert.equal(typeof zombie.cause, 'string')
  assert.deepEqual(zombie.risks, ['no remote, its only commit lives on this disk'])
  assert.equal(zombie.heavyBytes, 0)
  const fresh = list.find(r => r.name === 'fresh')
  assert.equal(fresh.dead, false)
  assert.equal(fresh.cause, null)
})

test('counts unpushed commits', () => {
  const root = mkdtempSync(join(tmpdir(), 'graveyard-'))
  execFileSync('git', ['init', '-q', '--bare', join(root, 'remote.git')])
  const app = repo(join(root, 'projects', 'app'))
  app.commit('init', old)
  app.git(['remote', 'add', 'origin', join(root, 'remote.git')])
  app.git(['push', '-q', 'origin', 'HEAD'])
  app.commit('one more thing', old)

  const { stdout } = run(join(root, 'projects'))
  assert.match(stdout, /⚠ 1 unpushed commit\b/)
  assert.doesNotMatch(stdout, /no remote/)
})

test('long names do not push everyone else to the right', () => {
  const root = mkdtempSync(join(tmpdir(), 'graveyard-'))
  repo(join(root, 'a'.repeat(50))).commit('init', old)
  repo(join(root, 'short')).commit('init', old)

  const { stdout } = run(root)
  const line = stdout.split('\n').find(l => l.includes('short'))
  assert.ok(line.indexOf('†') <= 45, line)
  assert.match(stdout, new RegExp(`${'a'.repeat(50)}  †`))
})

test('blames the robot when a bot made the last commit', () => {
  const r = { name: 'x', commits: 9, dirty: 0, last: { date: 0, hour: 12, author: 'me', subject: 'wip', body: 'Co-authored-by: Some Agent <noreply@example.com>' } }
  assert.ok(causes.robot.includes(causeOfDeath(r)))
})

test('quotes lazy commit messages', () => {
  const r = { name: 'x', commits: 9, dirty: 0, last: { date: 0, hour: 12, author: 'me', subject: 'asdf', body: '' } }
  assert.equal(causeOfDeath(r), 'last words: "asdf"')
})

test('tells you how to fix dubious ownership', () => {
  const msg = "fatal: detected dubious ownership in repository at 'C:/code/app'"
  assert.equal(ownershipHint(msg, 'C:\\code\\app'), 'fix: git config --global --add safe.directory C:/code/app')
  assert.equal(ownershipHint('fatal: not a git repository', '/code/app'), null)
})

test('rejects bad input', () => {
  assert.equal(run('--days', 'soon').status, 1)
  assert.equal(run('--nope').status, 1)
  assert.equal(run(join(tmpdir(), 'does-not-exist-123')).status, 1)
})

test('causes.json has every list, valid regexes and no repeated causes', () => {
  for (const key of ['stillborn', 'oneCommit', 'robot', 'messages', 'dirty', 'night', 'ancient', 'fallback']) {
    assert.ok(Array.isArray(causes[key]) && causes[key].length, `${key} is missing or empty`)
  }
  for (const m of causes.messages) {
    assert.doesNotThrow(() => new RegExp(m.match, 'i'), `bad regex: ${m.match}`)
    assert.ok(Array.isArray(m.causes) && m.causes.length, `no causes for ${m.match}`)
  }
  const all = Object.entries(causes).flatMap(([key, list]) => (key === 'messages' ? list.flatMap(m => m.causes) : list))
  assert.ok(all.every(c => typeof c === 'string' && c.trim()), 'every cause is a non-empty string')
  const repeated = all.filter((c, i) => all.indexOf(c) !== i)
  assert.deepEqual(repeated, [], 'repeated causes')
})
