# BASE is overridden in-cluster to a namespace-local mirror; builds there share
# one egress IP with everything else on the node and would hit Docker Hub's
# anonymous pull limit.
ARG BASE=docker.io/library/node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53
FROM ${BASE}
WORKDIR /app
COPY package.json package-lock.json* ./
RUN test "$(node -p process.versions.node)" = 24.22.1 && npm ci --omit=dev
COPY server.js trait.js refs.js spec-relations.js direct-dependencies.js prosediff.js favicon.ico favicon-32x32.png favicon-16x16.png apple-touch-icon.png ./
COPY ui.css board.css board.js shell.js implementer-picker.js ./
COPY consistency-corpus.js consistency-view.js consistency.js library-graph.js ./
COPY notifications.js notification-store.js notification-delivery.js notification-address.js ./
COPY deployment.js config.js health-state.js lifecycle.js schema-guard.js editor-client.js public-operations.js ./
COPY admin-edit.js admin-cli.js editor-note-etag.js revision-request.js ./
COPY publication-recovery.js publication-state.js implementation-scan.js ./
COPY publication-auto-merge.js publication-replacement.js ./
COPY pr-intake.js pr-intake-auth.js org-installation.js org-unlock-auth.js org-unlock.js ./
COPY docs-followup.js docs-followup-auth.js docs-followup-config.js docs-followup-github.js docs-followup-service.js docs-followup-store.js ./
COPY review-http.js review-store.js review-service.js review-publication.js review-reminders.js review-policy.js revision-summary.js generated-findings.js ./
COPY review-delivery.js review-delivery-store.js ./
COPY approval-candidate.js approval-candidate-backfill.js approval-resolution-store.js ./
COPY publication-candidate.js publication-intent.js security-identities.js database-admin.js ./
COPY model-client.js model-output.js model-budget.js model-credentials.js request-controls.js sensitive-content.js moderation.js ./
COPY history-redaction.js maintenance.js ./
COPY roadmap.js roadmap-store.js roadmap-service.js roadmap-ui.js ./
COPY feedback.js feedback-batches.js feedback-github.js git-tree.js feedback-store.js feedback-ui.js feedback-service.js ./
COPY critic-markup.js critic-source.js critic-context-block.js critic-context-inline.js frontmatter-review-repair.js ./
COPY fonts ./fonts
RUN node -e "require('./server')"
EXPOSE 8080
USER node
CMD ["node", "server.js"]
