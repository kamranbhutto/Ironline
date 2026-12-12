CREATE TABLE "nest_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"nest_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"job_operation_id" uuid NOT NULL,
	"job_material_id" uuid NOT NULL,
	"quantity" numeric(14, 4) NOT NULL,
	"sheet_qty" numeric(14, 4) DEFAULT 0 NOT NULL,
	"required_delta" numeric(14, 4) DEFAULT 0 NOT NULL,
	"hours" numeric(10, 4) DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "nests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"number" text NOT NULL,
	"item_id" uuid NOT NULL,
	"work_center_id" uuid NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"gap" numeric(14, 4) DEFAULT 5 NOT NULL,
	"margin" numeric(14, 4) DEFAULT 10 NOT NULL,
	"keep_offcuts" boolean DEFAULT true NOT NULL,
	"layout" jsonb NOT NULL,
	"sheets" integer DEFAULT 0 NOT NULL,
	"yield_pct" numeric(9, 4) DEFAULT 0 NOT NULL,
	"estimated_hours" numeric(10, 4) DEFAULT 0 NOT NULL,
	"actual_hours" numeric(10, 4),
	"notes" text,
	"cut_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "nests_status" CHECK (status in ('planned', 'cut', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "sheet_l" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "sheet_w" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "thickness" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "flat" jsonb;--> statement-breakpoint
ALTER TABLE "stock_lots" ADD COLUMN "sheet_l" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "stock_lots" ADD COLUMN "sheet_w" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "nest_lines" ADD CONSTRAINT "nest_lines_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nest_lines" ADD CONSTRAINT "nest_lines_nest_id_nests_id_fk" FOREIGN KEY ("nest_id") REFERENCES "public"."nests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nest_lines" ADD CONSTRAINT "nest_lines_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nest_lines" ADD CONSTRAINT "nest_lines_job_operation_id_job_operations_id_fk" FOREIGN KEY ("job_operation_id") REFERENCES "public"."job_operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nest_lines" ADD CONSTRAINT "nest_lines_job_material_id_job_materials_id_fk" FOREIGN KEY ("job_material_id") REFERENCES "public"."job_materials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nests" ADD CONSTRAINT "nests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nests" ADD CONSTRAINT "nests_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nests" ADD CONSTRAINT "nests_work_center_id_work_centers_id_fk" FOREIGN KEY ("work_center_id") REFERENCES "public"."work_centers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nests" ADD CONSTRAINT "nests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "nest_lines_nest" ON "nest_lines" USING btree ("nest_id");--> statement-breakpoint
CREATE INDEX "nest_lines_job" ON "nest_lines" USING btree ("org_id","job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "nests_org_number" ON "nests" USING btree ("org_id","number");--> statement-breakpoint
CREATE INDEX "nests_org_status" ON "nests" USING btree ("org_id","status");