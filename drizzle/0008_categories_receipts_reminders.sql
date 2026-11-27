ALTER TABLE `expenses` ADD COLUMN `category` text DEFAULT 'Other' NOT NULL;
--> statement-breakpoint
ALTER TABLE `expenses` ADD COLUMN `receipt_blob_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `expense_shares` ADD COLUMN `reminder_sent_at` integer;
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`group_id` integer NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE no action
);
