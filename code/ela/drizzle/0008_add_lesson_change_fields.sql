ALTER TABLE timetable_lessons ADD COLUMN teacher TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE timetable_lessons ADD COLUMN change_type TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE timetable_lessons ADD COLUMN orig_subject TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE timetable_lessons ADD COLUMN orig_teacher TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE timetable_lessons ADD COLUMN orig_room TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE timetable_lessons ADD COLUMN change_reason TEXT NOT NULL DEFAULT '';
