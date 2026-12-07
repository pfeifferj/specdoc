# dependency advisories

ci fails the board, cli and mcp server on any high or critical advisory in
their production dependencies. the editor inherits a dependency tree with open
advisories; this page lists them with the code paths reviewed, operator
controls and remaining replacement work. leaving a package unloaded or adding a
deployment control reduces exposure, but the advisory stays open until the
dependency is upgraded or replaced.

## optional integrations

the editor stores uploads on the filesystem by default. the aws, azure, minio
and mattermost integrations are optional: an upload adapter loads only when
`CMD_IMAGE_UPLOAD_TYPE` selects it, and the mattermost login route loads only
when its client credentials are configured. the reviewed entry points are the
editor's `lib/web/imageRouter/` adapters and `lib/web/auth/mattermost/index.js`,
with activation in `lib/config/`.

| integration | advisory | reachability |
| --- | --- | --- |
| aws sdk v2, `aws-sdk` 2.1693.0 | [ghsa-j965-2qgj-vjmq](https://github.com/advisories/GHSA-j965-2qgj-vjmq): a malicious region can redirect signed api requests | the s3 adapter calls `putObject` with an operator-configured region, endpoint and bucket. a note or upload cannot choose those values. |
| azure storage, `azure-storage` 2.10.7 via `request` 2.88.2 | [ghsa-p8p7-x288-28g6](https://github.com/advisories/GHSA-p8p7-x288-28g6): ssrf through a redirect between http and https. request has no patched release | the adapter creates a container and uploads to an operator-configured connection string. provider responses reach request's redirect handling, so a compromised or misconfigured endpoint can redirect the editor's requests. |
| mattermost 3.4.0 via `superagent` 1.8.3 | [ghsa-8225-6cvr-8pqp](https://github.com/advisories/GHSA-8225-6cvr-8pqp): a compressed response can consume unbounded resources | login calls `getMe` on the configured mattermost server. notes cannot select that endpoint, but the response path is reachable when the integration is enabled. |
| minio 8.0.7 via `stream-json` 1.9.1 | [filter complexity](https://github.com/advisories/GHSA-528h-pc64-c93x), [jsonc comment complexity](https://github.com/advisories/GHSA-hqr4-qq8f-hg3x), [assembler prototype pollution](https://github.com/advisories/GHSA-mjw6-4jj6-33hc) | minio imports the jsonl parser for its notification listener. specdoc calls neither that listener nor filters, jsonc parsing or assembler; uploads use `putObject`. |

enable only the providers you need. with s3, protect the deployment
configuration and set an exact trusted region. keep the azure adapter disabled
and leave mattermost credentials unset. restrict configured endpoints to
trusted https services, constrain outbound access, and keep regions, endpoints,
connection strings and buckets under operator control. container memory and
cpu limits reduce the impact of resource exhaustion.

the `uuid` 3.4.0 and 8.x copies under aws, azure and sequelize carry
[ghsa-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq), which
affects v3, v5 and v6 when the caller passes an output buffer. the reviewed
callers use v1 and v4 for generated ids, and no route to an affected call was
found. sequelize is part of the normal editor runtime, so this is not only an
optional-provider dependency. the editor's direct `uuid` dependency is patched.

## browser dependencies

bootstrap 3.4.1 is affected by
[button attribute xss](https://github.com/advisories/GHSA-vxmc-5x29-h64v) and
[tooltip/popover XSS](https://github.com/advisories/GHSA-q58r-hwc8-rm9j). one
sanitizer policy strips bootstrap plugin activation and html/template
configuration attributes from note html and from reveal element comments.
profile attributes are escaped, and slides use the packaged bootstrap tooltip
instead of an older vendored copy. custom themes and rendering extensions must
keep these controls.

reveal 3.9.2 has
[ghsa-hhqj-cfjx-vj25](https://github.com/advisories/GHSA-hhqj-cfjx-vj25), an
xss through its speaker view, which accepts messages from any origin. the
editor ships no speaker plugin loader, leaves both speaker plugin directories
out of built assets and has no inline-script csp exception for them. deploy a
clean asset build so no old speaker pages remain.

## build and test dependencies

the build reads checkout source, assets and build configuration; the running
service never passes note content through webpack or babel. build reviewed
source in a disposable environment without production credentials, and never
build untrusted forks in a privileged release job.

| dependency | advisory and boundary |
| --- | --- |
| babel 6 `babel-traverse` | [ghsa-67hx-6x53-jw92](https://github.com/advisories/GHSA-67hx-6x53-jw92) is a critical arbitrary-code-execution advisory for compiling malicious source with affected plugins. |
| browserslist 3 via `babel-preset-env` | [query cache exhaustion](https://github.com/advisories/GHSA-c83g-rgw3-j3cx) and [custom stats processing](https://github.com/advisories/GHSA-73wf-gq98-2v4g) affect build queries and configuration. |
| css parsing and file matching | [colord](https://github.com/advisories/GHSA-2wm5-q62r-hmrv), [postcss selector parser](https://github.com/advisories/GHSA-rj75-hqrm-r3gf) and [micromatch](https://github.com/advisories/GHSA-952p-6rrq-rcjv) report resource exhaustion on malformed input. their reviewed consumers are stylesheet optimization and build file selection. |
| mocha's `diff` and the esbuild loader | [diff patch processing](https://github.com/advisories/GHSA-73rr-hh4g-fpgx) and [esbuild's windows development server](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr) affect tooling only. specdoc uses mocha for tests and esbuild for asset compilation, and exposes neither their patch apis nor the development server to note authors. |
| webpack 4 crypto polyfills | [elliptic signatures](https://github.com/advisories/GHSA-848j-6mx2-7j84) and [pbkdf2 work amplification](https://github.com/advisories/GHSA-477h-4r7f-fvrx) are in the installed polyfill tree. no application consumer of their signing or password-derivation apis was found. |

## reading audit output

audit the editor after applying the fork patches and installing the locked
dependencies. run both audits from the prepared editor checkout: some browser
libraries are development dependencies that ship in the compiled application,
so the production audit alone misses them.

```sh
yarn npm audit --all --recursive --environment production --json
yarn npm audit --all --recursive --json
```

ci runs `hack/check-editor-audit.cjs` on the full tree and prints the current
advisory and deprecation counts. it fails on any high or critical advisory
other than the three babel and browserslist package and advisory pairs under
[build and test dependencies](#build-and-test-dependencies), and on registry
errors, malformed output or subprocess failures. each exception is pinned to
its reviewed versions and to the dependents yarn reports, but yarn lists only
the first parent it visits for each package version, so another package
depending on the same version passes unchecked. the job prints the exceptions
it applied. moderate and low advisories do not fail it, and it does not replace
the browser regression tests.

yarn's audit json also lists deprecated packages. entries whose id ends in
`(deprecation)` are maintenance warnings, not ghsa advisories; the gate counts
them separately. neither the number of json lines nor the highest severity
measures request exposure.

## remaining work

- replace the aws sdk v2 adapter with one on aws sdk v3.
- move the azure adapter to the maintained azure sdk.
- replace the legacy mattermost adapter and bound its response handling.
- upgrade minio's `decode-uri-component` and `stream-json` in a way the sdk
  supports. the decoder needs compatibility work with the old commonjs
  `query-string`; exercise the adapter before forcing a new major `stream-json`.
  reassess the decoder before adding code that parses caller-supplied urls or
  queries.
- upgrade the transitive `uuid` copies.
- replace bootstrap 3.
- move reveal to a maintained release before restoring the speaker view.
- replace the legacy build chain. babel 6 has no planned fix: migrate the
  compiler and plugins together, and retire `babel-preset-env` and its
  browserslist 3 with it.
- replace the webpack 4 polyfills' elliptic and pbkdf2 implementations before
  adding any consumer of their signing or password-derivation apis.
- review this page whenever dependencies, optional adapters or browser features
  change.
