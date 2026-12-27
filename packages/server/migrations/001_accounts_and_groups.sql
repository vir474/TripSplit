create table users (
  id bigint generated always as identity primary key,
  -- Google's permanent id for the person. Their email address can change.
  google_id text not null unique,
  email text not null,
  display_name text not null,
  created_at timestamptz not null default now()
);

create table sessions (
  -- A hash, so a copy of this table can't be used to sign in as someone.
  token_hash bytea primary key,
  user_id bigint not null references users on delete cascade,
  expires_at timestamptz not null
);
create index on sessions (user_id);

create table groups (
  id bigint generated always as identity primary key,
  name text not null,
  currency text not null,
  invite_token text not null unique,
  created_at timestamptz not null default now()
);

-- Someone in a group. Ordering by id gives the group's fixed member order.
create table members (
  id bigint generated always as identity primary key,
  group_id bigint not null references groups on delete cascade,
  display_name text not null,
  -- Empty until the person joins, and again if they delete their account.
  user_id bigint references users on delete set null,
  unique (group_id, user_id)
);
create unique index members_name_in_group on members (group_id, lower(display_name));
create index on members (user_id);
