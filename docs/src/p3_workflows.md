# Phase 3: enterprise workflows

Experiments in R&D, project budget and resource planning, event budget approval,
and asset lifecycle. All four are built beside the existing modules. Nothing in
an existing table or enum changed.

## The migration

`server/prisma/migrations/20261122120000_phase3_enterprise_workflows` creates 13
new tables and their indexes. It does not alter or drop anything, and the new
tables carry no foreign keys, so the old API keeps working on the migrated database.

Order matters. Experiments, project planning and the asset lifecycle touch only
the new tables, so on an unmigrated database they fail alone. Events do not:
creating or deleting an event, logging or editing an expense, and changing the
estimate now read `event_plans`, so those existing flows return a 500 until the
migration is applied. Apply `prisma migrate deploy` to the shared database
before deploying this server, and only when the owner of that database says so.
It has not been applied to any database yet.

| Table | Holds |
| --- | --- |
| `workspace_documents` | Files for experiments, projects, events and assets, keyed by `entity_type` and `entity_id`. Soft deleted. |
| `rnd_experiments`, `rnd_experiment_members`, `rnd_experiment_updates` | The experiment, its team, and an append only progress log. |
| `project_budget_lines`, `project_resources`, `project_risks` | Planned, allocated and spent money per line; resources needed and given; risks, blockers and dependencies. |
| `event_plans`, `event_budget_lines`, `event_approvals` | One plan per event, its line items, and an append only approval history. |
| `asset_lifecycle`, `asset_events`, `asset_requests` | One optional lifecycle row per asset, an append only event history, and approval requests. |

Money columns are `Decimal(12,2)`. Over the API every amount is a two place
string; no float is used anywhere on the path.

## R&D experiments

An experiment belongs to an R&D project (`projects.is_rnd`). The page is the
Experiments tab on `/rnd`; `/rnd?experiment=<id>` opens one directly.

- Stage: PLANNED, IN_PROGRESS, ANALYSIS, CONCLUDED, ARCHIVED. A move that is not
  on the table is a 400. CONCLUDED needs an approved write-up.
- Review: DRAFT, SUBMITTED, APPROVED, RETURNED, REJECTED. Submitting needs
  findings and a conclusion and a stage past PLANNED. The write-up is locked while
  submitted and once approved.
- Who: the MD, EA and PA read and review everything and can never review their
  own experiment. A person on the R&D roster reads what they own, created, or were
  added to; anyone else gets a 404, not a 403. Only the owner submits.
- A review decision is first-wins (409 for the second); returning or rejecting
  needs a comment.

Routes under `/rnd/experiments`: `GET /`, `POST /`, `GET /:id`, `PATCH /:id`,
`POST /:id/stage`, `POST /:id/updates`, `PUT /:id/members`, `POST /:id/submit`,
`POST /:id/review`, `GET|POST /:id/documents`, `DELETE /:id/documents/:documentId`.
ADMIN is not on any of them.

## Project planning

A "Budget & Resources" tab on the project page and a seven step wizard at
`/projects/new`. The wizard keeps everything in the browser, then calls the
existing project routes (create, department, members, milestones, checklist) and
the planning routes in order. If a later call fails, the project exists and the
screen names what did not go through.

- Budget line: planned, allocated, spent, with `planned >= allocated >= spent`
  enforced on every change. Planned must be above zero.
- Who: the lead, the co-lead and the MD office plan. Only the MD, EA and PA set
  `allocated` and `spent`, and allocate resources. Other team members and
  oversight roles read; a non-member who is not MD, EA or PA gets a 403.
- A closed project (COMPLETED, CANCELLED, ARCHIVED) takes no planning changes.
  A line with money released or spent cannot be removed.
- Risks, blockers and dependencies can be raised by any member who is not an
  observer; resolving one needs the resolution written down.

Routes under `/projects/:id/planning`: `GET /`, `POST|PATCH|DELETE /budget[/:lineId]`,
`POST|PATCH|DELETE /resources[/:resourceId]`, `POST|PATCH /risks[/:riskId]`,
`GET|POST /documents`, `DELETE /documents/:documentId`.

## Event budget approval

Every new event gets a plan in the same transaction. An event created before
this phase has none and keeps its old behaviour until someone chooses "Start
budget plan", which turns its old estimate into the first line.

| State | Lines editable | Spending |
| --- | --- | --- |
| DRAFT, RETURNED, REJECTED | yes | blocked |
| SUBMITTED | no | blocked |
| APPROVED | yes (drafts a change) | up to the approved budget |

- Submit needs at least one line. A change to an approved budget needs a reason,
  raises the revision, and goes back to SUBMITTED. Until a new approval, spending
  stays capped at the old approved figure.
- Only the MD decides. Approving fixes `approved_budget` at the sum of the lines
  and copies it to `events.budget_estimated`, so the existing budget report reads
  the approved number. Returning or rejecting needs a comment.
- `PATCH /events/:id` refuses `budgetEstimated` for an event with a plan.
  Logging, editing or deleting an expense is checked against the approved
  budget; removing spend always passes.
- The coordinators, the creator and the MD edit and submit.

Routes: `GET|POST|PATCH /events/:id/plan`, `POST|PATCH|DELETE /events/:id/plan/lines[/:lineId]`,
`POST /events/:id/plan/submit`, `POST /events/:id/plan/decision` (MD),
`GET|POST /events/:id/documents`, `DELETE /events/:id/documents/:documentId`.

## Asset lifecycle

Every asset page is `/assets/:id`. The lifecycle row is optional and is created
by "Register", so existing credentials, documents and handovers are untouched.
Passwords and documents have no lifecycle.

- Custody is still `company_assets.owner_id` and still moves through the existing
  handover. The timeline merges `asset_events` with `asset_handovers`, so every
  custodian is on record and nothing is overwritten.
- Availability: IN_USE, AVAILABLE by hand; IN_REPAIR through maintenance; RETIRED
  and DISPOSED only through an approved request. Retired and disposed assets are
  frozen. Disposal needs the asset retired first.
- Requests (department transfer, retire, dispose) are approved by the MD, EA or
  PA, never by the person who asked, first decision wins, rejection needs a
  comment. An approved request applies the change and writes the history in one
  transaction.
- Who reads: the holder, MD, EA, PA, and HR. Who writes: the holder and MD, EA,
  PA. Purchase cost and repair cost are for MD, EA and PA.

Routes: `GET /assets/lifecycle` (register, filter, sort, page),
`GET /assets/lifecycle/requests/pending`, and under `/assets/:id/lifecycle`:
`GET|POST|PATCH /`, `POST /maintenance/start`, `POST /maintenance/finish`,
`POST /requests`, `POST /requests/:requestId/decision`,
`GET|POST /documents`, `DELETE /documents/:documentId`.

## Documents

One service, `DocumentsService`, attaches, lists (with signed links) and removes
files for all four entities. The owning module checks access first and then
calls it, so a file inherits the record's rules. Allowed kinds are per entity.
Removing is the uploader or an owner of the record.

## Audit and notifications

History is written in the same transaction as the change, under the entities
`rnd_experiments`, `projects` (planning), `events` and `asset_lifecycle`; the
record pages show it with the shared history component. Notifications carry
`entityType` and `entityId` (`experiment`, `event`, `asset_item`) so a click
lands on the record. They reuse the existing notification types.

## Limits

- The MD can decide on a budget they submitted themselves, because the MD is the
  only approver for events.
- Moving an asset to a different person is the existing handover; the lifecycle
  page links to it rather than duplicating it.
- Uploads are only checked as far as the attachments service checks them.
- None of the new routes has been run against a real database; see "The migration".
