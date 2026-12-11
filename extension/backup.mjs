import { normalizePatterns, rulePatterns } from './rules.mjs'

const APP = 'matome'

export const GROUP_COLORS = ['blue', 'cyan', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'grey']

export function exportBackup(state) {
  const names = new Map(state.projects.map(project => [project.id, project.name]))
  return {
    app: APP,
    version: 1,
    groups: state.projects.map(({ name, color }) => ({ name, color })),
    rules: state.rules.map(rule => ({
      name: rule.name,
      type: rule.type,
      patterns: rulePatterns(rule),
      enabled: rule.enabled,
      group: names.get(rule.projectId) ?? null
    }))
  }
}

// Adds groups and rules from a backup. Existing groups with the same name are kept as they are.
export function mergeBackup(state, data, makeId) {
  if (data?.app !== APP || !Array.isArray(data.groups) || !Array.isArray(data.rules)) {
    throw new Error('This file is not a Matome backup.')
  }
  if (data.groups.length > 200 || data.rules.length > 500) throw new Error('This backup is too large to import.')
  const result = { groups: 0, rules: 0, skipped: 0 }
  const byName = new Map(state.projects.map(project => [project.name.toLowerCase(), project]))
  for (const item of data.groups) {
    const name = String(item?.name ?? '').trim()
    if (!name || name.length > 50) {
      result.skipped++
      continue
    }
    if (byName.has(name.toLowerCase())) continue
    const project = { id: makeId(), name, color: GROUP_COLORS.includes(item.color) ? item.color : 'blue' }
    state.projects.push(project)
    byName.set(name.toLowerCase(), project)
    result.groups++
  }
  for (const item of data.rules) {
    try {
      const name = String(item?.name ?? '').trim()
      const project = byName.get(String(item?.group ?? '').trim().toLowerCase())
      if (!name || name.length > 60 || !project) throw new Error('Skipped')
      const patterns = normalizePatterns(item.type, Array.isArray(item.patterns) ? item.patterns.join('\n') : '')
      const duplicate = state.rules.some(rule => rule.projectId === project.id && rule.type === item.type &&
        JSON.stringify(rulePatterns(rule)) === JSON.stringify(patterns))
      if (duplicate) continue
      state.rules.push({
        id: makeId(), name, type: item.type, patterns, projectId: project.id, enabled: item.enabled !== false
      })
      result.rules++
    } catch {
      result.skipped++
    }
  }
  return result
}
