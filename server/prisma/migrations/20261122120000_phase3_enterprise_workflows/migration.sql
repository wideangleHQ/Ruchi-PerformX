-- Phase 3: R&D experiments, project planning, event approvals, asset lifecycle,
-- and one shared document table. Additive only: no existing table or enum is touched.

-- CreateTable
CREATE TABLE "workspace_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "entity_type" VARCHAR(30) NOT NULL,
    "entity_id" UUID NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "storage_path" VARCHAR(500) NOT NULL,
    "file_type" VARCHAR(120),
    "file_size_kb" INTEGER,
    "note" TEXT,
    "uploaded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "workspace_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rnd_experiments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "objective" TEXT NOT NULL,
    "hypothesis" TEXT NOT NULL,
    "expected_outcome" TEXT NOT NULL,
    "stage" VARCHAR(20) NOT NULL DEFAULT 'PLANNED',
    "priority" VARCHAR(20) NOT NULL DEFAULT 'MEDIUM',
    "owner_id" UUID NOT NULL,
    "start_date" DATE,
    "due_date" DATE,
    "findings" TEXT,
    "observations" TEXT,
    "conclusion" TEXT,
    "review_state" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "submitted_at" TIMESTAMPTZ(6),
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "review_comment" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "rnd_experiments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rnd_experiment_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "experiment_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "added_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rnd_experiment_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rnd_experiment_updates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "experiment_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "note" TEXT,
    "from_stage" VARCHAR(20),
    "to_stage" VARCHAR(20),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rnd_experiment_updates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_budget_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "category" VARCHAR(60) NOT NULL,
    "description" VARCHAR(255) NOT NULL,
    "planned_amount" DECIMAL(14,2) NOT NULL,
    "allocated_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "spent_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_budget_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_resources" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "user_id" UUID,
    "unit" VARCHAR(20) NOT NULL DEFAULT 'units',
    "planned_qty" DECIMAL(10,2) NOT NULL,
    "allocated_qty" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "needed_from" DATE,
    "needed_to" DATE,
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_resources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_risks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "kind" VARCHAR(15) NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "severity" VARCHAR(10) NOT NULL DEFAULT 'MEDIUM',
    "status" VARCHAR(15) NOT NULL DEFAULT 'OPEN',
    "owner_id" UUID,
    "mitigation" TEXT,
    "due_date" DATE,
    "depends_on_project_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),

    CONSTRAINT "project_risks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_plans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "objectives" TEXT,
    "department_id" UUID,
    "owner_id" UUID NOT NULL,
    "state" VARCHAR(15) NOT NULL DEFAULT 'DRAFT',
    "approved_budget" DECIMAL(12,2),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "submitted_at" TIMESTAMPTZ(6),
    "submitted_by_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by_id" UUID,
    "decision_comment" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_budget_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "category" VARCHAR(60) NOT NULL,
    "description" VARCHAR(255) NOT NULL,
    "vendor_id" UUID,
    "vendor_name" VARCHAR(255),
    "amount" DECIMAL(12,2) NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_budget_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_approvals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "by_id" UUID NOT NULL,
    "comment" TEXT,
    "budget_total" DECIMAL(12,2) NOT NULL,
    "revision" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_lifecycle" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "asset_id" UUID NOT NULL,
    "asset_tag" VARCHAR(60) NOT NULL,
    "category" VARCHAR(60) NOT NULL,
    "make_model" VARCHAR(255),
    "serial_number" VARCHAR(120),
    "specifications" TEXT,
    "purchase_date" DATE,
    "purchase_cost" DECIMAL(12,2),
    "supplier" VARCHAR(255),
    "warranty_until" DATE,
    "next_service_due" DATE,
    "condition" VARCHAR(15) NOT NULL DEFAULT 'GOOD',
    "availability" VARCHAR(20) NOT NULL DEFAULT 'IN_USE',
    "department_id" UUID,
    "registered_by_id" UUID NOT NULL,
    "retired_at" TIMESTAMPTZ(6),
    "disposal_method" VARCHAR(60),
    "disposed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_lifecycle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "asset_id" UUID NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "from_user_id" UUID,
    "to_user_id" UUID,
    "from_department_id" UUID,
    "to_department_id" UUID,
    "note" TEXT,
    "cost" DECIMAL(12,2),
    "by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asset_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "asset_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    "reason" TEXT NOT NULL,
    "disposal_method" VARCHAR(60),
    "to_user_id" UUID,
    "to_department_id" UUID,
    "requested_by_id" UUID NOT NULL,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "decision_comment" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asset_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workspace_documents_entity_type_entity_id_deleted_at_idx" ON "workspace_documents"("entity_type", "entity_id", "deleted_at");

-- CreateIndex
CREATE INDEX "rnd_experiments_project_id_deleted_at_idx" ON "rnd_experiments"("project_id", "deleted_at");

-- CreateIndex
CREATE INDEX "rnd_experiments_owner_id_deleted_at_idx" ON "rnd_experiments"("owner_id", "deleted_at");

-- CreateIndex
CREATE INDEX "rnd_experiments_stage_review_state_idx" ON "rnd_experiments"("stage", "review_state");

-- CreateIndex
CREATE UNIQUE INDEX "rnd_experiment_members_experiment_id_user_id_key" ON "rnd_experiment_members"("experiment_id", "user_id");

-- CreateIndex
CREATE INDEX "rnd_experiment_updates_experiment_id_created_at_idx" ON "rnd_experiment_updates"("experiment_id", "created_at");

-- CreateIndex
CREATE INDEX "project_budget_lines_project_id_idx" ON "project_budget_lines"("project_id");

-- CreateIndex
CREATE INDEX "project_resources_project_id_idx" ON "project_resources"("project_id");

-- CreateIndex
CREATE INDEX "project_risks_project_id_status_idx" ON "project_risks"("project_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "event_plans_event_id_key" ON "event_plans"("event_id");

-- CreateIndex
CREATE INDEX "event_budget_lines_event_id_idx" ON "event_budget_lines"("event_id");

-- CreateIndex
CREATE INDEX "event_approvals_event_id_created_at_idx" ON "event_approvals"("event_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "asset_lifecycle_asset_id_key" ON "asset_lifecycle"("asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "asset_lifecycle_asset_tag_key" ON "asset_lifecycle"("asset_tag");

-- CreateIndex
CREATE INDEX "asset_lifecycle_availability_idx" ON "asset_lifecycle"("availability");

-- CreateIndex
CREATE INDEX "asset_lifecycle_department_id_idx" ON "asset_lifecycle"("department_id");

-- CreateIndex
CREATE INDEX "asset_events_asset_id_created_at_idx" ON "asset_events"("asset_id", "created_at");

-- CreateIndex
CREATE INDEX "asset_requests_asset_id_status_idx" ON "asset_requests"("asset_id", "status");

-- CreateIndex
CREATE INDEX "asset_requests_status_created_at_idx" ON "asset_requests"("status", "created_at");

