ALTER TABLE "jobs" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
-- Jobs already on the floor: when they were released (from their history), else last change.
UPDATE "jobs" j SET "released_at" = coalesce(
  (SELECT max(e.created_at) FROM "events" e WHERE e.entity = 'job' AND e.entity_id = j.id AND e.action = 'status' AND e.data->>'to' = 'released'),
  j.updated_at)
WHERE j.status IN ('released', 'in_progress', 'complete', 'closed');
