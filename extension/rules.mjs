export function webUrl(value) {
  try {
    const url = new URL(value)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url
  } catch {
    return null
  }
  return null
}

export function siteHostname(url) {
  return url.hostname.replace(/\.$/, '')
}

export function normalizePattern(type, value) {
  const pattern = String(value ?? '').trim()
  if (!pattern) throw new Error('Enter a match pattern.')

  if (type === 'domain') {
    // A pasted address such as https://example.com/ is read as its domain.
    const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(pattern) ? webUrl(pattern)
      : /[/?#]/.test(pattern) ? webUrl(`https://${pattern}`) : null
    if (address && (address.pathname !== '/' || address.search || address.hash)) {
      throw new Error('A domain rule matches a whole site. Enter just the domain, or choose "URL starts with" to match part of a site.')
    }
    const host = (address ? address.hostname : pattern).replace(/^\./, '').replace(/\.$/, '').toLowerCase()
    const url = webUrl(`https://${host}`)
    const labels = url?.hostname.split('.')
    if (/[^\p{L}\p{M}\p{N}.-]/u.test(host) || !labels ||
        labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      throw new Error('Enter a domain such as example.com.')
    }
    return url.hostname
  }
  if (type === 'prefix') {
    const url = webUrl(pattern)
    if (!url || url.username || url.password) {
      throw new Error('Enter a URL starting with https:// or http://.')
    }
    return url.href
  }
  if (type === 'title') return pattern
  throw new Error('Choose a rule type.')
}

export function normalizePatterns(type, value) {
  const lines = String(value ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (!lines.length) throw new Error('Enter at least one match value.')
  return [...new Set(lines.map(line => normalizePattern(type, line)))]
}

export function rulePatterns(rule) {
  return rule.patterns ?? [rule.pattern]
}

function matches(type, pattern, tab, url) {
  if (type === 'domain') {
    const host = siteHostname(url)
    return host === pattern || host.endsWith(`.${pattern}`)
  }
  if (type === 'prefix') return url.href.startsWith(pattern)
  return type === 'title' && (tab.title ?? '').toLowerCase().includes(pattern.toLowerCase())
}

export function planGrouping(tabs, state, mode) {
  const projects = new Map(state.projects.map(project => [project.id, project]))
  const rules = mode === 'website' ? [] : state.rules
    .filter(rule => rule.enabled && projects.has(rule.projectId))
    .map(rule => ({ ...rule, patterns: rulePatterns(rule) }))
  const moves = []
  for (const tab of tabs) {
    const url = webUrl(tab.url)
    if (!url || tab.pendingUrl || tab.pinned || tab.groupId !== -1 || tab.incognito) continue

    let rule
    let matchedPattern
    for (const candidate of rules) {
      matchedPattern = candidate.patterns.find(pattern => matches(candidate.type, pattern, tab, url))
      if (matchedPattern === undefined) continue
      rule = candidate
      break
    }
    const project = rule && projects.get(rule.projectId)
    if (!project && mode !== 'website') continue
    const hostname = siteHostname(url)
    const destination = mode === 'website'
      ? { key: `site:${hostname}`, name: hostname, color: 'grey' }
      : { key: `project:${project.id}`, name: project.name, color: project.color }
    moves.push({
      tabId: tab.id,
      url: tab.url,
      title: tab.title || tab.url,
      destination,
      reason: mode === 'website' ? 'Website' : rule.name,
      matchedPattern: rule?.patterns.length > 1 ? matchedPattern : null
    })
  }
  return moves
}
