-- The language a person's alerts and emails are written in: 'en' or 'tr'. NULL until they next open
-- the app, which counts as English.
ALTER TABLE users ADD COLUMN lang TEXT;
