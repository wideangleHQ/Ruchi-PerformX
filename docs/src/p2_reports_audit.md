# Reports, exports and the audit trail

## Reports

`GET /reports/:type` previews one page of a report; `GET /reports/:type/export`
returns the same rows as Excel, PDF or CSV. They take the shared filter names the
dashboards use, resolve them to one period (a custom range, else a month of a
financial year, else the financial year, which starts 1 April and is named by the
year it starts in), and apply the same scope the screens do: a department outside
the caller's reach is a 403, Digital Marketing stays out of MD, EA and PA reports,
and a HOD reads only their own departments.

| Report | Rows come from |
|---|---|
| `organization` | the dashboard analytics, one row per department |
| `employees` | scoped users, grouped task counts for the page, latest stored `performance_scores` row |
| `kpis` | `KpiService.list`, with the summary from `KpiService.analytics` |
| `tasks` | `TasksService.findAll`, given the departments the dashboard counted |
| `participation` | `self_actions` for the page: logged, completed, days with an entry |
| `leave`, `leave-balances` | `LeaveService`, always FY 2026-27 |
| `approvals` | pending task requests, transfers, leave and KPIs |
| `audit` | `AuditService.search` |

Every builder takes a page, so a preview never loads a table. An export walks the
pages up to 5000 rows and says so, in the file, when it stops there. Files are
built in memory; past that limit the next step is streaming or a background job.
Excel has a Summary sheet (title, period, filters, who and when) and a Data sheet
with typed columns; PDF is landscape A4 with the same header and a table that
repeats its heading; CSV quotes every field and defuses cells that start with a
formula character. A value that is missing stays empty. It is not written as 0.

There is no report history: nothing is stored, so there is nothing to look up
later. The export itself is audited (`REPORT_EXPORTED`, with the report, format,
filters and row count).

## Audit trail

One table, `audit_logs`, one writer, `writeAudit`. It takes the Prisma client or
a transaction, so the row commits or rolls back with the change it describes, and
it does not catch errors. It drops anything whose key looks like a password, token,
secret or hash. `reason`, `description` and `source` travel inside `new_value`, so
no column was added.

Recorded: KPI create, edit, status (approve, return for correction, delete), owner
change, value entry, revision, allocation and milestone; task status, edits and
reassignment (plus the existing create, delete, delegation and request entries);
leave submit, approve, reject, withdraw and HR cancellation; user create, role and
account changes, approve, reject, delete, password reset (the event, never the
password; `ADMIN_PASSWORD_RESET` also records refused attempts) and own profile edits (field names only); project activity; asset,
vendor access, request and transfer actions that were already logged; report
exports.

Not recorded in this table: events, R&D, polls, holidays, leave balance
adjustments, project closure and collaboration actions, and vendor edits other
than status. The VMS module keeps its own log.

`GET /audit` is read only. An EMPLOYEE sees their own actions, a HOD sees actions
by people in their departments, MD, EA and PA see everyone except Digital
Marketing. ADMIN has no access. The role and department shown are the actor's
current ones, because the log does not store them.

Record history is the same endpoint with `entity` and `entity_id`; it appears on
task and leave pages, and the KPI sheet shows its own history from the same rows.

## Review states

A KPI is `DRAFT`, `PENDING_APPROVAL`, `PUBLISHED` or `DELETED`. Sending a pending
KPI back to `DRAFT` is recorded as "Returned for correction" with the reason.
Two people approving at once produce one approval and one error, because the
current status is part of the update. A value entry's remark is a remark, not a
review. There is no separate review record for a KPI.
