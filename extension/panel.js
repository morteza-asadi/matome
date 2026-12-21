import { exportBackup, GROUP_COLORS } from './backup.mjs'
import { planGrouping, rulePatterns, siteHostname, webUrl } from './rules.mjs'
import { pageSearch } from './search.mjs'
import { canAnimate, collapse, enter, flip, leave, measure, reveal } from './motion.mjs'

const byId = id => document.getElementById(id)
const nav = [...document.querySelectorAll('nav button')]
const search = byId('search')
const projectForm = byId('project-form')
const ruleForm = byId('rule-form')
const groupDialog = byId('group-dialog')
const groupForm = byId('group-form')
const selected = new Set()
let savingGroupId
const collapsedByGroup = new Map()
let scope = 'current'
let arrange = ['chrome', 'rules', 'site'].includes(localStorage.getItem('arrange')) ? localStorage.getItem('arrange') : 'chrome'
const { id: windowId } = await chrome.windows.getCurrent()
let snapshot
let view = 'open'
let editingRule
let editingProject
let groupAction
let busy = false
let refreshTimer
let refreshVersion = 0
let statusTimer
let undoAction
let moveTouched = false
let historyVersion = 0

async function request(command, details = {}) {
  const response = await chrome.runtime.sendMessage({ command, windowId, ...details })
  if (!response) throw new Error('Matome is unavailable. Reopen the side panel.')
  if (response.error) throw new Error(response.error)
  return response.value
}

let hideToastTimer
// The message bar fades out first, then its text is cleared.
function hideToast() {
  undoAction = undefined
  byId('toast').classList.remove('show')
  clearTimeout(hideToastTimer)
  hideToastTimer = setTimeout(() => {
    byId('status').textContent = ''
    byId('status').classList.remove('error')
    byId('undo').hidden = true
  }, canAnimate() ? 200 : 0)
}

function report(message, error = false, undo) {
  clearTimeout(statusTimer)
  const dialogStatus = [...document.querySelectorAll('dialog[open] .dialog-status')].at(-1)
  if (dialogStatus) {
    dialogStatus.textContent = message
    dialogStatus.classList.toggle('error', error)
    return
  }
  if (!message) return hideToast()
  clearTimeout(hideToastTimer)
  const status = byId('status')
  status.textContent = message
  status.classList.toggle('error', error)
  undoAction = !error ? undo : undefined
  byId('undo').hidden = !undoAction
  // Above the selection bar when it is showing, so neither covers the other.
  const tray = byId('selection-tray')
  byId('toast').style.setProperty('--toast-lift', tray.hidden ? '' : `${tray.offsetHeight + 16}px`)
  byId('toast').classList.add('show')
  statusTimer = setTimeout(hideToast, error ? 10000 : undo ? 9000 : 4500)
}

async function run(work) {
  if (busy) return
  busy = true
  try {
    report('')
    await work()
  } catch (error) {
    report(error.message, true)
  } finally {
    busy = false
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  return node
}

function button(text, onClick, className) {
  const node = element('button', text, className)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

function setView(next) {
  view = next
  search.value = ''
  report('')
  renderView()
}

let lastShown
function renderView() {
  const searching = Boolean(search.value.trim())
  const browsingTabs = view === 'open'
  byId('tab-browser').hidden = searching || !browsingTabs
  byId('tab-browser').setAttribute('aria-label', arrange === 'site' ? 'Open tabs by site' : 'Open tabs')
  for (const item of nav) {
    const active = item.dataset.view === view
    item.setAttribute('aria-pressed', String(active && !searching))
    const panel = byId(item.dataset.view)
    if (panel) panel.hidden = searching || !active
  }
  byId('results').hidden = !searching
  const shown = searching ? 'results' : view
  if (shown !== lastShown) {
    lastShown = shown
    const panel = searching ? byId('results') : byId(browsingTabs ? 'tab-browser' : view)
    if (panel) enter(panel, 6, 160)
  }
  if (!snapshot) return
  if (searching) renderSearch()
  else if (browsingTabs) renderTabs()
  else if (view === 'saved') renderProjects()
  else if (view === 'history') renderHistory().catch(error => report(error.message, true))
  else renderRules()
}

// Drag a group's header onto another group to reorder the real Chrome groups.
let dragged
function makeDraggable(block, heading, group) {
  heading.draggable = true
  heading.addEventListener('dragstart', event => {
    dragged = group.id
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', group.title)
    block.classList.add('dragging')
  })
  heading.addEventListener('dragend', () => {
    dragged = undefined
    for (const item of document.querySelectorAll('.dragging, .drop-before, .drop-after')) {
      item.classList.remove('dragging', 'drop-before', 'drop-after')
    }
  })
  block.addEventListener('dragover', event => {
    if (dragged === undefined || dragged === group.id) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const box = block.getBoundingClientRect()
    const after = event.clientY > box.top + Math.min(box.height / 2, 40)
    block.classList.toggle('drop-after', after)
    block.classList.toggle('drop-before', !after)
  })
  block.addEventListener('dragleave', event => {
    if (!block.contains(event.relatedTarget)) block.classList.remove('drop-before', 'drop-after')
  })
  block.addEventListener('drop', event => {
    if (dragged === undefined || dragged === group.id) return
    event.preventDefault()
    const after = block.classList.contains('drop-after')
    const groupId = dragged
    run(async () => {
      await request('moveGroup', { groupId, targetId: group.id, after })
      await refresh()
    })
  })
}

// Opens and closes a group with a short slide. Redrawing the list is skipped from the slide itself.
let skipMotion = false
async function toggleGroup(group, list, toggle) {
  const opening = Boolean(group.collapsed)
  if (!opening) {
    toggle.setAttribute('aria-expanded', 'false')
    await collapse(list)
  }
  collapsedByGroup.set(group.key, !opening)
  skipMotion = true
  renderTabs()
  skipMotion = false
  if (!opening) return
  const fresh = document.getElementById(`group-tabs-${group.key}`)
  reveal(fresh)
  fresh?.parentElement?.querySelector('.chevron')?.animate(
    [{ transform: 'rotate(-45deg)' }, { transform: 'rotate(45deg) translateY(-2px)' }],
    { duration: 150, easing: 'cubic-bezier(.2, .7, .3, 1)' })
}

function section(title, rows, group) {
  const block = element('section', '', 'list-section')
  if (group) block.dataset.flip = `g:${group.key}`
  const heading = element('div', '', 'list-heading')
  const list = element('ul', '', 'rows')
  list.append(...rows)
  const count = element('span', String(group?.tabs.length ?? rows.length), 'count')
  if (group) {
    const collapsed = group.collapsed
    list.id = `group-tabs-${group.key}`
    list.hidden = collapsed
    const toggle = button('', () => toggleGroup(group, list, toggle), 'group-toggle')
    toggle.append(element('span', '', 'chevron'), element('span', title, 'group-name'), count)
    const shade = group.native ?? group.virtual
    if (shade) heading.classList.add('colored-header', shade.color)
    toggle.dataset.groupToggle = group.key
    toggle.setAttribute('aria-expanded', String(!collapsed))
    toggle.setAttribute('aria-controls', list.id)
    toggle.setAttribute('aria-label', `${title}, ${group.tabs.length} ${group.tabs.length === 1 ? 'tab' : 'tabs'}`)
    const label = element('h3')
    label.append(toggle)
    heading.append(label)
    if (group.native && !group.foreign && arrange === 'chrome') makeDraggable(block, heading, group)
    // Close and bookmark only work on this window's tabs.
    const local = group.tabs.filter(tab => !tab.foreign)
    if (!group.foreign && local.length && (group.native || String(group.id).startsWith('site:'))) {
      const actions = groupButtons({
        title, groupId: group.native?.id, color: group.native?.color, hostname: group.native ? undefined : title
      }, local)
      if (group.native && !isSaved(group.native.id)) actions.prepend(saveGroupButton(group.native))
      heading.append(actions)
    } else {
      const extra = element('div', '', 'group-actions')
      extra.append(copyButton(title, () => group.tabs.map(tab => tab.url)))
      heading.append(extra)
    }
  } else {
    heading.append(element('h3', title), count)
  }
  block.append(heading, list)
  return block
}

function isSaved(groupId) {
  return Object.entries(snapshot.managed).some(([key, id]) => key.startsWith('project:') && id === groupId)
}

function saveGroupButton(native) {
  const name = (native.title ?? '').trim().slice(0, 50)
  const match = name && snapshot.projects.find(project => project.name.toLowerCase() === name.toLowerCase())
  const control = button(match ? 'Link' : 'Save', () => {
    // A group without a name needs one first.
    if (!name) {
      setView('saved')
      showProjectForm(true)
      savingGroupId = native.id
      projectForm.elements.color.value = native.color
      updateSelectedColor()
      return
    }
    run(async () => {
      const saved = await request('saveGroup', { groupId: native.id })
      await refresh()
      if (!saved.created) return report(`Linked to your “${saved.name}” group.`)
      report(`Saved “${saved.name}” as a group.`, false, async () => {
        await request('deleteProject', { projectId: saved.id })
        await refresh()
        report('Group removed. Its tabs are unchanged.')
      })
    })
  }, 'save-group')
  control.title = match ? `Link to your “${match.name}” group` : 'Save as group'
  control.setAttribute('aria-label', `${control.title}: ${name || 'Untitled group'}`)
  return control
}

function windowMark() {
  const mark = element('span', '', 'window-mark')
  mark.title = 'In another window'
  mark.setAttribute('role', 'img')
  mark.setAttribute('aria-label', mark.title)
  return mark
}

function linkLabel(title, detail, onClick) {
  const link = button('', onClick, 'page-link')
  link.append(element('span', title, 'page-name'), element('span', detail, 'page-detail'))
  link.title = title
  return link
}

function urlLabel(value) {
  const url = webUrl(value)
  return url ? `${url.host}${url.pathname === '/' ? '' : url.pathname}` : value
}

function favicon(source) {
  if (!/^(https?|data):/.test(source ?? '')) return element('span', '', 'favicon')
  const image = element('img', '', 'favicon')
  image.alt = ''
  image.src = source
  image.addEventListener('error', () => image.replaceWith(element('span', '', 'favicon')), { once: true })
  return image
}

let duplicateIds = new Set()
function tabRow(tab, detail) {
  const row = element('li', '', 'page-row')
  row.dataset.flip = `t:${tab.id}`
  const title = tab.title || tab.url || 'Untitled tab'
  const checkbox = element('input')
  checkbox.type = 'checkbox'
  checkbox.disabled = !webUrl(tab.url) || Boolean(tab.pendingUrl)
  checkbox.checked = selected.has(tab.id)
  checkbox.setAttribute('aria-label', `Select ${title}`)
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) selected.add(tab.id)
    else selected.delete(tab.id)
    renderSelection()
  })
  const link = linkLabel(title, detail || urlLabel(tab.url), () => run(async () => {
    await chrome.tabs.update(tab.id, { active: true })
    if (tab.foreign) await chrome.windows.update(tab.windowId, { focused: true })
  }))
  row.append(checkbox, favicon(tab.favIconUrl), link)
  if (tab.foreign) row.append(windowMark())
  if (tab.active && !tab.foreign) {
    row.classList.add('current')
    row.setAttribute('aria-current', 'true')
  }
  if (tab.pinned) row.append(element('span', 'Pinned', 'tag tag-neutral'))
  if (duplicateIds.has(tab.id)) row.append(element('span', 'Duplicate', 'tag tag-neutral'))
  return row
}

function renderScope(otherCount) {
  const control = byId('scope')
  control.hidden = !otherCount
  for (const item of control.querySelectorAll('[data-scope]')) {
    item.setAttribute('aria-pressed', String(item.dataset.scope === scope))
    if (item.dataset.scope === 'all') item.textContent = `All windows (${otherCount + 1})`
  }
  const copy = scope === 'all' ? 'Copy links to the tabs in all windows' : 'Copy links to all open tabs'
  byId('copy-all').title = copy
  byId('copy-all').setAttribute('aria-label', copy)
}

// The collapsible sections for one window's tabs, or for all of them when sorting by site.
function groupsIn(window, bySite) {
  const planned = arrange === 'rules'
    ? new Map(planGrouping(window.tabs, snapshot, 'rules').map(move => [move.tabId, move.destination]))
    : new Map()
  const nativeGroups = new Map((window.groups ?? snapshot.groups).map(group => [group.id, group]))
  const foreign = Boolean(window.windowId)
  const tabsByGroup = new Map()
  for (const tab of window.tabs) {
    if (bySite) {
      const url = webUrl(tab.url || tab.pendingUrl)
      const hostname = url && siteHostname(url)
      const id = hostname ? `site:${hostname}` : 'other'
      if (!tabsByGroup.has(id)) tabsByGroup.set(id, { id, key: id, title: hostname || 'Other tabs', tabs: [] })
      tabsByGroup.get(id).tabs.push(tab)
    } else {
      const destination = tab.groupId === -1 ? planned.get(tab.id) : undefined
      const id = destination?.key ?? tab.groupId
      const native = nativeGroups.get(id)
      const title = destination?.name || native?.title || (id === -1 ? 'Ungrouped' : 'Untitled group')
      const key = foreign ? `w${window.windowId}:${id}` : id
      if (!tabsByGroup.has(id)) tabsByGroup.set(id, { id, key, title, foreign, tabs: [], native, virtual: destination })
      tabsByGroup.get(id).tabs.push(tab)
    }
  }
  const groups = [...tabsByGroup.values()]
  // Loose tabs always come first, then groups in the order Chrome shows them.
  if (!bySite) groups.sort((left, right) => (right.id === -1) - (left.id === -1))
  if (bySite) {
    groups.sort((left, right) => left.id === 'other' ? 1 : right.id === 'other' ? -1 : left.title.localeCompare(right.title))
  }
  return groups
}

function windowLabel(text, count) {
  const row = element('div', '', 'window-label')
  const name = element('h3', text)
  name.title = text
  row.append(name, element('span', `${count} ${count === 1 ? 'tab' : 'tabs'}`))
  return row
}

function renderTabs() {
  const list = byId('tab-list')
  const focusGroup = document.activeElement?.dataset.groupToggle
  const bySite = arrange === 'site'
  const others = snapshot.others ?? []
  if (!others.length) scope = 'current'
  renderScope(others.length)
  const all = scope === 'all'
  // Sites are merged across windows. Chrome groups belong to one window, so those stay apart.
  const windows = !all ? [{ tabs: snapshot.tabs }]
    : bySite ? [{ tabs: [...snapshot.tabs, ...others.flatMap(window => window.tabs)] }]
      : [{ label: 'This window', tabs: snapshot.tabs },
        ...others.map(window => ({ ...window, label: `Other window: ${window.title}` }))]
  for (const window of windows) window.sections = groupsIn(window, bySite)
  const groups = windows.flatMap(window => window.sections)
  const keys = new Set(groups.map(group => group.key))
  for (const key of collapsedByGroup.keys()) {
    if (!keys.has(key)) collapsedByGroup.delete(key)
  }
  for (const group of groups) group.collapsed = collapsedByGroup.get(group.key) ?? group.native?.collapsed ?? false
  const allCollapsed = groups.every(group => group.collapsed)
  const toggleAll = byId('toggle-groups')
  toggleAll.hidden = groups.length < 2
  toggleAll.textContent = toggleAll.title = allCollapsed ? 'Expand all' : 'Collapse all'
  toggleAll.onclick = () => {
    for (const group of groups) collapsedByGroup.set(group.key, !allCollapsed)
    renderTabs()
  }
  duplicateIds = new Set(duplicateTabs().map(tab => tab.id))
  const before = skipMotion ? undefined : measure(list)
  list.replaceChildren(...windows.flatMap(window => [
    ...(window.label ? [windowLabel(window.label, window.tabs.length)] : []),
    ...window.sections.map(group =>
      section(group.title, group.collapsed ? [] : group.tabs.map(tab => tabRow(tab)), group))
  ]))
  if (before) flip(list, before)
  if (!groups.length) list.append(element('p', 'This window has no open tabs.', 'empty'))
  if (focusGroup) list.querySelector(`[data-group-toggle="${CSS.escape(focusGroup)}"]`)?.focus({ preventScroll: true })
  byId('tab-list-heading').textContent = bySite ? 'Tabs by site' : 'Open tabs'
  for (const item of document.querySelectorAll('[data-arrange]')) {
    item.setAttribute('aria-pressed', String(item.dataset.arrange === arrange))
  }
  byId('open-count').textContent = String(snapshot.tabs.length)
  const extras = duplicateTabs()
  const cleanup = byId('close-duplicates')
  cleanup.disabled = !extras.length
  const where = !others.length ? '' : all ? ' in all windows' : ' in this window'
  cleanup.title = extras.length
    ? `Close ${extras.length} duplicate ${extras.length === 1 ? 'tab' : 'tabs'}${where}`
    : `No duplicate tabs${where}`
  cleanup.setAttribute('aria-label', cleanup.title)
  renderSelection()
}

// The tabs that can be listed and selected under the current window filter.
function listedTabs() {
  const others = scope === 'all' ? (snapshot.others ?? []).flatMap(window => window.tabs) : []
  return [...snapshot.tabs, ...others]
}

const selectedTabs = () => listedTabs().filter(tab => selected.has(tab.id))

// Pages that are open more than once. The pinned or grouped copy is kept, the others are extras.
function duplicateSets() {
  const byUrl = new Map()
  for (const tab of listedTabs()) {
    if (!webUrl(tab.url) || tab.pendingUrl) continue
    const key = tab.url.split('#')[0]
    byUrl.set(key, [...(byUrl.get(key) ?? []), tab])
  }
  const sets = []
  for (const copies of byUrl.values()) {
    if (copies.length < 2) continue
    // This window's copy stays by default, preferring a pinned one, then a grouped one.
    const rank = tab => (tab.foreign ? 3 : 0) + (tab.pinned ? 0 : tab.groupId !== -1 ? 1 : 2)
    const keep = [...copies].sort((left, right) => rank(left) - rank(right))[0]
    const extras = copies.filter(tab => tab !== keep && !tab.pinned)
    if (extras.length) sets.push({ keep, extras })
  }
  return sets
}

const duplicateTabs = () => duplicateSets().flatMap(set => set.extras)

const windowOf = tab => (snapshot.others ?? []).find(window => window.windowId === tab.windowId)
const groupsOf = tab => tab.foreign ? windowOf(tab)?.groups ?? [] : snapshot.groups

// Where a tab lives, so two copies of one page can be told apart.
function whereIs(tab) {
  const place = tab.pinned ? 'Pinned'
    : tab.groupId === -1 ? 'Ungrouped'
    : groupsOf(tab).find(group => group.id === tab.groupId)?.title || 'a group'
  return Number.isInteger(tab.index) ? `${place}, tab ${tab.index + 1}` : place
}

// The group that your rules choose for the selected tabs, when they all agree.
function suggestedGroup() {
  const plan = new Map(planGrouping(listedTabs(), snapshot, 'rules').map(move => [move.tabId, move.destination.key]))
  const keys = new Set([...selected].map(id => plan.get(id)).filter(Boolean))
  return keys.size === 1 ? [...keys][0].replace(/^project:/, '') : undefined
}

function fillProjects(select) {
  const previous = select.value
  const options = snapshot.projects.map(project => new Option(project.name, project.id))
  select.replaceChildren(...options)
  if (options.some(option => option.value === previous)) select.value = previous
}

let trayShown = false
function renderSelection() {
  const tray = byId('selection-tray')
  const showTray = selected.size > 0
  if (showTray !== trayShown) {
    trayShown = showTray
    if (showTray) {
      tray.hidden = false
      enter(tray, 16)
    } else {
      leave(tray, 16).then(() => { if (!trayShown) tray.hidden = true })
    }
  }
  const tabs = selectedTabs()
  fillDestinations(tabs)
  const elsewhere = tabs.filter(tab => tab.foreign).length
  byId('selection-label').textContent = elsewhere
    ? `${selected.size} selected · ${elsewhere} in other windows` : `${selected.size} selected`
  byId('ungroup').disabled = !tabs.some(tab => tab.groupId !== -1)
  updateMove()
}

// Groups first, then windows. Only windows that would actually receive a tab are offered.
function fillDestinations(tabs) {
  const select = byId('move-group')
  const previous = select.value
  if (!selected.size) moveTouched = false
  const groups = element('optgroup')
  groups.label = 'Groups'
  groups.append(...snapshot.projects.map(project => new Option(project.name, project.id)))
  const windows = element('optgroup')
  windows.label = 'Windows'
  if (tabs.some(tab => tab.foreign)) windows.append(new Option('This window', 'window:this'))
  for (const window of snapshot.others ?? []) {
    if (tabs.some(tab => tab.windowId !== window.windowId || !tab.foreign)) {
      windows.append(new Option(`Other window: ${window.title}`, `window:${window.windowId}`))
    }
  }
  windows.append(new Option('New window', 'window:new'))
  select.replaceChildren(...(snapshot.projects.length ? [groups] : [new Option('Choose where to move', '')]), windows)
  const values = [...select.options].map(option => option.value)
  // A window picked for one selection is not carried over to the next.
  if (values.includes(previous) && (moveTouched || !previous.startsWith('window:'))) select.value = previous
  const suggested = suggestedGroup()
  if (suggested && !moveTouched) {
    select.value = suggested
    const option = [...select.options].find(item => item.value === suggested)
    if (option) option.textContent = `${option.textContent} · matches a rule`
  }
}

// The other windows that would be left with no tabs, and so close.
function emptiedWindows(ids) {
  return (snapshot.others ?? []).filter(window => window.tabs.every(tab => ids.has(tab.id) && !tab.pinned))
}

const closingNote = windows => windows.map(window => `This also closes the window “${window.title}”.`).join(' ')

function updateMove() {
  const destination = byId('move-group').value
  byId('move').disabled = !destination || !selectedTabs().some(tab => !tab.pinned)
  const emptied = destination ? emptiedWindows(selected).filter(window => destination !== `window:${window.windowId}`) : []
  const warning = byId('move-warning')
  warning.hidden = !emptied.length
  warning.textContent = emptied.length ? `Moving closes ${emptied.length === 1 ? `the window “${emptied[0].title}”` : `${emptied.length} windows`}.` : ''
}

function iconButton(label, icon, onClick) {
  const node = button('', onClick, `icon-button icon-${icon}`)
  node.title = label
  node.setAttribute('aria-label', label)
  node.append(element('span', '', 'action-icon'))
  return node
}

async function copyLinks(urls) {
  const links = [...new Set(urls.filter(url => webUrl(url)))]
  if (!links.length) throw new Error('There are no web pages to copy.')
  await navigator.clipboard.writeText(links.join('\n'))
  report(`Copied ${links.length} ${links.length === 1 ? 'link' : 'links'}.`)
}

function copyButton(title, urls) {
  const control = iconButton(`Copy links in ${title}`, 'copy', () => run(() => copyLinks(urls())))
  control.disabled = !urls().some(url => webUrl(url))
  return control
}

const deleteProject = project => run(async () => {
  const deleted = await request('deleteProject', { projectId: project.id })
  showProjectForm(false)
  await refresh()
  const ruleCount = deleted.rules.length
  const rules = ruleCount ? ` and ${ruleCount} ${ruleCount === 1 ? 'rule' : 'rules'}` : ''
  report(`Deleted “${project.name}”${rules}. Your tabs were not changed.`, false, async () => {
    await request('restoreProject', { deleted })
    await refresh()
    report(`Restored “${project.name}”.`)
  })
})

function renderProjects() {
  const list = byId('project-list')
  list.replaceChildren()
  if (!snapshot.projects.length) {
    list.append(element('p', 'Create a group, then move tabs into it or point rules at it.', 'empty'))
    return
  }
  for (const project of snapshot.projects) {
    const block = element('section', '', 'surface project')
    const heading = element('div', '', `project-heading colored-header ${project.color}`)
    const open = snapshot.tabs.filter(tab => tab.groupId === snapshot.managed[`project:${project.id}`])
    heading.append(element('h3', project.name))
    if (open.length) {
      const count = element('span', String(open.length), 'count')
      count.title = `${open.length} open ${open.length === 1 ? 'tab' : 'tabs'}`
      heading.append(count)
    }
    const actions = open.length
      ? groupButtons({ title: project.name, groupId: open[0].groupId, color: project.color }, open)
      : element('div', '', 'group-actions')
    actions.prepend(
      iconButton(`Edit ${project.name}`, 'edit', () => showProjectForm(true, project)),
      iconButton(`Delete ${project.name}`, 'trash', () => deleteProject(project))
    )
    heading.append(actions)
    block.append(heading)
    list.append(block)
  }
}

const examples = {
  domain: 'github.com\ngitlab.com',
  prefix: 'https://github.com/example/project/\nhttps://gitlab.com/example/project/',
  title: 'Pull request\nMerge request'
}

const groupActionLabels = { close: 'Close tabs', bookmark: 'Bookmark pages' }

function groupButtons(source, tabs) {
  const actions = element('div', '', 'group-actions')
  actions.append(copyButton(source.title, () => tabs.map(tab => tab.url)))
  for (const [action, label] of Object.entries(groupActionLabels)) {
    const control = button('', () => run(async () => {
      const { tabs: openTabs } = await request('snapshot')
      const pages = openTabs.filter(tab => {
        if (source.groupId !== undefined) return tab.groupId === source.groupId
        const url = webUrl(tab.url || tab.pendingUrl)
        return url && siteHostname(url) === source.hostname
      })
      if (!pages.some(tab => eligibleForGroupAction(tab, action))) {
        throw new Error('No pages are currently available for this action.')
      }
      openGroupAction(action, source, pages)
    }), `icon-button icon-${action}`)
    control.dataset.groupAction = action
    control.title = label
    control.setAttribute('aria-label', `${label} in ${source.title}`)
    control.disabled = !tabs.some(tab => eligibleForGroupAction(tab, action))
    control.append(element('span', '', 'action-icon'))
    actions.append(control)
  }
  return actions
}

function eligibleForGroupAction(tab, action) {
  return Boolean(webUrl(tab.url)) && !tab.pendingUrl && (action !== 'close' || !tab.pinned)
}

// One duplicated page: tick the copies to close. At least one copy always stays.
function duplicateChoice({ keep, extras }, index) {
  const copies = [keep, ...extras].sort((left, right) =>
    Number(Boolean(left.foreign)) - Number(Boolean(right.foreign)) || (left.index ?? 0) - (right.index ?? 0))
  const block = element('div', '', 'dup-set')
  const head = element('div', '', 'page-content')
  head.append(element('span', keep.title || keep.url, 'page-name'), element('span', urlLabel(keep.url), 'page-detail'))
  block.append(head)
  const rows = copies.map(tab => {
    const row = element('label', '', 'page-option')
    const box = element('input')
    box.type = 'checkbox'
    box.name = 'tabIds'
    box.value = tab.id
    box.checked = tab.id !== keep.id && !tab.pinned
    const where = element('span', '', 'page-content')
    where.append(element('span', whereIs(tab), 'page-name'))
    if (scope === 'all') {
      where.append(element('span', tab.foreign ? `Other window: ${windowOf(tab)?.title}` : 'This window', 'page-detail'))
    }
    row.append(box, where, element('span', '', 'tag tag-neutral'))
    block.append(row)
    return { tab, row, box }
  })
  const refresh = () => {
    const closing = rows.filter(item => item.box.checked).length
    for (const { tab, row, box } of rows) {
      // The last copy that is not ticked can't be ticked, so the page is never closed completely.
      box.disabled = Boolean(tab.pinned) || (!box.checked && closing === rows.length - 1)
      const badge = row.querySelector('.tag')
      badge.textContent = box.checked ? 'Closes' : 'Stays open'
      badge.classList.toggle('tag-keep', !box.checked)
      row.classList.toggle('closing', box.checked)
    }
  }
  block.addEventListener('change', refresh)
  refresh()
  return block
}

function openGroupAction(action, source, tabs) {
  report('')
  groupAction = { action, source, tabs }
  byId('group-action-heading').textContent = source.heading ?? groupActionLabels[action]
  byId('group-action-details').textContent = source.details ?? (action === 'bookmark'
    ? `Add selected pages from “${source.title}” to your Chrome bookmarks.`
    : `Close selected tabs in “${source.title}”.`)
  const hasSelection = tabs.some(tab => selected.has(tab.id))
  const list = byId('group-action-list')
  byId('check-all-pages').closest('.check-all').hidden = Boolean(source.sets)
  if (source.sets) {
    list.replaceChildren(...source.sets.map(duplicateChoice))
    updateGroupChecklist()
    groupDialog.showModal()
    return
  }
  list.replaceChildren(...tabs.map(tab => {
    const choice = element('label', '', 'page-option')
    const checkbox = element('input')
    checkbox.type = 'checkbox'
    checkbox.name = 'tabIds'
    checkbox.value = tab.id
    checkbox.disabled = !eligibleForGroupAction(tab, action)
    checkbox.checked = !checkbox.disabled && (!hasSelection || selected.has(tab.id))
    const title = tab.title || tab.url || 'Untitled tab'
    const details = element('span', '', 'page-content')
    const where = tab.foreign ? `Other window: ${windowOf(tab)?.title} · ` : ''
    details.append(element('span', title, 'page-name'), element('span', `${where}${urlLabel(tab.url)}`, 'page-detail'))
    choice.append(checkbox, details)
    return choice
  }))
  updateGroupChecklist()
  groupDialog.showModal()
}

function updateGroupChecklist() {
  const entries = [...groupForm.querySelectorAll('input[name="tabIds"]:not(:disabled)')]
  const count = entries.filter(entry => entry.checked).length
  const checkAll = byId('check-all-pages')
  checkAll.checked = count > 0 && count === entries.length
  checkAll.indeterminate = count > 0 && count < entries.length
  byId('group-selection-count').textContent = groupAction.source.sets
    ? `${count} will close`
    : `${count} of ${entries.length} selected`
  const confirm = byId('confirm-group-action')
  confirm.disabled = count === 0
  confirm.textContent = groupActionLabels[groupAction.action]
  warnAboutWindows()
}

// Another window closes with its last tab, so say which ones before the person confirms.
function warnAboutWindows() {
  const ids = new Set(new FormData(groupForm).getAll('tabIds').map(Number))
  const emptied = groupAction.source.sets || groupAction.source.across ? emptiedWindows(ids) : []
  const warning = byId('window-warning')
  warning.hidden = !emptied.length
  warning.textContent = closingNote(emptied)
}

function showProjectForm(open, project) {
  savingGroupId = undefined
  projectForm.hidden = !open
  byId('new-project').setAttribute('aria-expanded', String(open))
  if (!open) return
  editingProject = project
  projectForm.reset()
  projectForm.elements.name.value = project?.name ?? ''
  projectForm.elements.color.value = project?.color ?? 'blue'
  updateSelectedColor()
  byId('project-form-heading').textContent = project ? 'Edit group' : 'New group'
  byId('submit-project').textContent = project ? 'Save changes' : 'Create group'
  byId('project-group-field').hidden = !project
  if (project) {
    const key = `project:${project.id}`
    const linked = snapshot.managed[key]
    const claimed = new Set(Object.entries(snapshot.managed)
      .filter(([name]) => name.startsWith('project:') && name !== key)
      .map(([, groupId]) => groupId))
    const groups = snapshot.groups.filter(group => !claimed.has(group.id))
    projectForm.elements.groupId.replaceChildren(
      new Option(linked === undefined ? 'Match by name' : 'Keep current link', ''),
      ...groups.map(group => {
        const count = snapshot.tabs.filter(tab => tab.groupId === group.id).length
        const name = group.title || 'Untitled group'
        return new Option(`${name} · ${count} ${count === 1 ? 'tab' : 'tabs'}`, group.id)
      })
    )
  }
  projectForm.elements.name.focus()
}

function updateSelectedColor() {
  byId('selected-color').textContent = projectForm.querySelector('input[name="color"]:checked').ariaLabel
}

function showRuleForm(open) {
  ruleForm.hidden = !open
  byId('new-rule').setAttribute('aria-expanded', String(open))
  if (open) ruleForm.elements.name.focus()
}

function openRule(rule) {
  if (!snapshot.projects.length) {
    setView('saved')
    showProjectForm(true)
    report('Create a destination group first.')
    return
  }
  editingRule = rule?.id
  fillProjects(ruleForm.elements.projectId)
  ruleForm.elements.name.value = rule?.name ?? ''
  ruleForm.elements.type.value = rule?.type ?? 'domain'
  ruleForm.elements.patterns.value = rule ? rulePatterns(rule).join('\n') : ''
  ruleForm.elements.patterns.placeholder = examples[ruleForm.elements.type.value]
  ruleForm.elements.projectId.value = rule?.projectId ?? snapshot.projects[0].id
  showRuleForm(true)
}

// Groups this window's loose tabs that the rule matches, even when the rule is off.
function runRule(rule) {
  return run(async () => {
    const plan = planGrouping(snapshot.tabs, { projects: snapshot.projects, rules: [{ ...rule, enabled: true }] }, 'rules')
    const project = snapshot.projects.find(item => item.id === rule.projectId)
    if (!plan.length) return report(`No loose tabs in this window match “${rule.name}”.`)
    const { count, undo } = await request('moveTabs', { ids: plan.map(move => move.tabId), destination: rule.projectId })
    await refresh()
    if (!count) return report(`No loose tabs in this window match “${rule.name}”.`)
    report(`Moved ${count} ${count === 1 ? 'tab' : 'tabs'} to ${project.name}.`, false, async () => {
      const restored = await request('undoMove', { undo })
      await refresh()
      report(`Moved ${restored} ${restored === 1 ? 'tab' : 'tabs'} back.`)
    })
  })
}

function renderRules() {
  fillProjects(ruleForm.elements.projectId)
  const list = byId('rule-list')
  list.replaceChildren()
  if (!snapshot.rules.length) list.append(element('p', 'Add a rule to send matching tabs to a group.', 'empty'))
  snapshot.rules.forEach((rule, index) => {
    const project = snapshot.projects.find(project => project.id === rule.projectId)
    const type = { domain: 'Domain', prefix: 'URL starts with', title: 'Title contains' }[rule.type]
    const block = element('section', '', 'list-section rule')
    const heading = element('div', '', rule.enabled && project ? `list-heading colored-header ${project.color}` : 'list-heading off')
    heading.append(element('h3', rule.name))
    const update = action => run(async () => {
      await request('updateRule', { id: rule.id, action })
      if (action === 'delete' && editingRule === rule.id) showRuleForm(false)
      await refresh()
    })
    const up = iconButton(`Move ${rule.name} up`, 'up', () => update('up'))
    up.disabled = index === 0
    const play = iconButton(`Run ${rule.name}: group the matching tabs now`, 'play', () => runRule(rule))
    play.disabled = !project
    const actions = element('div', '', 'group-actions')
    actions.append(
      play,
      iconButton(`Edit ${rule.name}`, 'edit', () => openRule(rule)),
      iconButton(`${rule.enabled ? 'Disable' : 'Enable'} ${rule.name}`, 'power', () => update('toggle')),
      up,
      iconButton(`Delete ${rule.name}`, 'trash', () => update('delete'))
    )
    heading.append(actions)
    const destination = element('span', '', 'rule-destination')
    if (project) destination.append(element('span', '', `dot ${project.color}`), element('span', project.name))
    if (!rule.enabled) destination.append(element('span', 'Off', 'tag tag-neutral'))
    const meta = element('div', '', 'rule-meta muted')
    meta.append(element('span', type), destination)
    const patterns = element('ul', '', 'rule-patterns')
    patterns.append(...rulePatterns(rule).map(pattern => element('li', pattern)))
    const body = element('div', '', 'rule-body')
    body.append(meta, patterns)
    block.append(heading, body)
    list.append(block)
  })
}

function renderSearch() {
  const score = pageSearch(search.value)
  const siteNames = new Map(Object.entries(snapshot.siteNames))
  const nameFor = page => siteNames.get(webUrl(page.url)?.host)
  const matching = tabs => tabs.map(tab => ({ tab, score: score({ ...tab, siteName: nameFor(tab) }) }))
    .filter(match => match.score).sort((left, right) => right.score - left.score)
    .map(({ tab }) => {
      const row = tabRow(tab, [nameFor(tab), urlLabel(tab.url)].filter(Boolean).join(' · '))
      row.querySelector('input').remove()
      return row
    })
  const results = byId('result-list')
  results.replaceChildren()
  const open = matching(snapshot.tabs)
  if (open.length) results.append(section('Open tabs', open))
  for (const window of snapshot.others ?? []) {
    const rows = matching(window.tabs)
    if (rows.length) results.append(section(`Other window: ${window.title}`, rows))
  }
  if (!results.children.length) results.append(element('p', 'No open tabs match your search.', 'empty'))
  byId('site-search-tools').hidden = !unindexedSites().length
}

function unindexedSites() {
  const sites = new Set()
  for (const tab of snapshot.tabs) {
    const url = webUrl(tab.url)
    if (url && !tab.pendingUrl && !Object.hasOwn(snapshot.siteNames, url.host)) {
      sites.add(`${url.protocol}//${url.hostname}/*`)
    }
  }
  return [...sites]
}

async function refresh(tabsOnly = false) {
  const version = ++refreshVersion
  const next = await request('snapshot')
  if (version !== refreshVersion) return
  snapshot = next
  if (!snapshot.others?.length) scope = 'current'
  const open = new Set(listedTabs().filter(tab => webUrl(tab.url) && !tab.pendingUrl).map(tab => tab.id))
  for (const id of selected) if (!open.has(id)) selected.delete(id)
  if (!tabsOnly || (view !== 'rules' && view !== 'history') || search.value.trim()) renderView()
}

for (const item of nav) item.addEventListener('click', () => setView(item.dataset.view))
search.addEventListener('input', renderView)
byId('index-sites').addEventListener('click', () => run(async () => {
  const origins = unindexedSites()
  if (!origins.length) return
  if (!await chrome.permissions.request({ permissions: ['scripting'], origins })) {
    report('Site-name lookup needs access to the open websites.', true)
    return
  }
  const count = await request('indexSites')
  await refresh()
  report(count ? `Found ${count} ${count === 1 ? 'site name' : 'site names'}.` : 'No additional site names were found.')
}))
for (const item of document.querySelectorAll('[data-arrange]')) {
  item.addEventListener('click', () => {
    arrange = item.dataset.arrange
    localStorage.setItem('arrange', arrange)
    if (snapshot) renderTabs()
  })
}

byId('ungroup').addEventListener('click', () => run(async () => {
  const { count, undo } = await request('ungroupTabs', { ids: [...selected] })
  selected.clear()
  await refresh()
  if (!count) throw new Error('The selected tabs are not in a group.')
  report(`Removed ${count} ${count === 1 ? 'tab' : 'tabs'} from ${count === 1 ? 'its group' : 'their groups'}.`, false, async () => {
    const restored = await request('undoMove', { undo })
    await refresh()
    report(`Put ${restored} ${restored === 1 ? 'tab' : 'tabs'} back.`)
  })
}))
byId('copy-all').addEventListener('click', () => run(() => {
  const others = scope === 'all' ? (snapshot.others ?? []).flatMap(window => window.tabs) : []
  return copyLinks([...snapshot.tabs, ...others].map(tab => tab.url))
}))
for (const item of document.querySelectorAll('[data-scope]')) {
  item.addEventListener('click', () => {
    scope = item.dataset.scope
    if (!snapshot) return
    // Tabs that are no longer listed can't stay selected.
    const listed = new Set(listedTabs().map(tab => tab.id))
    for (const id of selected) if (!listed.has(id)) selected.delete(id)
    renderTabs()
  })
}
byId('copy-selected').addEventListener('click', () => run(() =>
  copyLinks(selectedTabs().map(tab => tab.url))))
byId('move').addEventListener('click', () => run(async () => {
  const destination = byId('move-group').value
  const { count, undo } = await request('moveTabs', { ids: [...selected], destination })
  const projectName = destination === 'window:this' ? 'this window'
    : destination === 'window:new' ? 'a new window'
      : destination.startsWith('window:') ? 'the other window'
        : snapshot.projects.find(project => project.id === destination)?.name
  selected.clear()
  await refresh()
  if (!count) throw new Error('Those tabs are already there.')
  report(`Moved ${count} ${count === 1 ? 'tab' : 'tabs'} to ${projectName}.`, false, async () => {
    const restored = await request('undoMove', { undo })
    await refresh()
    report(`Moved ${restored} ${restored === 1 ? 'tab' : 'tabs'} back.`)
  })
}))
byId('clear-selection').addEventListener('click', () => {
  selected.clear()
  renderTabs()
})

byId('new-project').addEventListener('click', () => {
  showProjectForm(projectForm.hidden || Boolean(editingProject))
})
byId('cancel-project').addEventListener('click', () => {
  showProjectForm(false)
  byId('new-project').focus()
})
projectForm.addEventListener('change', event => {
  if (event.target.name === 'color') updateSelectedColor()
})
projectForm.addEventListener('submit', event => {
  event.preventDefault()
  run(async () => {
    const { name, color, groupId } = Object.fromEntries(new FormData(projectForm))
    const editing = editingProject
    const saving = savingGroupId
    if (saving !== undefined) {
      const saved = await request('saveGroup', { groupId: saving, name, color })
      projectForm.reset()
      updateSelectedColor()
      showProjectForm(false)
      await refresh()
      setView('open')
      report(saved.created ? `Saved “${saved.name}” as a group.` : `Linked to your “${saved.name}” group.`)
      return
    }
    const failures = editing ? await request('editProject', {
      projectId: editing.id, name, color, groupId: groupId ? Number(groupId) : undefined
    }) : await request('createProject', { name, color })
    projectForm.reset()
    updateSelectedColor()
    showProjectForm(false)
    await refresh()
    byId('new-project').focus()
    if (!editing) report('Group created.')
    else report(failures ? 'Group updated. Some open groups could not be updated.' : 'Group updated.', failures > 0)
  })
})

byId('new-rule').addEventListener('click', () => openRule())
byId('cancel-rule').addEventListener('click', () => {
  showRuleForm(false)
  byId('new-rule').focus()
})
ruleForm.elements.type.addEventListener('change', () => {
  ruleForm.elements.patterns.placeholder = examples[ruleForm.elements.type.value]
})
ruleForm.addEventListener('submit', event => {
  event.preventDefault()
  run(async () => {
    const input = { ...Object.fromEntries(new FormData(ruleForm)), id: editingRule }
    await request('saveRule', { input })
    showRuleForm(false)
    await refresh()
    report('Rule saved. Choose View: Rules to see where your tabs land.')
  })
})
for (const dialog of [groupDialog]) {
  dialog.addEventListener('close', () => { dialog.querySelector('.dialog-status').textContent = '' })
}
byId('cancel-group-action').addEventListener('click', () => groupDialog.close())
groupForm.addEventListener('change', event => {
  if (event.target.id === 'check-all-pages') {
    for (const checkbox of groupForm.querySelectorAll('input[name="tabIds"]:not(:disabled)')) {
      checkbox.checked = event.target.checked
    }
  }
  updateGroupChecklist()
})
groupForm.addEventListener('submit', event => {
  event.preventDefault()
  run(async () => {
    const { action, source, tabs } = groupAction
    if (action === 'bookmark' && !chrome.bookmarks &&
        !await chrome.permissions.request({ permissions: ['bookmarks'] })) {
      report('Bookmark access was declined. Your tabs are still open.', true)
      return
    }
    const ids = new Set(new FormData(groupForm).getAll('tabIds').map(Number))
    const selection = tabs.filter(tab => ids.has(tab.id)).map(({ id, url, groupId }) => ({ id, url, groupId }))
    if (source.sets || source.across) {
      const { closed, undo } = await request(source.sets ? 'closeDuplicates' : 'closeSelected', { selection })
      groupDialog.close()
      selected.clear()
      await refresh()
      const short = closed === selection.length ? String(closed) : `${closed} of ${selection.length}`
      const kind = source.sets ? 'duplicate ' : ''
      report(`Closed ${short} ${kind}${selection.length === 1 ? 'tab' : 'tabs'}.`, false, async () => {
        const restored = await request('restoreClosed', { undo })
        await refresh()
        report(`Reopened ${restored} ${restored === 1 ? 'tab' : 'tabs'}.`)
      })
      return
    }
    const result = await request('groupAction', { action, source, selection })
    groupDialog.close()
    await refresh()
    const note = result.available < selection.length ? ' Some tabs changed or closed.' : ''
    if (action === 'bookmark') report(result.added
      ? `Added ${result.added} to Chrome bookmarks.${note}`
      : `The available pages are already bookmarked in this folder.${note}`)
    else {
      const closed = result.closed === selection.length ? String(result.closed) : `${result.closed} of ${selection.length}`
      report(`Closed ${closed} ${selection.length === 1 ? 'tab' : 'tabs'}.`)
    }
  })
})
async function reopen(groups) {
  const { restored, skipped } = await request('reopen', { groups })
  await refresh()
  const already = skipped ? ` ${skipped} already open.` : ''
  if (restored) report(`Reopened ${restored} ${restored === 1 ? 'tab' : 'tabs'}.${already}`)
  else report(skipped ? 'Those pages are already open.' : 'There was nothing to reopen.')
}

function whenLabel(time) {
  const date = new Date(time)
  const startOfDay = value => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const days = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86400000)
  const hour = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (days === 0) return `Today, ${hour}`
  if (days === 1) return `Yesterday, ${hour}`
  return `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${hour}`
}

const colorOf = group => GROUP_COLORS.includes(group.color) ? group.color : 'grey'
const tabCount = count => `${count} ${count === 1 ? 'tab' : 'tabs'}`

// A collapsible header with a title, a second line, and optional color dots.
function historyHeading({ color, title, subtitle, dots = [] }, rows) {
  const heading = element('div', '', `list-heading tall${color ? ` colored-header ${color}` : ''}`)
  const toggle = button('', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true'
    toggle.setAttribute('aria-expanded', String(open))
    rows.hidden = !open
  }, 'group-toggle')
  const text = element('span', '', 'heading-text')
  text.append(element('span', title, 'group-name'), element('span', subtitle, 'heading-sub'))
  toggle.append(element('span', '', 'chevron'), text)
  if (dots.length) {
    const strip = element('span', '', 'dots')
    strip.append(...dots.slice(0, 6).map(dot => element('span', '', `dot ${dot}`)))
    toggle.append(strip)
  }
  toggle.setAttribute('aria-expanded', 'false')
  const label = element('h3')
  label.append(toggle)
  heading.append(label)
  return heading
}

function closedCard(group) {
  const title = group.title || 'Untitled group'
  const block = element('section', '', 'list-section')
  const rows = element('ul', '', 'rows')
  rows.hidden = true
  rows.append(...group.tabs.map(page => {
    const row = element('li', '', 'page-row')
    const details = element('div', '', 'page-content')
    details.append(element('span', page.title, 'page-name'), element('span', urlLabel(page.url), 'page-detail'))
    row.append(details)
    return row
  }))
  const heading = historyHeading({
    color: colorOf(group), title, subtitle: `${tabCount(group.tabs.length)} · closed ${whenLabel(group.closedAt).replace(/^(Today|Yesterday)/, word => word.toLowerCase())}`
  }, rows)
  const actions = element('div', '', 'group-actions')
  actions.append(
    iconButton(`Reopen ${title}`, 'reopen', () => run(() => reopen([group]))),
    copyButton(title, () => group.tabs.map(page => page.url)),
    iconButton(`Remove ${title} from history`, 'close', () => run(async () => {
      await request('forget', { kind: 'closed', key: group.key })
      await renderHistory()
    }))
  )
  heading.append(actions)
  block.append(heading, rows)
  return block
}

function sessionCard(session) {
  const when = whenLabel(session.at)
  const block = element('section', '', 'list-section')
  const rows = element('ul', '', 'rows')
  rows.hidden = true
  rows.append(...session.groups.map(group => {
    const title = group.title || 'Untitled group'
    const row = element('li', '', 'page-row session-row')
    const details = element('div', '', 'page-content')
    details.append(element('span', title, 'page-name'), element('span', tabCount(group.tabs.length), 'page-detail'))
    row.append(element('span', '', `dot ${colorOf(group)}`), details,
      iconButton(`Reopen ${title}`, 'reopen', () => run(() => reopen([group]))))
    return row
  }))
  const names = session.groups.map(group => group.title || 'Untitled').join(', ')
  const total = session.groups.reduce((sum, group) => sum + group.tabs.length, 0)
  const heading = historyHeading({
    title: when, subtitle: `${names} · ${tabCount(total)}`, dots: session.groups.map(colorOf)
  }, rows)
  const actions = element('div', '', 'group-actions')
  actions.append(
    iconButton(`Reopen all groups from ${when}`, 'reopen', () => run(() => reopen(session.groups))),
    iconButton(`Remove ${when} from history`, 'close', () => run(async () => {
      await request('forget', { kind: 'session', key: session.id })
      await renderHistory()
    }))
  )
  heading.append(actions)
  block.append(heading, rows)
  return block
}

function sectionLabel(text, withClear) {
  const row = element('div', '', 'label-row')
  row.append(element('p', text, 'list-label'))
  if (withClear) {
    const clear = iconButton('Clear history', 'trash', () => run(async () => {
      await request('forget', { kind: 'all' })
      await renderHistory()
      report('History cleared.')
    }))
    clear.classList.add('quiet')
    row.append(clear)
  }
  return row
}

async function renderHistory() {
  const version = ++historyVersion
  const { closed, sessions } = await request('history')
  if (version !== historyVersion || view !== 'history') return
  const list = byId('history-list')
  list.replaceChildren()
  if (!closed.length && !sessions.length) {
    list.append(element('p', 'Closed groups and your last sessions appear here automatically.', 'empty'))
    return
  }
  if (closed.length) list.append(sectionLabel('Recently closed groups', true), ...closed.map(closedCard))
  if (sessions.length) list.append(sectionLabel('Last sessions', !closed.length), ...sessions.map(sessionCard))
}

byId('dismiss-toast').addEventListener('click', () => {
  clearTimeout(statusTimer)
  hideToast()
})
byId('undo').addEventListener('click', () => {
  const action = undoAction
  if (action) run(action)
})
byId('move-group').addEventListener('change', () => {
  moveTouched = true
  updateMove()
})
byId('close-selected').addEventListener('click', () => {
  const tabs = selectedTabs()
  openGroupAction('close', {
    title: 'selection',
    across: true,
    heading: 'Close selected tabs',
    details: `Close ${tabs.length === 1 ? 'this tab' : `these ${tabs.length} tabs`}. Pinned tabs are kept.`
  }, tabs)
})
byId('close-duplicates').addEventListener('click', () => run(async () => {
  const sets = duplicateSets()
  if (!sets.length) throw new Error('There are no duplicate tabs.')
  openGroupAction('close', {
    title: 'duplicates',
    heading: 'Close duplicate tabs',
    details: `These pages are open more than once${scope === 'all' ? ' across your windows' : ''}. Tick the copies to close. At least one copy of each page stays open.`,
    sets
  }, sets.flatMap(set => [set.keep, ...set.extras]))
}))
byId('export-backup').addEventListener('click', () => {
  const file = new Blob([JSON.stringify(exportBackup(snapshot), null, 2)], { type: 'application/json' })
  const link = element('a')
  link.href = URL.createObjectURL(file)
  link.download = 'matome-backup.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  report('Exported your groups and rules.')
})
byId('import-backup').addEventListener('click', () => byId('import-file').click())
byId('import-file').addEventListener('change', () => run(async () => {
  const input = byId('import-file')
  const file = input.files[0]
  input.value = ''
  if (!file) return
  if (file.size > 1_000_000) throw new Error('That file is too large to import.')
  let data
  try {
    data = JSON.parse(await file.text())
  } catch {
    throw new Error('This file is not a Matome backup.')
  }
  const { groups, rules, skipped } = await request('importBackup', { data })
  await refresh()
  report(`Imported ${groups} ${groups === 1 ? 'group' : 'groups'} and ${rules} ${rules === 1 ? 'rule' : 'rules'}.${skipped ? ` Skipped ${skipped}.` : ''}`)
}))
function scheduleRefresh(tabsOnly) {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => refresh(tabsOnly).catch(error => report(error.message, true)), 150)
}

// Changes in any window matter: other windows are listed and searched too.
const changed = () => scheduleRefresh(true)
for (const event of [chrome.tabs.onCreated, chrome.tabs.onUpdated, chrome.tabs.onRemoved, chrome.tabs.onActivated,
  chrome.tabs.onMoved, chrome.tabs.onAttached, chrome.tabs.onDetached, chrome.tabGroups.onUpdated]) {
  event.addListener(changed)
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  if (changes.organizer) scheduleRefresh(false)
  else if (changes.memory && view === 'history' && !search.value.trim()) renderHistory().catch(error => report(error.message, true))
})
await refresh().catch(error => report(error.message, true))
