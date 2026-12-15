'use strict'

const MarkdownIt = require('markdown-it')
const markdown = new (MarkdownIt.default || MarkdownIt)({ html: true })
const sections = ['Why', 'Pattern', 'Exceptions']

function traitPath (slug) {
  // Keep names distinct from the generated files on case-insensitive checkouts.
  if (typeof slug !== 'string' || slug.length > 252 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
      ['readme', 'spec', 'audit'].includes(slug)) return null
  return `traits/${slug}.md`
}

function singleLine (value) {
  return typeof value === 'string' && value.trim() !== '' && !/[\r\n\u0085\u2028\u2029]/.test(value)
}

function orderedSections (body) {
  // Headings in quoted material and code examples don't start a section.
  const tokens = markdown.parse(body, {})
  let previous = -1
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'heading_open' || token.level !== 0) continue
    const section = sections.indexOf(tokens[index + 1].content)
    if (token.tag !== 'h2' || section <= previous) return false
    previous = section
  }
  return true
}

function parseTrait (meta, body = '') {
  if (!meta || typeof meta.kind !== 'string' || meta.kind.trim().toLowerCase() !== 'trait') return null
  const { title, description, when, paths, existing, check } = meta
  const trait = {
    slug: typeof title === 'string' ? title : '',
    description: typeof description === 'string' ? description : '',
    when: typeof when === 'string' ? when : ''
  }
  const invalid = error => Object.assign({}, trait, { error, frontmatter: '' })
  if (!traitPath(title)) return invalid('use a lowercase kebab-case title of up to 252 characters, excluding readme, spec and audit')
  if (!singleLine(description)) return invalid('give the trait a one-line description')
  if (!singleLine(when)) return invalid('describe when the trait applies on one line in the when field')

  // Only trait fields leave the note. The index generator reads the two
  // required fields line by line, with double quotes and no YAML folding.
  const lines = ['---', 'description: ' + JSON.stringify(description), 'when: ' + JSON.stringify(when)]
  if (paths !== undefined) {
    const globs = Array.isArray(paths) ? paths : [paths]
    if (!globs.length || !globs.every(singleLine)) return invalid('set paths to a glob or a list of globs')
    lines.push('paths: ' + JSON.stringify(paths))
  }
  if (existing !== undefined) {
    if (existing !== 'aligned') return invalid('set existing to aligned or omit it')
    lines.push('existing: aligned')
  }
  if (check !== undefined) {
    if (!check || !singleLine(check.test) || !singleLine(check.covers) || Object.keys(check).length !== 2) {
      return invalid('supply both check.test and check.covers or omit check')
    }
    lines.push('check:', '  test: ' + JSON.stringify(check.test), '  covers: ' + JSON.stringify(check.covers))
  }
  if (body && !orderedSections(body)) return invalid('use only the optional headings ## Why, ## Pattern and ## Exceptions, in that order')
  return Object.assign({}, trait, { error: null, frontmatter: lines.join('\n') + '\n---\n\n' })
}

function traitDocument (trait, body = '') {
  if (!trait) return body
  if (trait.error) throw new Error(trait.error)
  return trait.frontmatter + body.replace(/^(?:\r?\n)+/, '')
}

module.exports = { parseTrait, traitPath, traitDocument }
