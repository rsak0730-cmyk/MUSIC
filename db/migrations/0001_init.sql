-- ============================================================================
-- SyncBeat 0001 — initial schema
--
-- Targets PostgreSQL 14+ (verified on PostgreSQL 19 via PGlite). All timestamps
-- are epoch milliseconds (bigint) to match the wire protocol, avoiding client
-- timezone ambiguity. Text ids are opaque (generated in the service layer).
-- ============================================================================

create table if not exists schema_migrations (
  version     text primary key,
  applied_at  bigint not null
);

-- ---------------------------------------------------------------- identity

create table if not exists users (
  id            text primary key,
  email         text not null unique,
  email_norm    text generated always as (lower(email)) stored,
  display_name  text not null check (char_length(display_name) between 1 and 32),
  password_hash text,                       -- null = guest account
  avatar_hue    integer not null default 0 check (avatar_hue between 0 and 360),
  is_guest      boolean not null default false,
  created_at    bigint not null,
  updated_at    bigint not null
);
create index if not exists users_email_norm_idx on users (lower(email));

create table if not exists sessions (
  id          text primary key,
  user_id     text not null references users (id) on delete cascade,
  token_hash  text not null unique,         -- sha256 of the cookie value
  user_agent  text,
  created_at  bigint not null,
  expires_at  bigint not null
);
create index if not exists sessions_user_idx on sessions (user_id);
create index if not exists sessions_expiry_idx on sessions (expires_at);

create table if not exists user_preferences (
  user_id       text primary key references users (id) on delete cascade,
  palette       text not null default 'aurora' check (palette in ('aurora','studio','adaptive')),
  glass         text not null default 'full'   check (glass in ('full','lite','off')),
  reduced_motion boolean not null default false,
  volume        real not null default 0.8 check (volume >= 0 and volume <= 1),
  autoplay      boolean not null default true,
  data_saver    boolean not null default false,
  updated_at    bigint not null
);

-- ------------------------------------------------------------------- music

-- Provider-qualified metadata cache. A track is identified by (provider, provider_id)
-- so a future licensed provider can coexist with YouTube without id collisions.
create table if not exists tracks (
  id            text primary key,
  provider      text not null default 'youtube' check (provider in ('youtube','local')),
  provider_id   text not null,
  title         text not null,
  artist        text not null,
  album         text,
  thumbnail     text,
  duration_ms   bigint not null default 0 check (duration_ms >= 0),
  embeddable    boolean not null default true,
  fetched_at    bigint not null,
  unique (provider, provider_id)
);
create index if not exists tracks_provider_idx on tracks (provider, provider_id);

create table if not exists artists (
  id          text primary key,
  provider    text not null default 'youtube',
  provider_id text not null,
  name        text not null,
  thumbnail   text,
  unique (provider, provider_id)
);

-- ---------------------------------------------------------------- library

create table if not exists liked_tracks (
  user_id   text not null references users (id) on delete cascade,
  track_id  text not null references tracks (id) on delete cascade,
  created_at bigint not null,
  primary key (user_id, track_id)
);
create index if not exists liked_tracks_user_time_idx on liked_tracks (user_id, created_at desc);

create table if not exists followed_artists (
  user_id    text not null references users (id) on delete cascade,
  artist_id  text not null references artists (id) on delete cascade,
  created_at bigint not null,
  primary key (user_id, artist_id)
);

create table if not exists playlists (
  id          text primary key,
  owner_id    text not null references users (id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 80),
  description text not null default '',
  cover_url   text,
  is_public   boolean not null default false,
  created_at  bigint not null,
  updated_at  bigint not null
);
create index if not exists playlists_owner_idx on playlists (owner_id, updated_at desc);

create table if not exists playlist_items (
  playlist_id text not null references playlists (id) on delete cascade,
  track_id    text not null references tracks (id) on delete cascade,
  position    integer not null check (position >= 0),
  added_at    bigint not null,
  primary key (playlist_id, track_id)
);
create index if not exists playlist_items_order_idx on playlist_items (playlist_id, position);

create table if not exists play_history (
  id         bigserial primary key,
  user_id    text not null references users (id) on delete cascade,
  track_id   text not null references tracks (id) on delete cascade,
  played_at  bigint not null,
  progress_ms bigint not null default 0,
  completed  boolean not null default false,
  source     text not null default 'solo' check (source in ('solo','room','playlist','search'))
);
create index if not exists play_history_user_time_idx on play_history (user_id, played_at desc);
create index if not exists play_history_track_idx on play_history (track_id);

-- ------------------------------------------------------- search cache/quota

create table if not exists search_cache (
  key         text primary key,             -- sha256(normalised query + page)
  scope       text not null default 'search',
  payload     jsonb not null,
  created_at  bigint not null,
  expires_at  bigint not null
);
create index if not exists search_cache_expiry_idx on search_cache (expires_at);

-- Keeps one row per query so suggestions can be served without an API call.
create table if not exists search_terms (
  term_norm  text primary key,
  term       text not null,
  hits       integer not null default 1,
  last_used  bigint not null
);
create index if not exists search_terms_hits_idx on search_terms (hits desc, last_used desc);

-- ------------------------------------------------------------- listening rooms
-- Room *state* stays in memory for speed (playback ticks), but ownership and
-- lifecycle are recorded so a room can be recovered/diagnosed after a restart.
create table if not exists rooms (
  code        text primary key,
  host_id     text references users (id) on delete set null,
  created_at  bigint not null,
  closed_at   bigint,
  peak_peers  integer not null default 0
);

-- ------------------------------------------------------------- preferences sync
create table if not exists room_events (
  id        bigserial primary key,
  code      text not null,
  kind      text not null,
  payload   jsonb not null default '{}'::jsonb,
  at        bigint not null
);
create index if not exists room_events_code_idx on room_events (code, at desc);
