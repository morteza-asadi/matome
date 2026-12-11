import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pageSearch } from '../extension/search.mjs'

test('page titles rank above site and URL matches', () => {
  const score = pageSearch('GitHub')
  assert.equal(score({ title: 'GitHub', url: 'https://code.example/' }), 4)
  assert.equal(score({ title: 'GitHub Issues', url: 'https://code.example/' }), 3)
  assert.equal(score({ title: 'Open GitHub issues', url: 'https://code.example/' }), 2)
  assert.equal(score({ title: 'Issues', url: 'https://github.com/org/repo/issues' }), 1)
  assert.equal(score({ title: 'GitLab' }), 0)
})

test('multi-word searches can match across titles, site names, projects, and tags', () => {
  const page = { title: 'Café search', url: 'https://docs.example.com/', project: 'Code', tags: ['read later'] }
  assert.equal(pageSearch('cafe example.com')(page), 1)
  assert.equal(pageSearch('search code #read-later')(page), 1)
  assert.equal(pageSearch('search missing')(page), 0)
})

test('a published site name is searchable when it differs from the title and address', () => {
  const page = { title: 'Help Center', url: 'https://support.example.net/article', siteName: 'Northstar Studio' }
  assert.equal(pageSearch('Northstar Studio')(page), 1)
  assert.equal(pageSearch('northstar help')(page), 1)
  assert.equal(pageSearch('northstar')({ ...page, siteName: undefined }), 0)
})
