ALTER TABLE grades ADD COLUMN weight INTEGER;
--> statement-breakpoint
ALTER TABLE grades ADD COLUMN teacher TEXT NOT NULL DEFAULT '';
