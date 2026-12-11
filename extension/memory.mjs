import { webUrl } from './rules.mjs'

export const LIMITS = { closed: 20, sessions: 10, tabs: 200, title: 120, url: 2000 }

export function emptyMemory() {
  return { current: [], closed: [], sessions: [] }
}

// Turns Chrome's groups and tabs into plain records that are safe to store.
export function captureGroups(groups, tabs) {
  const captured = []
  for (const group of groups) {
    const pages = tabs
      .filter(tab => tab.groupId === group.id && !tab.pendingUrl && webUrl(tab.url) && tab.url.length <= LIMITS.url)
      .slice(0, LIMITS.tabs)
      .map(tab => ({ url: tab.url, title: String(tab.title || tab.url).slice(0, LIMITS.title) }))
    if (pages.length) {
      captured.push({ id: group.id, title: String(group.title ?? '').slice(0, 50), color: group.color, tabs: pages })
    }
  }
  return captured
}

function sameGroup(left, right) {
  return left.title === right.title && left.color === right.color &&
    left.tabs.some(tab => right.tabs.some(other => other.url === tab.url))
}

// Compares the latest capture with the previous one. Groups that disappeared are
// kept as recently closed, and closed entries that are open again are dropped.
export function fold(memory, captured, now) {
  const gone = memory.current.filter(old => !captured.some(group => group.id === old.id || sameGroup(group, old)))
  const closed = [
    ...gone.map(group => ({ key: `${now}-${group.id}`, closedAt: now, title: group.title, color: group.color, tabs: group.tabs })),
    ...memory.closed
  ].filter(entry => !captured.some(group => sameGroup(group, entry))).slice(0, LIMITS.closed)
  return { ...memory, current: captured, closed }
}

// Two sessions are the same when they hold the same groups with the same pages.
const sessionKey = groups => JSON.stringify(groups
  .map(group => [group.title, group.color, group.tabs.map(page => page.url).sort()])
  .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))))

// Keeps the newest copy of each distinct session, newest first.
export function tidySessions(sessions) {
  const seen = new Set()
  return [...sessions].sort((left, right) => right.at - left.at).filter(session => {
    const key = sessionKey(session.groups)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, LIMITS.sessions)
}

// Called when the browser starts: the groups that were open last time become a past session.
export function startSession(memory, now) {
  const groups = memory.current.map(({ id, ...group }) => group)
  const sessions = groups.length
    ? tidySessions([{ id: String(now), at: now, groups }, ...memory.sessions])
    : tidySessions(memory.sessions)
  return { ...memory, current: [], sessions }
}

export function forget(memory, kind, key) {
  if (kind === 'all') return { ...memory, closed: [], sessions: [] }
  if (kind === 'closed') return { ...memory, closed: memory.closed.filter(entry => entry.key !== key) }
  if (kind === 'session') return { ...memory, sessions: memory.sessions.filter(entry => entry.id !== key) }
  return memory
}
