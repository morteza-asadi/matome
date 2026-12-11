function searchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .toLowerCase()
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function pageSearch(query) {
  const phrase = searchText(query)
  const terms = phrase.split(' ')
  return ({ title, url, siteName, project, tags = [] }) => {
    if (!phrase) return 0
    const pageTitle = searchText(title)
    if (pageTitle === phrase) return 4
    if (pageTitle.startsWith(phrase)) return 3
    if (pageTitle.includes(phrase)) return 2
    const text = [pageTitle, searchText(siteName), searchText(url), searchText(project), ...tags.map(searchText)].join(' ')
    return terms.every(term => text.includes(term)) ? 1 : 0
  }
}
