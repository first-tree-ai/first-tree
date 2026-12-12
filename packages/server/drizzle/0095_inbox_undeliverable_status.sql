ALTER TABLE "inbox_entries" DROP CONSTRAINT "ck_inbox_entries_status";--> statement-breakpoint
ALTER TABLE "inbox_entries" ADD COLUMN "delivery_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_entries" ADD CONSTRAINT "ck_inbox_entries_status" CHECK ("inbox_entries"."status" IN ('pending', 'delivered', 'acked', 'undeliverable')) NOT VALID;