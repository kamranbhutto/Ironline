ALTER TABLE "job_operations" ADD COLUMN "clock_skip" numeric(14, 4) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "work_centers" ADD COLUMN "count_by_clock" boolean DEFAULT false NOT NULL;