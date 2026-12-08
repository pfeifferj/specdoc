const { esc } = require('./prosediff')

function libraryGraph (nodes, namespace, requestedId) {
  if (!nodes.length) return ''
  const byId = new Map(nodes.map(node => [node.id, node]))
  const degree = node => node.dependsOn.length + node.neededBy.length + Number(node.retired.length > 0)
  const focus = byId.get(requestedId) || nodes.reduce((best, node) => degree(node) > degree(best) ? node : best)
  const graphUrl = id => {
    const params = new URLSearchParams()
    if (namespace) params.set('ns', namespace)
    params.set('spec', id)
    return '/map?' + params.toString() + '#relationships'
  }
  const caption = ref => [ref.ns !== focus.ns && ref.ns, ref.n ? '#' + ref.n : ref.slug].filter(Boolean).join(' ')
  const neighbor = (ref, relation) => {
    const known = ref.id && byId.has(ref.id)
    const name = ref.title || (ref.n ? 'Unknown spec #' + ref.n : 'Unknown spec')
    const destination = known ? graphUrl(ref.id) : ref.id && (ref.noteUrl || ref.url)
    const label = caption(ref)
    const detail = '<span class="relation-label">' + relation + (label ? ' <small>' + esc(label) + '</small>' : '') +
      '</span><strong>' + esc(name) + '</strong>'
    const tile = destination ? '<a class="relation-node" href="' + esc(destination) + '">' + detail + '</a>'
      : '<span class="relation-node missing">' + detail + '</span>'
    return '<li' + (relation === 'Supersedes' ? ' class="replacement"' : '') + '>' + tile + '</li>'
  }
  const outgoing = focus.dependsOn.map(ref => neighbor(ref, 'Depends on'))
  if (focus.retired[0]) outgoing.push(neighbor(focus.retired[0], 'Supersedes'))
  const incoming = focus.neededBy.map(ref => neighbor(ref, 'Needed by'))
  const branch = (items, side) => items.length
    ? '<ul class="relation-branch ' + side + '">' + items.join('') + '</ul>' : ''
  const options = nodes.map(node => '<option value="' + esc(node.id) + '"' + (node.id === focus.id ? ' selected' : '') +
    '>' + esc((namespace ? '' : node.ns + ' / ') + node.title) + '</option>').join('')
  return `<section class="relation-map" id="relationships" aria-labelledby="graph-heading">
    <div class="relation-toolbar"><h2 id="graph-heading">Relationship graph</h2>
    <form method="get" action="/map#relationships" data-autosubmit>
      ${namespace ? '<input type="hidden" name="ns" value="' + esc(namespace) + '">' : ''}
      <label>Explore spec <select name="spec">${options}</select></label><button data-apply>Show relationships</button>
    </form></div>
    <div class="relation-scene${outgoing.length ? ' has-outgoing' : ''}${incoming.length ? ' has-incoming' : ''}">
      ${branch(outgoing, 'outgoing')}
      <div class="relation-focus"><span class="relation-label">${esc(focus.ns)}${focus.n ? ' #' + esc(focus.n) : ''}</span>
        <h3>${esc(focus.title)}</h3><span class="relation-state">${esc(focus.status)}${focus.area ? ' / ' + esc(focus.area) : ''}</span>
        <a href="#s-${esc(focus.id)}">View spec details <span aria-hidden="true">↓</span></a>
      </div>
      ${branch(incoming, 'incoming')}
    </div>
    ${!outgoing.length && !incoming.length ? '<p class="relation-empty">This spec has no recorded dependencies or replacements.</p>' : ''}
  </section>`
}

module.exports = { libraryGraph }
