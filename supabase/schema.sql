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

-- Face ID / Passkey: ein Passkey zählt wie Passwort + Code, aber nur, wenn ALLE
-- Passkeys des Kontos mit zweitem Faktor bestätigt wurden. Supabase erlaubt das
-- Anlegen eines Passkeys schon mit Passwort allein; ein so untergeschobener
-- Passkey sperrt deshalb jede Passkey-Anmeldung, bis er mit Code gelöscht ist.
create table if not exists public.passkey_trust (
  user_id    uuid not null references auth.users(id) on delete cascade default auth.uid(),
  cred_id    uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id, cred_id)
);
alter table public.passkey_trust enable row level security;
drop policy if exists own_trust on public.passkey_trust;
create policy own_trust on public.passkey_trust for all to authenticated
  using (user_id = auth.uid() and coalesce(auth.jwt()->>'aal','') = 'aal2')
  with check (user_id = auth.uid() and coalesce(auth.jwt()->>'aal','') = 'aal2');
revoke all on public.passkey_trust from anon;

create or replace function public.passkeys_trusted(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.passkey_trust t join auth.webauthn_credentials w
                   on w.id = t.cred_id and w.user_id = t.user_id where t.user_id = u)
     and not exists (select 1 from auth.webauthn_credentials w where w.user_id = u
                       and not exists (select 1 from public.passkey_trust t
                                        where t.user_id = u and t.cred_id = w.id))
$$;
revoke all on function public.passkeys_trusted(uuid) from public, anon, authenticated;

create or replace function public.is_me(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select u = auth.uid() and (
    coalesce(auth.jwt()->>'aal','') = 'aal2'
    or (exists (select 1 from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]'::jsonb)) a
                 where a->>'method' = 'passkey')
        and public.passkeys_trusted(u)))
$$;
revoke all on function public.is_me(uuid) from public, anon;
grant execute on function public.is_me(uuid) to authenticated;

-- Für App und Edge Functions: reicht die aktuelle Anmeldung?
create or replace function public.session_ok() returns boolean
language sql stable security definer set search_path = '' as $$ select public.is_me(auth.uid()) $$;
revoke all on function public.session_ok() from public, anon;
grant execute on function public.session_ok() to authenticated;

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
