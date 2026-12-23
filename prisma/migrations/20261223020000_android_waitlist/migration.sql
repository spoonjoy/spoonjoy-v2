-- The Android list (app/routes/android.tsx): people who asked to hear when Spoonjoy is on Android. Each gets one
-- message when it is, and then their row is deleted. The table is get-the-app's
-- (https://github.com/ourostack/get-the-app, migrations/0001_waitlist.sql), which also owns every query that uses
-- it, so its name and columns are that package's and not this schema's usual style.
--
-- contact:     an email address in lowercase (the package also keeps phone numbers; the Android page takes none)
-- invite_code: the invite they came with, so it is still there when they join
-- told_at:     set just before their one message goes out, so it can't go twice
--
-- Reversible: only the Android page reads or writes this table, so rolling back is
--   DROP TABLE "waitlist";
-- and the previous Worker never names it.
CREATE TABLE "waitlist" (
    "contact" TEXT NOT NULL PRIMARY KEY,
    "invite_code" TEXT,
    "created_at" TEXT NOT NULL,
    "told_at" TEXT
);
