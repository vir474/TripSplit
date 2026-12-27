-- The shares a new expense starts with.
alter table members add column shares integer not null default 1 check (shares >= 1);

-- Set when someone leaves or is removed. The row stays, because past expenses
-- need it, but it is no longer linked to a user and its name can be used again.
alter table members add column left_at timestamptz;
alter table members add check (left_at is null or user_id is null);
drop index members_name_in_group;
create unique index members_name_in_group on members (group_id, lower(display_name))
  where left_at is null;

-- Members are only ever deleted along with their whole group, so every
-- reference to one below is deleted with it.
create table expenses (
  id bigint generated always as identity primary key,
  group_id bigint not null references groups on delete cascade,
  description text not null,
  -- In the currency's smallest unit.
  amount bigint not null check (amount > 0),
  date date not null,
  paid_by bigint not null references members on delete cascade,
  split_type text not null check (split_type in ('equal', 'shares', 'exact', 'percentage')),
  created_at timestamptz not null default now()
);
create index on expenses (group_id, date desc, id desc);
create index on expenses (paid_by);

create table expense_parts (
  expense_id bigint not null references expenses on delete cascade,
  member_id bigint not null references members on delete cascade,
  -- What was typed in: shares, an exact amount, or hundredths of a percent.
  -- Empty for an equal split.
  value bigint,
  -- What the person owes. The parts of an expense add up to its amount.
  amount bigint not null check (amount >= 0),
  primary key (expense_id, member_id)
);
create index on expense_parts (member_id);

create table history (
  id bigint generated always as identity primary key,
  group_id bigint not null references groups on delete cascade,
  -- Who did it.
  member_id bigint not null references members on delete cascade,
  action text not null,
  details jsonb not null,
  created_at timestamptz not null default now()
);
create index on history (group_id, id desc);
create index on history (member_id);
