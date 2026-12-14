import { GROUP_COLORS as colors, mergeBackup } from './backup.mjs'
import { captureGroups, emptyMemory, fold, forget, startSession, tidySessions } from './memory.mjs'
import { normalizePatterns, rulePatterns, webUrl } from './rules.mjs'
const emptyState = { projects: [], rules: [] }
let pending = Promise.resolve()

function enqueue(work) {
  const result = pending.then(work)
  pending = result.catch(() => {})
  return result
}

async function readState() {
  const { organizer } = await chrome.storage.local.get('organizer')
  return organizer ?? structuredClone(emptyState)
}

function saveState(organizer) {
  return chrome.storage.local.set({ organizer })
}

function projectById(state, id) {
  const project = state.projects.find(item => item.id === id)
  if (!project) throw new Error('Choose a group first.')
  return project
}

function destinationFor(project) {
  return { key: `project:${project.id}`, name: project.name, color: project.color }
}

function projectDetails(state, name, color, id) {
  name = String(name ?? '').trim()
  if (!name || name.length > 50) throw new Error('Use a group name of 1–50 characters.')
  if (state.projects.some(project => project.id !== id && project.name.toLowerCase() === name.toLowerCase())) {
    throw new Error('A group already uses that name.')
  }
  return { name, color: colors.includes(color) ? color : 'blue' }
}

async function windowTabs(windowId) {
  const window = await chrome.windows.get(windowId)
  if (window.incognito || window.type !== 'normal') throw new Error('Open Matome in a regular Chrome window.')
  return chrome.tabs.query({ windowId })
}

// The other regular windows, so the panel can list and search them. Their tabs are only shown.
async function otherWindows(windowId) {
  const windows = (await chrome.windows.getAll({ windowTypes: ['normal'] }))
    .filter(window => window.id !== windowId && !window.incognito)
  return Promise.all(windows.map(async window => {
    const tabs = await chrome.tabs.query({ windowId: window.id })
    const active = tabs.find(tab => tab.active)
    return {
      windowId: window.id,
      title: active?.title || active?.url || 'Untitled',
      tabs: tabs.map(tab => ({ ...tab, windowId: window.id, foreign: true })),
      groups: await chrome.tabGroups.query({ windowId: window.id })
    }
  }))
}

async function managedGroups(windowId, state) {
  const storageKey = `groups:${windowId}`
  const { [storageKey]: stored = {} } = await chrome.storage.session.get(storageKey)
  const groups = await chrome.tabGroups.query({ windowId })
  const active = new Set(groups.map(group => group.id))
  const destinations = Object.fromEntries(Object.entries(stored).filter(([, id]) => active.has(id)))
  const claimed = new Set(Object.values(destinations))
  for (const project of state.projects) {
    const key = destinationFor(project).key
    if (destinations[key] !== undefined) continue
    const candidates = groups.filter(group => !claimed.has(group.id) &&
      group.title?.trim().toLowerCase() === project.name.toLowerCase())
    const matchingColor = candidates.filter(group => group.color === project.color)
    const match = matchingColor.length === 1 ? matchingColor[0] : candidates.length === 1 ? candidates[0] : undefined
    if (!match) continue
    destinations[key] = match.id
    claimed.add(match.id)
  }
  if (JSON.stringify(destinations) !== JSON.stringify(stored)) {
    await chrome.storage.session.set({ [storageKey]: destinations })
  }
  return { storageKey, groups, destinations }
}

async function groupFor(windowId, destination) {
  const storageKey = `groups:${windowId}`
  const { [storageKey]: destinations = {} } = await chrome.storage.session.get(storageKey)
  const groups = await chrome.tabGroups.query({ windowId })
  return { storageKey, destinations, group: groups.find(group => group.id === destinations[destination.key]) }
}

async function groupTabs(windowId, tabIds, destination) {
  if (!tabIds.length) return
  const { storageKey, destinations, group } = await groupFor(windowId, destination)
  if (group) {
    await chrome.tabs.group({ tabIds, groupId: group.id })
    return
  }
  const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } })
  await chrome.storage.session.set({ [storageKey]: { ...destinations, [destination.key]: groupId } })
  await chrome.tabGroups.update(groupId, { title: destination.name, color: destination.color })
}

function normalPage(tab) {
  return !tab.incognito && !tab.pendingUrl && webUrl(tab.url)
}

async function closeGroupTabs(windowId, tabs, openCount) {
  if (tabs.length === openCount) await chrome.tabs.create({ windowId })
  let closed = 0
  for (const tab of tabs) {
    const current = await chrome.tabs.get(tab.id).catch(() => null)
    if (current?.windowId !== windowId || current.groupId !== tab.groupId ||
        current.url !== tab.url || current.pendingUrl || current.pinned) continue
    closed += await chrome.tabs.remove(current.id).then(() => 1, () => 0)
  }
  return closed
}

async function regularWindowTabs() {
  const windows = (await chrome.windows.getAll({ windowTypes: ['normal'] })).filter(window => !window.incognito)
  return (await Promise.all(windows.map(window => chrome.tabs.query({ windowId: window.id })))).flat()
}

const samePage = url => url.split('#')[0]

async function bookmarkGroup(title, tabs) {
  if (!await chrome.permissions.contains({ permissions: ['bookmarks'] })) {
    throw new Error('Allow bookmark access to add pages to Chrome bookmarks.')
  }
  const { bookmarkFolderId } = await chrome.storage.local.get('bookmarkFolderId')
  let folder = bookmarkFolderId && (await chrome.bookmarks.get(bookmarkFolderId).catch(() => []))[0]
  if (!folder || folder.url || folder.unmodifiable) {
    folder = await chrome.bookmarks.create({ title: 'Matome' })
    await chrome.storage.local.set({ bookmarkFolderId: folder.id })
  }
  const titleToUse = title || 'Saved group'
  const folders = await chrome.bookmarks.getChildren(folder.id)
  const group = folders.find(item => !item.url && !item.unmodifiable && item.title === titleToUse)
    ?? await chrome.bookmarks.create({ parentId: folder.id, title: titleToUse })
  const existing = new Set((await chrome.bookmarks.getChildren(group.id)).map(item => item.url))
  let added = 0
  for (const { url, title } of tabs) {
    if (existing.has(url)) continue
    await chrome.bookmarks.create({ parentId: group.id, title: title || url, url })
    existing.add(url)
    added++
  }
  return added
}

function readSiteLabel() {
  const siteName = document.querySelector('meta[property="og:site_name" i]')?.content?.trim()
    || document.querySelector('meta[name="application-name" i]')?.content?.trim()
  return { url: location.href, siteName: siteName?.slice(0, 120) }
}

async function indexSiteNames(windowId) {
  if (!chrome.scripting) throw new Error('Allow access to the open websites to look up their names.')
  const { siteNames = {} } = await chrome.storage.local.get('siteNames')
  const names = new Map(Object.entries(siteNames))
  const candidates = new Map()
  for (const tab of await windowTabs(windowId)) {
    const url = webUrl(tab.url)
    if (!url || tab.pendingUrl || names.has(url.host)) continue
    if (!candidates.has(url.host)) candidates.set(url.host, [])
    const tabs = candidates.get(url.host)
    if (url.pathname === '/') tabs.unshift(tab.id)
    else tabs.push(tab.id)
  }
  const discovered = await Promise.all([...candidates].map(async ([host, tabIds]) => {
    for (const tabId of tabIds) {
      const [entry] = await chrome.scripting.executeScript({
        target: { tabId }, func: readSiteLabel
      }).catch(() => [])
      const result = entry?.result
      if (result?.siteName && webUrl(result.url)?.host === host) return [host, result.siteName]
    }
  }))
  const found = discovered.filter(Boolean)
  if (found.length) {
    for (const [host, siteName] of found) names.set(host, siteName)
    await chrome.storage.local.set({ siteNames: Object.fromEntries(names) })
  }
  return found.length
}

async function readMemory() {
  const { memory } = await chrome.storage.local.get('memory')
  return memory ?? emptyMemory()
}

// Records the groups open right now, so closed groups and past sessions can be reopened.
async function captureNow() {
  const windows = (await chrome.windows.getAll({ windowTypes: ['normal'] })).filter(window => !window.incognito)
  const groups = []
  const tabs = []
  for (const window of windows) {
    groups.push(...await chrome.tabGroups.query({ windowId: window.id }))
    tabs.push(...await chrome.tabs.query({ windowId: window.id }))
  }
  const now = Date.now()
  let memory = await readMemory()
  // Only a real browser start files a session. Reloading the extension does not.
  const { archiveNext } = await chrome.storage.local.get('archiveNext')
  if (archiveNext) {
    memory = startSession(memory, now)
    await chrome.storage.local.remove('archiveNext')
  }
  memory = { ...memory, sessions: tidySessions(memory.sessions) }
  await chrome.storage.local.set({ memory: fold(memory, captureGroups(groups, tabs), now) })
}

let captureTimer
function scheduleCapture() {
  clearTimeout(captureTimer)
  captureTimer = setTimeout(() => enqueue(captureNow).catch(console.error), 2000)
}

// Where tabs are now, so that a move or a close can be put back.
async function undoRecords(tabs) {
  const groups = new Map((await chrome.tabGroups.query({})).map(group => [group.id, group]))
  return tabs.map(tab => ({
    tabId: tab.id,
    url: tab.url,
    windowId: tab.windowId,
    index: tab.index,
    groupId: tab.groupId,
    title: groups.get(tab.groupId)?.title ?? '',
    color: groups.get(tab.groupId)?.color
  }))
}

// Puts restored tabs back into their groups. A group disappears with its last tab, so it may be recreated.
async function regroup(windowId, items) {
  const groups = await chrome.tabGroups.query({ windowId })
  for (const groupId of new Set(items.map(item => item.record.groupId))) {
    const members = items.filter(item => item.record.groupId === groupId)
    const tabIds = members.map(item => item.tabId)
    if (groupId === -1) {
      await chrome.tabs.ungroup(tabIds)
      continue
    }
    const { color } = members[0].record
    const title = String(members[0].record.title ?? '').slice(0, 50)
    const existing = groups.find(group => group.id === groupId) ?? (title && groups.find(group => group.title === title))
    if (existing) await chrome.tabs.group({ tabIds, groupId: existing.id })
    else {
      const id = await chrome.tabs.group({ tabIds, createProperties: { windowId } })
      await chrome.tabGroups.update(id, { title, color: colors.includes(color) ? color : 'grey' })
    }
  }
}

// Closes these tabs and returns what is needed to reopen them.
async function closeTabs(windowId, open, closing) {
  const records = await undoRecords(closing)
  // Keep this window open even when every one of its tabs is closing.
  const here = open.filter(tab => tab.windowId === windowId)
  if (here.every(tab => closing.some(item => item.id === tab.id))) await chrome.tabs.create({ windowId })
  const undo = []
  for (const [position, tab] of closing.entries()) {
    if (await chrome.tabs.remove(tab.id).then(() => true, () => false)) undo.push(records[position])
  }
  return { closed: undo.length, available: closing.length, undo }
}

// The ticked tabs that still are what the person saw when ticking them.
function stillExpected(open, selection) {
  const expected = new Map(selection.map(tab => [tab.id, tab]))
  return open.filter(tab => expected.get(tab.id)?.url === tab.url &&
    expected.get(tab.id).groupId === tab.groupId && normalPage(tab) && !tab.pinned)
}

async function reopenGroup(windowId, data) {
  const tabs = await windowTabs(windowId)
  const title = String(data?.title ?? '').slice(0, 50)
  const color = colors.includes(data?.color) ? data.color : 'grey'
  const group = title ? (await chrome.tabGroups.query({ windowId })).find(item => item.title === title) : undefined
  const tabIds = []
  const used = new Set()
  let skipped = 0
  for (const page of Array.isArray(data?.tabs) ? data.tabs.slice(0, 200) : []) {
    if (!webUrl(page?.url)) continue
    if (group && tabs.some(tab => tab.url === page.url && tab.groupId === group.id)) {
      skipped++
      continue
    }
    const loose = tabs.find(tab => tab.url === page.url && tab.groupId === -1 && !tab.pinned && !used.has(tab.id))
    if (!loose && tabs.some(tab => tab.url === page.url)) {
      skipped++
      continue
    }
    const tab = loose ?? await chrome.tabs.create({ windowId, url: page.url, active: false })
    used.add(tab.id)
    tabIds.push(tab.id)
  }
  if (tabIds.length) {
    if (group) await chrome.tabs.group({ tabIds, groupId: group.id })
    else {
      const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } })
      await chrome.tabGroups.update(groupId, { title, color })
    }
  }
  return { restored: tabIds.length, skipped }
}

const commands = {
  async snapshot({ windowId }, state) {
    const tabs = await windowTabs(windowId)
    const { groups, destinations: managed } = await managedGroups(windowId, state)
    const { siteNames = {} } = await chrome.storage.local.get('siteNames')
    return { ...state, tabs, groups, managed, siteNames, others: await otherWindows(windowId) }
  },
  indexSites({ windowId }) {
    return indexSiteNames(windowId)
  },
  async createProject({ name, color }, state) {
    const id = crypto.randomUUID()
    state.projects.push({ id, ...projectDetails(state, name, color) })
    await saveState(state)
    return id
  },
  // Turns a Chrome tab group that Matome does not know into a Matome group and links the two.
  async saveGroup({ windowId, groupId, name, color }, state) {
    await windowTabs(windowId)
    const { storageKey, groups, destinations } = await managedGroups(windowId, state)
    const group = groups.find(item => item.id === groupId)
    if (!group) throw new Error('That open group is no longer in this window.')
    if (Object.entries(destinations).some(([key, id]) => key.startsWith('project:') && id === groupId)) {
      throw new Error('This group is already saved.')
    }
    const title = String(name ?? group.title ?? '').trim().slice(0, 50)
    let project = state.projects.find(item => item.name.toLowerCase() === title.toLowerCase())
    const created = !project
    if (created) {
      project = { id: crypto.randomUUID(), ...projectDetails(state, title, color ?? group.color) }
      state.projects.push(project)
      await saveState(state)
    }
    await chrome.storage.session.set({ [storageKey]: { ...destinations, [destinationFor(project).key]: groupId } })
    // A name typed in the panel also goes to Chrome, so the two still match after a restart.
    if (name !== undefined) await chrome.tabGroups.update(groupId, { title: project.name, color: project.color })
    return { id: project.id, name: project.name, created }
  },
  async editProject({ windowId, projectId, name, color, groupId }, state) {
    const project = projectById(state, projectId)
    const details = projectDetails(state, name, color, projectId)
    const key = destinationFor(project).key
    const windows = await chrome.windows.getAll({ windowTypes: ['normal'] })
    const contexts = await Promise.all(windows.filter(window => !window.incognito).map(async window => ({
      windowId: window.id, ...await managedGroups(window.id, state)
    })))
    const current = contexts.find(context => context.windowId === windowId)
    if (groupId !== undefined) {
      if (!current?.groups.some(group => group.id === groupId)) {
        throw new Error('That open group is no longer in this window.')
      }
      if (Object.entries(current.destinations).some(([destination, id]) =>
        destination !== key && destination.startsWith('project:') && id === groupId)) {
        throw new Error('That open group is already linked to another group.')
      }
      for (const [destination, id] of Object.entries(current.destinations)) {
        if (id === groupId && destination !== key) delete current.destinations[destination]
      }
      current.destinations[key] = groupId
      await chrome.storage.session.set({ [current.storageKey]: current.destinations })
    }
    Object.assign(project, details)
    await saveState(state)
    const updated = await Promise.allSettled(contexts
      .filter(context => context.destinations[key] !== undefined)
      .map(context => chrome.tabGroups.update(context.destinations[key], { title: details.name, color: details.color })))
    return updated.filter(result => result.status === 'rejected').length
  },
  async deleteProject({ projectId }, state) {
    const project = projectById(state, projectId)
    const rules = state.rules.filter(rule => rule.projectId === projectId)
    state.projects = state.projects.filter(item => item.id !== projectId)
    state.rules = state.rules.filter(rule => rule.projectId !== projectId)
    await saveState(state)
    // Forget the link to its Chrome tab group. The tabs and the tab group stay as they are.
    const key = `project:${projectId}`
    const links = {}
    for (const [name, value] of Object.entries(await chrome.storage.session.get(null))) {
      if (name.startsWith('groups:') && value?.[key] !== undefined) {
        const { [key]: removed, ...rest } = value
        links[name] = rest
      }
    }
    await chrome.storage.session.set(links)
    return {
      project: { name: project.name, color: project.color },
      rules: rules.map(rule => ({
        name: rule.name, type: rule.type, patterns: rulePatterns(rule), enabled: rule.enabled, group: project.name
      }))
    }
  },
  async restoreProject({ deleted }, state) {
    const result = mergeBackup(state, { app: 'matome', groups: [deleted?.project], rules: deleted?.rules ?? [] }, () => crypto.randomUUID())
    await saveState(state)
    return result
  },
  async saveRule({ input }, state) {
    const name = String(input.name ?? '').trim()
    if (!name || name.length > 60) throw new Error('Use a rule name of 1–60 characters.')
    projectById(state, input.projectId)
    const patterns = normalizePatterns(input.type, input.patterns)
    const index = state.rules.findIndex(rule => rule.id === input.id)
    if (input.id && index === -1) throw new Error('This rule was deleted. Start a new rule.')
    const rule = {
      id: input.id || crypto.randomUUID(), name, type: input.type, patterns,
      projectId: input.projectId, enabled: index < 0 || state.rules[index].enabled
    }
    if (index < 0) state.rules.push(rule)
    else state.rules[index] = rule
    await saveState(state)
  },
  async updateRule({ id, action }, state) {
    const index = state.rules.findIndex(rule => rule.id === id)
    if (index === -1) return
    if (action === 'delete') state.rules.splice(index, 1)
    if (action === 'toggle') state.rules[index].enabled = !state.rules[index].enabled
    if (action === 'up' && index > 0) {
      const [rule] = state.rules.splice(index, 1)
      state.rules.splice(index - 1, 0, rule)
    }
    await saveState(state)
  },
  // Destinations: a group (in this window), 'window:this', 'window:new' or 'window:<id>'.
  async moveTabs({ windowId, ids, destination }, state) {
    await windowTabs(windowId)
    const open = await regularWindowTabs()
    const place = String(destination).startsWith('window:') ? String(destination).slice(7) : undefined
    const project = place === undefined ? projectById(state, destination) : undefined
    let target = place === undefined || place === 'this' ? windowId : place === 'new' ? undefined : Number(place)
    if (target !== undefined) await windowTabs(target)
    const tabs = open.filter(tab => ids.includes(tab.id) && !tab.pinned && normalPage(tab))
    const moving = tabs.filter(tab => tab.windowId !== target)
    const affected = project ? tabs : moving
    if (!affected.length) return { count: 0, undo: { records: [] } }
    const records = await undoRecords(affected)
    // Moving every tab away would close this window, and the panel with it.
    let blank
    const here = open.filter(tab => tab.windowId === windowId)
    if (target !== windowId && here.every(tab => moving.some(item => item.id === tab.id))) {
      blank = (await chrome.tabs.create({ windowId })).id
    }
    let rest = moving.map(tab => tab.id)
    if (target === undefined) {
      target = (await chrome.windows.create({ tabId: rest[0], focused: false })).id
      rest = rest.slice(1)
    }
    if (rest.length) await chrome.tabs.move(rest, { windowId: target, index: -1 })
    if (project) {
      await managedGroups(windowId, state)
      await groupTabs(windowId, tabs.map(tab => tab.id), destinationFor(project))
    }
    return { count: affected.length, undo: { records, blank } }
  },
  async ungroupTabs({ windowId, ids }) {
    await windowTabs(windowId)
    const tabs = (await regularWindowTabs()).filter(tab => ids.includes(tab.id) && tab.groupId !== -1)
    if (!tabs.length) return { count: 0, undo: { records: [] } }
    const records = await undoRecords(tabs)
    await chrome.tabs.ungroup(tabs.map(tab => tab.id))
    return { count: tabs.length, undo: { records } }
  },
  // Closes the selected tabs, whichever windows they are in.
  async closeSelected({ windowId, selection }) {
    await windowTabs(windowId)
    const open = await regularWindowTabs()
    const closing = stillExpected(open, selection)
    if (!closing.length) throw new Error('The selected pages changed or closed. Reopen this checklist to try again.')
    return closeTabs(windowId, open, closing)
  },
  // Reorder one Chrome tab group so it sits before or after another group.
  async moveGroup({ windowId, groupId, targetId, after }) {
    if (groupId === targetId) return { moved: false }
    const tabs = (await windowTabs(windowId)).sort((left, right) => left.index - right.index)
    const mine = tabs.filter(tab => tab.groupId === groupId)
    const theirs = tabs.filter(tab => tab.groupId === targetId)
    if (!mine.length || !theirs.length) throw new Error('That group changed. Try again.')
    // The slot, counted as if the moved group were not there.
    const slot = after ? theirs.at(-1).index + 1 : theirs[0].index
    const index = slot - (mine[0].index < slot ? mine.length : 0)
    await chrome.tabGroups.move(groupId, { windowId, index })
    return { moved: true }
  },
  // Puts moved or ungrouped tabs back. A window that closed when its tabs left comes back as a new one.
  async undoMove({ undo }) {
    const records = Array.isArray(undo?.records) ? undo.records.slice(0, 500) : []
    let restored = 0
    for (const oldId of new Set(records.map(record => record.windowId))) {
      let target = (await chrome.windows.get(oldId).catch(() => null))?.id
      const back = []
      for (const record of records.filter(item => item.windowId === oldId).sort((left, right) => left.index - right.index)) {
        const tab = await chrome.tabs.get(record.tabId).catch(() => null)
        if (!tab || tab.pinned) continue
        if (target === undefined) target = (await chrome.windows.create({ tabId: tab.id, focused: false })).id
        else await chrome.tabs.move(tab.id, { windowId: target, index: record.index })
        back.push({ record, tabId: tab.id })
      }
      if (back.length) await regroup(target, back)
      restored += back.length
    }
    if (undo?.blank) await chrome.tabs.remove(undo.blank).catch(() => {})
    return restored
  },
  async history() {
    const { closed, sessions } = await readMemory()
    return { closed, sessions }
  },
  async reopen({ windowId, groups }) {
    let restored = 0
    let skipped = 0
    for (const group of Array.isArray(groups) ? groups.slice(0, 50) : []) {
      const result = await reopenGroup(windowId, group)
      restored += result.restored
      skipped += result.skipped
    }
    return { restored, skipped }
  },
  async forget({ kind, key }) {
    await chrome.storage.local.set({ memory: forget(await readMemory(), kind, key) })
  },
  async importBackup({ data }, state) {
    const result = mergeBackup(state, data, () => crypto.randomUUID())
    await saveState(state)
    return result
  },
  // Closes ticked duplicate copies in any window, but never the last open copy of a page.
  async closeDuplicates({ windowId, selection }) {
    await windowTabs(windowId)
    const open = await regularWindowTabs()
    let closing = stillExpected(open, selection)
    const ids = new Set(closing.map(tab => tab.id))
    const staying = new Set(open.filter(tab => !ids.has(tab.id) && normalPage(tab)).map(tab => samePage(tab.url)))
    closing = closing.filter(tab => {
      if (staying.has(samePage(tab.url))) return true
      staying.add(samePage(tab.url))
      return false
    })
    if (!closing.length) throw new Error('The selected pages changed or closed. Reopen this checklist to try again.')
    return closeTabs(windowId, open, closing)
  },
  // Undo for closing tabs. A window that closed with its tabs comes back as a new window.
  async restoreClosed({ undo }) {
    const records = (Array.isArray(undo) ? undo : []).filter(record => webUrl(record.url))
    let restored = 0
    for (const oldId of new Set(records.map(record => record.windowId))) {
      const wanted = records.filter(record => record.windowId === oldId).sort((left, right) => left.index - right.index)
      const window = await chrome.windows.get(oldId).catch(() => null)
      const made = []
      let targetId = window?.id
      for (const record of wanted) {
        let tab
        if (targetId === undefined) {
          const created = await chrome.windows.create({ url: record.url, focused: false })
          targetId = created.id
          tab = created.tabs[0]
        } else {
          tab = await chrome.tabs.create({ windowId: targetId, url: record.url, index: record.index, active: false })
        }
        made.push({ record, tabId: tab.id })
        restored++
      }
      await regroup(targetId, made.filter(item => item.record.groupId !== -1))
    }
    return restored
  },
  async groupAction({ windowId, action, source, selection }) {
    if (!['bookmark', 'close'].includes(action)) throw new Error('Choose a group action.')
    const current = await windowTabs(windowId)
    const selected = new Map(selection.map(tab => [tab.id, tab]))
    const tabs = current.filter(tab => {
      const expected = selected.get(tab.id)
      return expected?.url === tab.url && expected?.groupId === tab.groupId &&
        normalPage(tab) && (action !== 'close' || !tab.pinned)
    })
    if (!tabs.length) throw new Error('The selected pages changed or closed. Reopen this checklist to try again.')
    if (action === 'bookmark') {
      const added = await bookmarkGroup(source.title, tabs)
      return { added, available: tabs.length }
    }
    const closed = await closeGroupTabs(windowId, tabs, current.length)
    return { closed, available: tabs.length }
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('panel.html') || !Object.hasOwn(commands, message?.command)) return
  enqueue(async () => commands[message.command](message, await readState()))
    .then(value => respond({ value }), error => respond({ error: error.message }))
  return true
})

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error)
  scheduleCapture()
})

chrome.windows.onRemoved.addListener(windowId => {
  enqueue(() => chrome.storage.session.remove(`groups:${windowId}`)).catch(console.error)
  scheduleCapture()
})

chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.set({ archiveNext: true }).then(scheduleCapture, console.error)
})
chrome.tabs.onCreated.addListener(scheduleCapture)
chrome.tabs.onRemoved.addListener(scheduleCapture)
chrome.tabs.onAttached.addListener(scheduleCapture)
chrome.tabs.onDetached.addListener(scheduleCapture)
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.groupId !== undefined || change.url || change.status === 'complete') scheduleCapture()
})
chrome.tabGroups.onCreated.addListener(scheduleCapture)
chrome.tabGroups.onUpdated.addListener(scheduleCapture)
chrome.tabGroups.onRemoved.addListener(scheduleCapture)
