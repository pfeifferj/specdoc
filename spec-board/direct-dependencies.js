'use strict'

// Tarjan's algorithm finishes each component after its prerequisites. Rank an
// acyclic note by its longest chain so unrelated branches need no tie-breaker.
function componentOrder (edges) {
  const order = new Map()
  const cycle = new Set()
  const active = new Map()
  const path = []
  const frames = []
  let sequence = 0
  function enter (id) {
    const frame = { id, next: 0, index: sequence, low: sequence++ }
    active.set(id, frame)
    path.push(id)
    frames.push(frame)
  }
  for (const id of edges.keys()) {
    if (order.has(id)) continue
    enter(id)
    while (frames.length) {
      const frame = frames[frames.length - 1]
      const targets = edges.get(frame.id)
      if (frame.next < targets.length) {
        const target = targets[frame.next++]
        if (active.has(target)) frame.low = Math.min(frame.low, active.get(target).index)
        else if (!order.has(target)) enter(target)
        continue
      }
      frames.pop()
      if (frames.length) {
        const parent = frames[frames.length - 1]
        parent.low = Math.min(parent.low, frame.low)
      }
      if (frame.low !== frame.index) continue
      const cyclic = path[path.length - 1] !== frame.id || targets.includes(frame.id)
      let rank = 0
      if (!cyclic) {
        for (const target of targets) if (!cycle.has(target)) rank = Math.max(rank, order.get(target) + 1)
      }
      let member
      do {
        member = path.pop()
        active.delete(member)
        order.set(member, rank)
        if (cyclic) cycle.add(member)
      } while (member !== frame.id)
    }
  }
  return { order, cycle }
}

// Only specs visible in this snapshot can establish an alternative path. A
// reference to anything else stays exactly as the author declared it.
function dependencyGraph (specs, state = new Map()) {
  const names = new Map()
  const publications = new Map()
  function record (index, key, id) {
    if (key) index.set(key, !index.has(key) || index.get(key) === id ? id : null)
  }
  for (const spec of specs) {
    for (const name of [spec.id, spec.alias, spec.urlId]) record(names, name, spec.id)
    const row = state.get(spec.id)
    if (row?.pr_number) record(publications, `${row.namespace || spec.namespace}#${row.pr_number}`, spec.id)
  }
  function resolve (ref) {
    if (ref?.noteId) return names.get(ref.noteId) || null
    if (ref?.ns && Number.isSafeInteger(ref.n)) return publications.get(`${ref.ns}#${ref.n}`) || null
    return null
  }

  const edges = new Map()
  const excluded = new Set()
  for (const spec of specs) {
    const row = state.get(spec.id)
    let refs = spec.dependsOn
    if (row?.superseded_at || spec.dependencyWitness === false || spec.validNamespace === false) excluded.add(spec.id)
    if (row?.pr_number) {
      const receipt = row.publication_receipt
      refs = receipt?.noteId === spec.id && receipt.namespace === spec.namespace && receipt.commit
        ? receipt.relations?.dependsOn : null
    } else if (spec.relationIssues?.some(issue => issue.severity === 'error' && issue.code !== 'REDUNDANT_DEPENDENCY')) refs = null
    edges.set(spec.id, Array.isArray(refs) && !excluded.has(spec.id) ? refs.map(resolve).filter(Boolean) : [])
  }
  const { order, cycle } = componentOrder(edges)
  const cache = new WeakMap()

  function classify (spec) {
    if (cache.has(spec)) return cache.get(spec)
    const refs = spec.dependsOn || []
    const via = new Map()
    if (refs.length > 1 && !excluded.has(spec.id) && spec.dependencyWitness !== false && spec.validNamespace !== false) {
      const candidates = new Map()
      for (const ref of refs) {
        const id = resolve(ref)
        if (id && id !== spec.id && !cycle.has(id) && !excluded.has(id)) {
          // Two spellings of one target are not evidence of an indirect edge.
          candidates.set(id, candidates.has(id) ? null : ref)
        }
      }
      const roots = [...candidates.keys()].filter(id => candidates.get(id))
        .sort((a, b) => order.get(b) - order.get(a))
      const viaId = new Map()
      const remaining = new Set(roots)
      const lowest = order.get(roots[roots.length - 1])
      for (const root of roots) {
        if (!remaining.delete(root)) continue
        if (!remaining.size || order.get(root) === lowest) break
        const stack = [root]
        while (stack.length && remaining.size) {
          for (const target of edges.get(stack.pop())) {
            if (target === spec.id || cycle.has(target) || excluded.has(target) ||
                order.get(target) < lowest || viaId.has(target)) continue
            viaId.set(target, root)
            if (remaining.delete(target) && !remaining.size) break
            if (order.get(target) > lowest) stack.push(target)
          }
        }
      }
      for (const id of roots) {
        if (viaId.has(id)) via.set(candidates.get(id), candidates.get(viaId.get(id)))
      }
    }
    const result = {
      direct: refs.filter(ref => !via.has(ref)),
      redundant: refs.filter(ref => via.has(ref)).map(reference => ({ reference, via: via.get(reference) }))
    }
    cache.set(spec, result)
    return result
  }
  return { resolve, direct: spec => classify(spec).direct, redundant: spec => classify(spec).redundant }
}

module.exports = { dependencyGraph }
