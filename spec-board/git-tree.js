const gitFileEntry = entry => (entry.type === 'blob' && ['100644', '100755', '120000'].includes(entry.mode)) ||
  (entry.type === 'commit' && entry.mode === '160000')

async function readGitTree (get, repo, commit, { sha, pathOf, invalid }) {
  if (!sha(commit)) throw invalid()
  const root = await get(repo, `/git/commits/${commit}`)
  if (root?.sha !== commit || !sha(root.tree?.sha)) throw invalid()
  const trees = new Map()
  return async path => {
    if (!pathOf(path)) throw invalid()
    let tree = root.tree.sha
    const parts = path.split('/')
    for (let i = 0; i < parts.length; i++) {
      if (!trees.has(tree)) {
        const value = await get(repo, `/git/trees/${tree}`)
        if (value?.sha !== tree || value.truncated !== false || !Array.isArray(value.tree) ||
            new Set(value.tree.map(entry => entry.path)).size !== value.tree.length) throw invalid()
        trees.set(tree, value.tree)
      }
      const entry = trees.get(tree).find(entry => entry.path === parts[i])
      if (!entry) return null
      if (!sha(entry.sha)) throw invalid()
      if (i === parts.length - 1) return entry
      if (gitFileEntry(entry)) return null
      if (entry.type !== 'tree' || entry.mode !== '040000') throw invalid()
      tree = entry.sha
    }
  }
}

module.exports = { readGitTree, gitFileEntry }
