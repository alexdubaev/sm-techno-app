# CRM mail acceptance and release

This procedure covers the personal mailbox overlay only. Push notifications are a separate release. A mailbox belongs to one CRM user in one company; acceptance must not imply shared or company mailboxes.

The backend variable `SM_TECHNO_INCOMING_MAIL_FILE_COMPANIES` lists the comma-separated company IDs whose owner has authorized sending original inbound attachments to DeepSeek. The approved production companies are СМ ТЕХНО and SIRNICE. The mailbox must also have processing enabled. Images go directly in the vision request. Documents uploaded through the Files API are deleted after classification and have a one-hour expiry as a fallback. Other companies retain their existing excerpt-processing policy.

## Numbered requests from incoming mail

The existing per-company, per-user mailbox activation remains mandatory. The additional protected backend settings are empty by default. Set `SM_TECHNO_MAIL_REQUEST_TARGETS` to the exact comma-separated tuples `company_id:owner_user_id:mailbox_id:lowercase_address` for the two approved accounts. Do not commit the values. Set `SM_TECHNO_MAIL_REQUEST_FROM` to the activation instant in ISO 8601 with an explicit UTC offset such as `+00:00`. Only later IMAP delivery dates qualify. Replacing a mailbox, removing the admin role or disabling processing stops intake. Clearing the targets and recreating the backend disables new cards without losing existing work. Do not rewind the mail cursor.

DeepSeek must explicitly identify a new buyer inquiry. An incomplete list is editable. Ambiguous messages remain subject to the existing draft review rules. A new numbered request uses its company's first stage. The request, title and contact follow ordinary board permissions. Only its owner gets the optional `mail_draft` object with `id` and `status` in the request detail. Source messages and files remain behind the existing owner check. A unique email or verified business identity can link an active client. Conflicts require review. Unknown senders get local buyer cards marked for verification. No 1C write is performed.

Handoff from the linked draft validates and copies the approved positions into the same request and sends it once in the same transaction. Rejecting archives the linked request. Check both companies with synthetic inboxes in `tests/auth/test_incoming_mail_requests.py` and the card flow in `tests/e2e/mail-request.spec.ts`. After activation, prefer disabling intake on the compatible backend to downgrading with pending linked drafts. Older handlers do not transfer their items into an existing request.

## Isolated acceptance

From the repository root, use the project's Python environment to validate and start the synthetic stack:

```powershell
.\.venv\Scripts\python.exe pilot\mail\production\acceptance\run.py synthetic validate
.\.venv\Scripts\python.exe pilot\mail\production\acceptance\run.py synthetic start
```

The runner creates isolated synthetic data and runtime settings under the system temporary directory. Its fixed local ports are CRM `17480`, API `17481`, and mail `17482`; the synthetic TLS CA and fixture mailboxes are generated there. From `sm-techno-web`, start the local CRM in one terminal and run the acceptance spec through the isolated Playwright launcher in another:

```powershell
$env:BACKEND_API_BASE_URL = 'http://127.0.0.1:17481'
npm run dev -- --hostname 127.0.0.1 --port 17480
```

```powershell
npm run test:auth:e2e -- --config ..\pilot\mail\production\acceptance\playwright.config.cjs
```

The spec verifies the two fixed provider profiles, message and attachment exchange, and company-switch closure. Stop the isolated project when finished:

```powershell
.\.venv\Scripts\python.exe pilot\mail\production\acceptance\run.py synthetic stop
```

For owner-controlled manual acceptance, start the separate manual project:

```powershell
.\.venv\Scripts\python.exe pilot\mail\production\acceptance\run.py manual validate
.\.venv\Scripts\python.exe pilot\mail\production\acceptance\run.py manual start
```

Manual mode uses its own ports (`17490` CRM origin, `17491` API, `17492` mail), isolated data and generated keys, but no synthetic mail fixture or test CA. The runner starts the backend and Roundcube only; it does not start the Next.js CRM UI. The owner must use the corresponding local CRM UI against this isolated API and may enter real personal mailbox credentials only in that controlled acceptance session. Verify connection, inbox, send, reply and attachment behavior for each provider, then stop with `run.py manual stop`. This manual exercise has not been performed or confirmed by this runbook.

Synthetic acceptance trusts a generated local CA only inside its fixture containers. Manual acceptance and production use normal system certificate validation: IMAP over implicit TLS on port 993 and SMTP over implicit TLS on port 465. The configured provider hosts are `imap.yandex.ru` / `smtp.yandex.ru` and `mail.hosting.reg.ru` for both protocols. Do not disable certificate or host-name verification.

## Required origins and network boundary

The mail UI needs its own HTTPS origin on the same site as the CRM, with Roundcube mounted at `/webmail/`. The origin must be distinct from the CRM origin. The production overlay binds Roundcube to host loopback (`127.0.0.1`, default port `18082`); it is not a public listener. `mail_bridge` is an internal Compose network. Keep the bridge endpoint and `/_internal/mail/` service paths private; do not publish them through the host, public proxy, or browser-facing Next.js API proxy.

Confirm the live hostname and the host-side routing for `/webmail/` before enabling the overlay. Verify that both HTTPS origins match the approved configuration. Any DNS, Caddy, proxy, or certificate changes are outside this runbook.

Compose/runtime variable names (values belong only in the protected runtime environment): `SM_TECHNO_MAIL_ORIGIN`, `SM_TECHNO_MAIL_CRM_ORIGIN`, `SM_TECHNO_MAIL_LOCAL_LOOPBACK`, `SM_TECHNO_MAIL_CREDENTIAL_KEY`, `SM_TECHNO_MAIL_BRIDGE_SECRET`, `SM_TECHNO_MAIL_SESSION_KEY`, `SM_TECHNO_MAIL_PORT`, `MAIL_FIXTURE_DIR`, `MAIL_FIXTURE_SUBNET`, `MAIL_TEST_API_PORT`, `SM_TECHNO_CREDENTIAL_KEY`, `SM_TECHNO_INITIAL_ADMIN_PASSWORD`.

## Production release gate

Follow [the release workflow](release-workflow.md) and [the deployment source of truth](deployment-source-of-truth.md). Identify the exact merged `main` SHA, confirm the applicable required checks and merge-tree/CI condition, and recheck the actual target runtime SHA and health.

Before deployment, take and validate the application-data backup using the established [VPS backup and restore procedure](local-vps-access.md#проверка-backup-для-отдельного-storage), including the explicit stored-storage root when applicable. Verify restore into a fresh empty target. Record the archive and SHA. Prepare a compatible rollback for the exact release and current data. Do not restore an old database over newer writes. After rollout, confirm Compose health and `/api/health`, then run the CRM/mail acceptance checks and verify the externally routed HTTPS `/webmail/` origin. If a check fails, stop and follow the restore and rollback safeguards. Keep the private mail listener private.
