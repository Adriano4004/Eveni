CREATE TABLE "checkins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"guest_id" uuid NOT NULL,
	"pass_key" uuid NOT NULL,
	"people" integer NOT NULL,
	"door_link_id" uuid,
	"device" text NOT NULL,
	"scanned_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"offline" boolean DEFAULT false NOT NULL,
	"conflict" boolean DEFAULT false NOT NULL,
	CONSTRAINT "checkins_pessoas_validas" CHECK ("checkins"."people" between 1 and 11),
	CONSTRAINT "checkins_dispositivo_curto" CHECK (char_length("checkins"."device") between 1 and 64)
);
--> statement-breakpoint
CREATE TABLE "door_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"label" text NOT NULL,
	"token_hash" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "door_links_nome_curto" CHECK (char_length("door_links"."label") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "guests" ADD COLUMN "pass_key" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "checkins" ADD CONSTRAINT "checkins_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkins" ADD CONSTRAINT "checkins_guest_id_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."guests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkins" ADD CONSTRAINT "checkins_door_link_id_door_links_id_fk" FOREIGN KEY ("door_link_id") REFERENCES "public"."door_links"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_links" ADD CONSTRAINT "door_links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_links" ADD CONSTRAINT "door_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checkins_convidado" ON "checkins" USING btree ("guest_id","pass_key");--> statement-breakpoint
CREATE INDEX "checkins_projecto" ON "checkins" USING btree ("project_id","scanned_at");--> statement-breakpoint
CREATE UNIQUE INDEX "door_links_token" ON "door_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "door_links_projecto" ON "door_links" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "guests_chave_passe" ON "guests" USING btree ("pass_key");