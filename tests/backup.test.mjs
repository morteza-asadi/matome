import assert from 'node:assert/strict'
import test from 'node:test'
import { exportBackup, mergeBackup } from '../extension/backup.mjs'

let counter = 0
const makeId = () => `id${++counter}`

test('export lists groups and rules by group name', () => {
  const state = {
    projects: [{ id: 'p1', name: 'Work', color: 'blue' }],
    rules: [{ id: 'r1', name: 'Repo', type: 'domain', patterns: ['github.com'], projectId: 'p1', enabled: true }]
  }
  assert.deepEqual(exportBackup(state), {
    app: 'matome',
    version: 1,
    groups: [{ name: 'Work', color: 'blue' }],
    rules: [{ name: 'Repo', type: 'domain', patterns: ['github.com'], enabled: true, group: 'Work' }]
  })
})

test('import adds new groups and rules and links rules by group name', () => {
  const state = { projects: [], rules: [] }
  const data = {
    app: 'matome',
    groups: [{ name: 'Work', color: 'blue' }],
    rules: [{ name: 'Repo', type: 'domain', patterns: ['GitHub.com'], enabled: false, group: 'work' }]
  }
  assert.deepEqual(mergeBackup(state, data, makeId), { groups: 1, rules: 1, skipped: 0 })
  assert.equal(state.rules[0].projectId, state.projects[0].id)
  assert.deepEqual(state.rules[0].patterns, ['github.com'])
  assert.equal(state.rules[0].enabled, false)
})

test('import keeps existing groups and skips duplicate and invalid items', () => {
  const state = {
    projects: [{ id: 'p1', name: 'Work', color: 'red' }],
    rules: [{ id: 'r1', name: 'Repo', type: 'domain', patterns: ['github.com'], projectId: 'p1', enabled: true }]
  }
  const data = {
    app: 'matome',
    groups: [{ name: 'Work', color: 'blue' }, { name: '' }],
    rules: [
      { name: 'Same', type: 'domain', patterns: ['github.com'], group: 'Work' },
      { name: 'Bad type', type: 'nope', patterns: ['x'], group: 'Work' },
      { name: 'No group', type: 'domain', patterns: ['x.com'], group: 'Missing' }
    ]
  }
  assert.deepEqual(mergeBackup(state, data, makeId), { groups: 0, rules: 0, skipped: 3 })
  assert.equal(state.projects[0].color, 'red')
  assert.equal(state.rules.length, 1)
})

test('import rejects files that are not backups', () => {
  assert.throws(() => mergeBackup({ projects: [], rules: [] }, { hello: 1 }, makeId), /not a Matome backup/)
})
