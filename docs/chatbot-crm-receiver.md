# Chatbot lead receiver

The CRM accepts signed lead.registered events from the Aureum website widget at POST /api/chatbot/events. Apply migration 039 on an isolated CRM staging database before enabling delivery. This receiver requires PostgreSQL transactions (sql.pool.connect); the production CRM driver already uses PostgreSQL.

## Required server configuration

- CRM_SYNC_SECRET: the identical random secret used by the chatbot sender, at least 32 characters. Do not put it in the widget bundle.
- AUREUM_CHATBOT_WORKSPACE_ID: the specific chatbot workspace UUID allowed to create leads in this CRM instance. The CRM destination workspace is the existing server-configured AUREUM_WORKSPACE_ID resolved by NEON_REPOSITORY.workspaceId. Never accept a CRM workspace ID from a request.
- Apply db/migrations/038_meta_duplicate_phone_quality.sql and 039_chatbot_event_receipts.sql before exposing the route.

The sender signs the exact UTF-8 JSON body with HMAC-SHA256 in X-Aureum-Signature: sha256=<64 lowercase hex>, sends X-Aureum-Event-Id matching eventId, and Idempotency-Key matching website:lead:<conversationId>. The signed envelope must have contract version aureum-platform-contract-2026-11-26.v1, event type lead.registered, channel website, sequence 1, and payload chatbotWorkspaceId equal to the configured allowed ID. Only registrationSource website_widget, leadState new, assignmentState unassigned, valid Pakistani mobile, and accepted versioned consent are accepted.

A new lead is created in the configured CRM workspace with status New, source Website Chatbot, no assigned agent or team, external_source chatbot, external_lead_id conversationId. Name, normalized E.164 phone, optional email and interest are mapped to lead fields. Consent version and acceptance time are retained in lead metadata, the receipt, and activity. Raw event bodies are never logged.

Before creating a lead, the receiver compares the normalized phone using the CRM's existing normalization function and requires a matching name or email. A single safe match attaches the conversation to that existing lead by receipt and activity. Its status, source, assignment, metadata, and notes remain unchanged. Multiple plausible matches return 409 for manual review. A phone match without matching identity creates a new unassigned lead to avoid merging different people.

The receipt is unique by CRM workspace and event ID and by CRM workspace and conversation ID. A replay of the identical signed body returns 200 with duplicate:true and the existing lead ID. A changed signed body reusing those IDs returns 409 using the receipt SHA-256 digest. Conflicting event/conversation reuse returns 409. Receipt, lead, and activity commit in one transaction; failures roll back before any 2xx response.

## Staging verification

1. Configure separate staging CRM database, test chatbot workspace ID and shared secret. Ensure preview chatbot delivery is pointed at staging, never production.
2. Apply migration 039 and verify active New status and workspace mapping.
3. Submit a synthetic signed event with synthetic name/phone and consent. Check 200 and a New, unassigned Website Chatbot lead with receipt/activity.
4. Replay identical signed bytes and verify duplicate:true, same lead ID, and no extra activity. Submit another synthetic event with same normalized phone and identity; verify receipt links to the existing lead without changing assignment or notes.
5. Verify malformed signature, unknown workspace, missing consent and conflicting event IDs return non-2xx. Check logs contain no submitted PII.

The receiver does not change the CRM's existing webhook endpoint. Do not send real customer data until CRM staging verification and production configuration are approved.

## Module 15: advisory lead qualification

The same endpoint also accepts a second signed event, `lead.qualified`, after `lead.registered`. It stores a PII-free, immutable advisory snapshot for the lead drawer. It never changes human-managed lead status, priority, owner, source, notes, interests, or assignments.

Contract constants:

- Platform contract: `aureum-platform-contract-2026-11-26.v1`
- Event type and sequence: `lead.qualified`, `2`
- Idempotency key: `website:lead-qualified:<conversationId>`
- Qualification: `aureum-lead-qualification-2026-12-03.v1`
- Disclosure: `aureum-lead-qualification-disclosure-2026-12-03.v1`
- Score rule: `aureum-lead-score-2026-12-03.v1`

The strict payload contains `chatbotWorkspaceId`, `qualificationVersion`, `ruleVersion`, `salesReadyThreshold`, `score`, `stage`, `completedAt`, `disclosure`, and `profile`. Profile contains only `intent`, `budgetBand`, `timeline`, `contactPreference`, and `preferredLanguage`. Extra fields, names, contact details, transcripts, and free text are rejected. The CRM recomputes score and threshold-dependent stage from the shared fixtures. It also requires `disclosure.acceptedAt <= completedAt <= occurredAt` and rejects timestamps more than five minutes in the future.

Apply `db/migrations/040_chatbot_lead_qualifications.sql` after 038 and 039 in isolated CRM staging. Existing registration receipts are preserved and backfilled as sequence 1. Qualification gets a separate sequence-2 receipt and one append-only snapshot per CRM workspace and conversation. Composite foreign keys prove the snapshot references the same receipt, workspace, conversation, event, lead, event type, and sequence.

Receiver outcomes:

- Missing successful registration receipt: HTTP 425, `CHATBOT_REGISTRATION_REQUIRED`.
- Registration linked to a deleted lead: HTTP 410, `CHATBOT_LEAD_UNAVAILABLE`.
- Exact signed replay: HTTP 200, `duplicate: true`, with persisted score, stage, and threshold.
- Reused event/conversation with a changed body: HTTP 409, `CHATBOT_EVENT_CONFLICT`.

Receipt, snapshot, and activity commit in one PostgreSQL transaction. Activity metadata excludes profile, budget, disclosure, contact data, and free text. Full structured profile data is returned only by the scoped lead-detail read used for the drawer; it is not added to lead list/search responses.

Keep dashboard delivery disabled until migration 040 is applied and verified in CRM staging. Run:

```text
npm run check
node --test --test-timeout=90000 src/tests/unit/chatbot-events.test.js src/tests/unit/chatbot-qualification-events.test.js src/tests/unit/ui/chatbot-qualification-contract.test.js src/tests/functional/chatbot-qualification-schema.functional.test.js src/tests/functional/chatbot-qualification-migration.pg.functional.test.js
```

Then send one registration and one qualification for the same synthetic staging conversation. Verify the drawer advisory, exact replay, changed replay conflict, and unchanged human-managed lead fields before enabling the dashboard feature.
