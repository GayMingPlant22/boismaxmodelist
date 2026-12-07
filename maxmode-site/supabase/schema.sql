-- =====================================================================
--  Max Mode List - database schema (run once in Supabase > SQL Editor)
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- profiles (one per login) ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null default 'Player',
  avatar_url text,
  role text not null default 'pending' check (role in ('pending','member','admin')),
  created_at timestamptz not null default now()
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('member','admin'));
$$;

-- every new login (Discord or email) starts on the waiting list
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name',
             new.raw_user_meta_data->>'user_name', split_part(new.email, '@', 1), 'Player'),
    new.raw_user_meta_data->>'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- site settings (single row) ----------
create table if not exists public.site_settings (
  id int primary key default 1 check (id = 1),
  site_name text not null default 'Max Mode List',
  tagline text default 'A community list of the hardest max modes',
  logo_url text,
  about text default 'Welcome to the list!',
  discord_invite text,
  main_cutoff int not null default 75,
  extended_cutoff int not null default 150
);
insert into public.site_settings (id) values (1) on conflict do nothing;

-- ---------- max modes ----------
create table if not exists public.maxmodes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  creator text,
  list text not null check (list in ('median','absolute')),
  position int not null,
  skill_points int not null default 0 check (skill_points >= 0),
  rng int not null default 0 check (rng between 0 and 10),
  thumbnail_url text,
  video_url text,
  description text,
  created_at timestamptz not null default now()
);

-- ---------- completions (player submissions) ----------
create table if not exists public.completions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  mode_id uuid not null references public.maxmodes(id) on delete cascade,
  proof_url text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  unique (user_id, mode_id)
);

-- ---------- packs ----------
create table if not exists public.packs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  reward text,
  reward_points int not null default 0,
  list text not null default 'both' check (list in ('median','absolute','both')),
  thumbnail_url text,
  created_at timestamptz not null default now()
);
create table if not exists public.pack_modes (
  pack_id uuid references public.packs(id) on delete cascade,
  mode_id uuid references public.maxmodes(id) on delete cascade,
  primary key (pack_id, mode_id)
);

-- ---------- changelog ----------
create table if not exists public.changelog (
  id uuid primary key default gen_random_uuid(),
  list text not null check (list in ('median','absolute')),
  body text not null,
  created_at timestamptz not null default now()
);

-- ---------- titles ----------
create table if not exists public.titles (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  color text not null default '#ffd166',
  description text
);
create table if not exists public.user_titles (
  user_id uuid references public.profiles(id) on delete cascade,
  title_id uuid references public.titles(id) on delete cascade,
  primary key (user_id, title_id)
);

-- ---------- ordering helpers (admin only) ----------
create or replace function public.move_mode(p_id uuid, p_pos int) returns void
language plpgsql security definer set search_path = public as $$
declare l text; old_pos int; total int;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select list, position into l, old_pos from public.maxmodes where id = p_id;
  select count(*) into total from public.maxmodes where list = l;
  p_pos := greatest(1, least(p_pos, total));
  if p_pos < old_pos then
    update public.maxmodes set position = position + 1
      where list = l and position >= p_pos and position < old_pos;
  elsif p_pos > old_pos then
    update public.maxmodes set position = position - 1
      where list = l and position > old_pos and position <= p_pos;
  end if;
  update public.maxmodes set position = p_pos where id = p_id;
end $$;

create or replace function public.swap_modes(p_a uuid, p_b uuid) returns void
language plpgsql security definer set search_path = public as $$
declare la text; lb text; pa int; pb int;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select list, position into la, pa from public.maxmodes where id = p_a;
  select list, position into lb, pb from public.maxmodes where id = p_b;
  if la is distinct from lb then raise exception 'modes are on different lists'; end if;
  update public.maxmodes set position = pb where id = p_a;
  update public.maxmodes set position = pa where id = p_b;
end $$;

create or replace function public.remove_mode(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l text; old_pos int;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select list, position into l, old_pos from public.maxmodes where id = p_id;
  delete from public.maxmodes where id = p_id;
  update public.maxmodes set position = position - 1 where list = l and position > old_pos;
end $$;

-- ---------- row level security ----------
alter table public.profiles      enable row level security;
alter table public.site_settings enable row level security;
alter table public.maxmodes      enable row level security;
alter table public.completions   enable row level security;
alter table public.packs         enable row level security;
alter table public.pack_modes    enable row level security;
alter table public.changelog     enable row level security;
alter table public.titles        enable row level security;
alter table public.user_titles   enable row level security;

-- profiles: whitelisted players are public; you always see yourself; admin sees all
create policy "profiles read"   on public.profiles for select
  using (role in ('member','admin') or id = auth.uid() or public.is_admin());
create policy "profiles admin update" on public.profiles for update
  using (public.is_admin()) with check (public.is_admin());
create policy "profiles admin delete" on public.profiles for delete using (public.is_admin());

-- public read, admin write
do $$
declare t text;
begin
  foreach t in array array['site_settings','maxmodes','packs','pack_modes','changelog','titles','user_titles'] loop
    execute format('create policy "%1$s read" on public.%1$s for select using (true)', t);
    execute format('create policy "%1$s admin insert" on public.%1$s for insert with check (public.is_admin())', t);
    execute format('create policy "%1$s admin update" on public.%1$s for update using (public.is_admin()) with check (public.is_admin())', t);
    execute format('create policy "%1$s admin delete" on public.%1$s for delete using (public.is_admin())', t);
  end loop;
end $$;

-- completions: approved ones are public; you see your own; only whitelisted players can submit
create policy "completions read" on public.completions for select
  using (status = 'approved' or user_id = auth.uid() or public.is_admin());
create policy "completions insert" on public.completions for insert
  with check (user_id = auth.uid() and public.is_member() and status = 'pending');
create policy "completions admin update" on public.completions for update
  using (public.is_admin()) with check (public.is_admin());
create policy "completions delete" on public.completions for delete
  using (public.is_admin() or (user_id = auth.uid() and status = 'pending'));

-- =====================================================================
--  AFTER you create your admin user (Authentication > Users > Add user),
--  run this ONE line (edit the email if needed):
--
--  update public.profiles set role = 'admin'
--   where id = (select id from auth.users where email = 'gamingplant58@gmail.com');
-- =====================================================================
