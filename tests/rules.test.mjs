import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizePattern, normalizePatterns, planGrouping } from '../extension/rules.mjs'

const projects = [
  { id: 'alpha', name: 'Alpha', color: 'blue' },
  { id: 'beta', name: 'Beta', color: 'green' }
]

function rule(name, type, value, projectId, enabled = true) {
  return { name, type, pattern: normalizePattern(type, value), projectId, enabled }
}

function tab(id, url, fields = {}) {
  return { id, url, groupId: -1, ...fields }
}

test('rules use first enabled match and distinguish domain boundaries', () => {
  const state = {
    projects,
    rules: [
      rule('Disabled', 'domain', 'example.com', 'beta', false),
      rule('Repository', 'prefix', 'https://example.com/repo/', 'alpha'),
      rule('Website', 'domain', 'EXAMPLE.COM', 'beta'),
      rule('Reference', 'title', 'Report', 'alpha')
    ]
  }
  const tabs = [
    tab(1, 'https://example.com/repo/issue'),
    tab(2, 'https://sub.example.com/'),
    tab(3, 'https://badexample.com/'),
    tab(4, 'https://example.com.other.test/'),
    tab(5, 'https://different.test/', { title: 'Monthly REPORT' }),
    tab(6, 'https://example.com./')
  ]

  assert.deepEqual(planGrouping(tabs, state, 'rules').map(move => [move.tabId, move.destination.key]), [
    [1, 'project:alpha'], [2, 'project:beta'], [5, 'project:alpha'], [6, 'project:beta']
  ])
})

test('grouping leaves pinned, manually grouped, navigating, private, and internal tabs alone', () => {
  const state = { projects, rules: [rule('Website', 'domain', 'example.com', 'alpha')] }
  const tabs = [
    tab(1, 'https://example.com/', { pinned: true }),
    tab(2, 'https://example.com/', { groupId: 7 }),
    tab(3, 'https://example.com/', { pendingUrl: 'https://different.test/' }),
    tab(4, 'https://example.com/', { incognito: true }),
    tab(5, 'chrome://extensions/'),
    tab(6, 'https://example.com/')
  ]

  assert.deepEqual(planGrouping(tabs, state, 'rules').map(move => move.tabId), [6])
  assert.deepEqual(planGrouping(tabs, state, 'website').map(move => [move.tabId, move.destination.key]), [
    [6, 'site:example.com']
  ])
})

test('patterns normalize URLs and international domains and reject invalid inputs', () => {
  assert.equal(normalizePattern('prefix', 'https://EXAMPLE.com'), 'https://example.com/')
  assert.equal(normalizePattern('domain', 'ex\u00e4mple.com'), 'xn--exmple-cua.com')
  assert.equal(normalizePattern('domain', 'https://Example.com'), 'example.com')
  assert.equal(normalizePattern('domain', 'http://www.example.com/'), 'www.example.com')
  assert.equal(normalizePattern('domain', 'https://example.com:8080'), 'example.com')
  assert.throws(() => normalizePattern('domain', 'https://example.com/docs'), /whole site/)
  assert.throws(() => normalizePattern('domain', 'example.com/docs'), /whole site/)
  assert.throws(() => normalizePattern('domain', 'ftp://example.com'))
  assert.throws(() => normalizePattern('domain', 'double..dot'))
  assert.throws(() => normalizePattern('prefix', 'javascript:alert(1)'))
})

test('one rule matches any of its domains and retains priority over single-value rules', () => {
  const patterns = normalizePatterns('domain', ' github.com \r\n\r\ngitlab.com\nGITHUB.COM')
  assert.deepEqual(patterns, ['github.com', 'gitlab.com'])
  assert.deepEqual(normalizePatterns('domain', 'github.com\nhttps://gitlab.com/'), ['github.com', 'gitlab.com'])
  assert.throws(() => normalizePatterns('domain', 'github.com\nhttps://gitlab.com/group'))

  const state = {
    projects,
    rules: [
      { name: 'Code', type: 'domain', patterns, projectId: 'alpha', enabled: true },
      rule('GitLab', 'domain', 'gitlab.com', 'beta')
    ]
  }
  const tabs = [
    tab(1, 'https://github.com/example/'),
    tab(2, 'https://docs.gitlab.com/example/'),
    tab(3, 'https://gitlab.com.example.net/')
  ]
  assert.deepEqual(planGrouping(tabs, state, 'rules').map(move => [
    move.tabId, move.destination.key, move.matchedPattern
  ]), [
    [1, 'project:alpha', 'github.com'],
    [2, 'project:alpha', 'gitlab.com']
  ])
})
