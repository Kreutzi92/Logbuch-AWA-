-- Schichtwerk: Datenbank für Konten, Sync und Push.
-- Jeder Nutzer sieht und ändert nur seine eigenen Zeilen, und nur nach
-- Anmeldung MIT zweitem Faktor (aal2).

create table if not exists public.entries (
  user_id    uuid not null references auth.users(id) on delete cascade default auth.uid(),
  id         text not null,
  data       jsonb,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists entries_sync on public.entries (user_id, updated_at);
create index if not exists entries_push on public.entries (id) where id = 'push';

create table if not exists public.push_subs (
  endpoint   text primary key,
  user_id    uuid not null references auth.users(id) on delete cascade default auth.uid(),
  p256dh     text not null,
  auth       text not null,
  ua         text,
  created_at timestamptz not null default now()
);

-- Serverzeit statt Handyzeit für den Abgleich
create or replace function public.touch() returns trigger language plpgsql as $$
begin new.updated_at := clock_timestamp(); return new; end $$;
drop trigger if exists entries_touch on public.entries;
create trigger entries_touch before insert or update on public.entries
  for each row execute function public.touch();

alter table public.entries   enable row level security;
alter table public.push_subs enable row level security;

create or replace function public.is_me(u uuid) returns boolean language sql stable as $$
  select u = auth.uid() and coalesce(auth.jwt()->>'aal','') = 'aal2'
$$;

drop policy if exists own_entries on public.entries;
create policy own_entries on public.entries for all to authenticated
  using (public.is_me(user_id)) with check (public.is_me(user_id));
drop policy if exists own_subs on public.push_subs;
create policy own_subs on public.push_subs for all to authenticated
  using (public.is_me(user_id)) with check (public.is_me(user_id));

revoke all on public.entries, public.push_subs from anon;

-- Konto selbst löschen (DSGVO): löscht Nutzer samt aller Einträge
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(auth.jwt()->>'aal','') <> 'aal2' then raise exception 'aal2 required'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Dienstplan-Foto: nur ein Zähler pro Person und Tag (Kostenbremse), keine Bilder
create table if not exists public.roster_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  n int not null default 0,
  primary key (user_id, day)
);
alter table public.roster_usage enable row level security;
revoke all on public.roster_usage from anon, authenticated;
