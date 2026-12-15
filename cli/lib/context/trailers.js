'use strict'
const { canonicalSpecPath, validSpecPath, specPathMatches } = require('./refs')
const { request } = require('../client')
const { OperationError, usage } = require('../errors')

const validNamespace = value => typeof value === 'string' && value.length <= 256 &&
  /^[\w.-]+\/[\w.-]+$/.test(value) && !/[^A-Za-z0-9_./-]/.test(value) && value.split('/').every(part => part !== '.' && part !== '..')
const positiveNumber = value => Number.isSafeInteger(value) && value > 0
const validTimestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value

function normalizeRequest ({ path, namespace, complete = false, checkRef } = {}) {
  if (!validNamespace(namespace)) throw usage('--namespace must explicitly name one owner/repository')
  if (!validSpecPath(path) || path.length > 4096) throw usage('Provide a repository-relative spec path without empty, . or .. components')
  if (typeof complete !== 'boolean') throw usage('--complete must be a boolean')
  if (checkRef !== undefined) {
    const match = typeof checkRef === 'string' && /^([\w.-]+\/[\w.-]+)#([1-9]\d*)$/.exec(checkRef)
    if (!match || match[0] !== checkRef || !validNamespace(match[1]) || !positiveNumber(Number(match[2]))) throw usage('--check-ref must name owner/repository#N with a safe positive PR number')
    if (match[1] !== namespace) throw usage('--check-ref must name the selected --namespace')
  }
  return { path, namespace, complete: complete || checkRef !== undefined, ...(checkRef !== undefined ? { checkRef } : {}) }
}

function trailersFromSnapshot (options, snapshot, provenance) {
  const selected = normalizeRequest(options)
  const invalid = message => new OperationError('INVALID_RESPONSE', message)
  if (!snapshot || !Array.isArray(snapshot.specs) || typeof snapshot.stale !== 'boolean' ||
    !validTimestamp(snapshot.at) || !Object.hasOwn(snapshot, 'next')) {
    throw invalid('The board lookup lacks complete identity, freshness or pagination metadata')
  }
  if (snapshot.stale) throw new OperationError('STALE_SOURCE', 'The board mapping is stale; retry after its next successful refresh')
  if (snapshot.next !== null) throw new OperationError('INCOMPLETE_LOOKUP', 'The board lookup is incomplete; use a board that supports exact namespace/path filtering')
  if (snapshot.specs.length === 0) throw new OperationError('NOT_FOUND', 'No public specification matches this namespace and published path')
  if (snapshot.specs.length !== 1) throw new OperationError('AMBIGUOUS_REFERENCE', 'The board did not return exactly one specification for this namespace and path')
  const spec = snapshot.specs[0]
  if (!spec || typeof spec.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(spec.id) || /[^A-Za-z0-9_-]/.test(spec.id) ||
    spec.namespace !== selected.namespace || !specPathMatches(selected.path, spec.specPath) ||
    !['feature', 'top-level', 'trait'].includes(spec.kind) ||
    !(spec.pr === null || positiveNumber(spec.pr)) || ![null, 'open', 'closed', 'merged'].includes(spec.prState)) {
    throw invalid('The board returned invalid or mismatched specification identity metadata')
  }
  const path = canonicalSpecPath(spec.specPath)
  const reference = spec.pr === null ? null : `${spec.namespace}#${spec.pr}`
  if (selected.complete && (spec.kind !== 'feature' || spec.prState !== 'merged' || !reference)) {
    throw new OperationError('COMPLETION_UNAVAILABLE', 'Completion requires a feature specification with a merged original publication PR')
  }
  if (selected.checkRef !== undefined && selected.checkRef !== reference) {
    throw new OperationError('REFERENCE_MISMATCH', 'The supplied reference does not match the original publication PR for this spec path',
      { expected: reference, supplied: selected.checkRef, namespace: selected.namespace, path })
  }
  return {
    text: `Spec: ${path}${selected.complete ? `\nImplements: ${reference}` : ''}`,
    id: spec.id, namespace: spec.namespace, path, specPath: spec.specPath,
    reference, pr: spec.pr, prState: spec.prState, kind: spec.kind,
    ...(selected.checkRef !== undefined ? { checkedRef: selected.checkRef } : {}),
    provenance: { source: 'board-snapshot', origin: provenance.origin, observedAt: snapshot.at, originalPullRequestVerified: false }
  }
}

async function resolveTrailers (origin, options, requestFn = request) {
  const selected = normalizeRequest(options)
  const query = new URLSearchParams({ ns: selected.namespace, path: selected.path, limit: '2' })
  const { data } = await requestFn(origin, `/api/specs?${query}`)
  return trailersFromSnapshot(selected, data, { origin })
}

module.exports = { normalizeRequest, trailersFromSnapshot, resolveTrailers }
