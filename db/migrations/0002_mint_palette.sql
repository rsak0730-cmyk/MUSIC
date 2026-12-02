-- SyncBeat 3.1 — mint porcelain is the only palette.
--
-- 0001_init.sql is historical and must not be edited: it is already recorded in
-- schema_migrations on every deployed database, so changing it would have no
-- effect there while making fresh and existing installs diverge. The constraint
-- it created only allowed aurora / studio / adaptive, so a write of 'mint' would
-- fail with a check violation. This migration widens, then narrows it.
--
-- Order matters and both halves are deliberate:
--   * widen first, so any row already holding a retired value can still be
--     rewritten rather than triggering a violation mid-migration
--   * normalise existing rows to 'mint'
--   * narrow back to the single value the application now understands, so the
--     database cannot accept a palette that no build renders
--
-- The default is set explicitly because the column default still says 'aurora'.

alter table user_preferences drop constraint if exists user_preferences_palette_check;

alter table user_preferences
  add constraint user_preferences_palette_check
  check (palette in ('aurora', 'studio', 'adaptive', 'mint'));

update user_preferences
  set palette = 'mint'
  where palette <> 'mint';

alter table user_preferences alter column palette set default 'mint';

alter table user_preferences drop constraint if exists user_preferences_palette_check;

alter table user_preferences
  add constraint user_preferences_palette_check
  check (palette in ('mint'));
