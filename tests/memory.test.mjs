import assert from 'node:assert/strict'
import test from 'node:test'
import { captureGroups, emptyMemory, fold, forget, startSession, tidySessions } from '../extension/memory.mjs'

const tab = (id, groupId, url, title = url) => ({ id, groupId, url, title })

test('captureGroups keeps only web pages in groups', () => {
  const groups = [{ id: 1, title: 'Work', color: 'blue' }, { id: 2, title: 'Empty', color: 'red' }]
  const tabs = [
    tab(1, 1, 'https://a.example/'),
    tab(2, 1, 'chrome://settings'),
    tab(3, -1, 'https://loose.example/'),
    { ...tab(4, 1, 'https://pending.example/'), pendingUrl: 'https://pending.example/' }
  ]
  assert.deepEqual(captureGroups(groups, tabs), [
    { id: 1, title: 'Work', color: 'blue', tabs: [{ url: 'https://a.example/', title: 'https://a.example/' }] }
  ])
})

test('a group that disappears becomes recently closed', () => {
  const work = { id: 1, title: 'Work', color: 'blue', tabs: [{ url: 'https://a.example/', title: 'A' }] }
  const memory = fold(emptyMemory(), [work], 100)
  const next = fold(memory, [], 200)
  assert.equal(next.closed.length, 1)
  assert.equal(next.closed[0].title, 'Work')
  assert.equal(next.closed[0].closedAt, 200)
})

test('a closed group that is open again is dropped from recently closed', () => {
  const work = { id: 1, title: 'Work', color: 'blue', tabs: [{ url: 'https://a.example/', title: 'A' }] }
  const closed = fold(fold(emptyMemory(), [work], 100), [], 200)
  const reopened = fold(closed, [{ ...work, id: 9 }], 300)
  assert.equal(reopened.closed.length, 0)
})

test('a group that only changed id is not reported as closed', () => {
  const work = { id: 1, title: 'Work', color: 'blue', tabs: [{ url: 'https://a.example/', title: 'A' }] }
  const next = fold(fold(emptyMemory(), [work], 100), [{ ...work, id: 5 }], 200)
  assert.equal(next.closed.length, 0)
})

test('recently closed keeps only the newest entries', () => {
  let memory = emptyMemory()
  for (let id = 1; id <= 30; id++) {
    const group = { id, title: `G${id}`, color: 'grey', tabs: [{ url: `https://e.example/${id}`, title: 'x' }] }
    memory = fold(fold(memory, [group], id * 10), [], id * 10 + 5)
  }
  assert.equal(memory.closed.length, 20)
  assert.equal(memory.closed[0].title, 'G30')
})

test('startSession archives the last groups once', () => {
  const work = { id: 1, title: 'Work', color: 'blue', tabs: [{ url: 'https://a.example/', title: 'A' }] }
  const started = startSession(fold(emptyMemory(), [work], 100), 500)
  assert.equal(started.sessions.length, 1)
  assert.equal(started.sessions[0].at, 500)
  assert.equal('id' in started.sessions[0].groups[0], false)
  assert.deepEqual(started.current, [])
  assert.equal(startSession(started, 600).sessions.length, 1)
})

test('identical sessions are kept once, with the newest time', () => {
  const work = { id: 1, title: 'Work', color: 'blue', tabs: [{ url: 'https://a.example/', title: 'A' }] }
  let memory = emptyMemory()
  for (const now of [100, 200, 300]) memory = startSession(fold(memory, [work], now), now + 1)
  assert.equal(memory.sessions.length, 1)
  assert.equal(memory.sessions[0].at, 301)
  const other = { ...work, tabs: [{ url: 'https://b.example/', title: 'B' }] }
  assert.equal(startSession(fold(memory, [other], 400), 500).sessions.length, 2)
})

test('tidySessions collapses a pile of duplicates', () => {
  const groups = [{ title: 'Work', color: 'blue', tabs: [{ url: 'https://a.example/', title: 'A' }] }]
  const pile = [1, 2, 3, 4].map(at => ({ id: String(at), at, groups }))
  assert.deepEqual(tidySessions(pile).map(session => session.at), [4])
})

test('forget removes one entry or everything', () => {
  const memory = { current: [], closed: [{ key: 'a' }, { key: 'b' }], sessions: [{ id: 's' }] }
  assert.deepEqual(forget(memory, 'closed', 'a').closed, [{ key: 'b' }])
  assert.deepEqual(forget(memory, 'session', 's').sessions, [])
  assert.deepEqual(forget(memory, 'all'), { current: [], closed: [], sessions: [] })
})
