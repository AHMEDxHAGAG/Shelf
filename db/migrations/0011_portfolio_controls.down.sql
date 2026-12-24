DROP TABLE IF EXISTS shelf.portfolio_book_prefs;
DROP TABLE IF EXISTS shelf.portfolio_space_visibility;

ALTER TABLE shelf.profiles
  DROP COLUMN IF EXISTS show_dates,
  DROP COLUMN IF EXISTS show_stats,
  DROP COLUMN IF EXISTS show_currently_reading,
  DROP COLUMN IF EXISTS portfolio_version;
