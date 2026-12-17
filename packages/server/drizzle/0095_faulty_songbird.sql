CREATE TABLE "context_tree_io_skipped_events" (
	"source_session_event_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"chat_id" text,
	"runtime_provider" text NOT NULL,
	"tool_name" text,
	"reason" text NOT NULL,
	"event_created_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ck_context_tree_io_skipped_reason" CHECK ("context_tree_io_skipped_events"."reason" IN ('no_org_context_tree_binding', 'event_kind_not_io', 'status_not_ok', 'unsupported_tool', 'unsupported_shell_command', 'no_tool_file_refs', 'ref_schema_invalid', 'ref_repo_mismatch', 'ref_path_invalid', 'chat_not_in_org'))
);
--> statement-breakpoint
ALTER TABLE "context_tree_io_skipped_events" ADD CONSTRAINT "context_tree_io_skipped_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_tree_io_skipped_events" ADD CONSTRAINT "context_tree_io_skipped_events_agent_id_agents_uuid_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("uuid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_tree_io_skipped_events" ADD CONSTRAINT "context_tree_io_skipped_events_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_ct_io_skipped_org_recent" ON "context_tree_io_skipped_events" USING btree ("organization_id","event_created_at" DESC NULLS LAST);