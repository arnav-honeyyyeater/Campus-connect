create extension if not exists pg_cron with schema pg_catalog;
create schema moku_private;
revoke all on schema moku_private from public, anon, authenticated;
grant usage on schema moku_private to service_role;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 60),
  bio text not null default '' check (char_length(bio) <= 160),
  study_tags text[] not null default '{}' check (cardinality(study_tags) <= 8),
  avatar_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.study_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  start_request_id uuid not null,
  mode text not null check (mode in ('25/5', '50/10')),
  topic text not null check (char_length(btrim(topic)) between 1 and 80),
  phase text not null default 'focus' check (phase in ('focus', 'break')),
  status text not null default 'running' check (status in ('running', 'paused', 'finished', 'cancelled')),
  deadline_at timestamptz,
  paused_remaining interval,
  revision integer not null default 1 check (revision > 0),
  focus_completed_at timestamptz,
  focus_ist_date date generated always as ((focus_completed_at at time zone 'Asia/Kolkata')::date) stored,
  created_at timestamptz not null default now(),
  unique (user_id, start_request_id),
  check ((status = 'running' and deadline_at is not null and paused_remaining is null)
    or (status = 'paused' and deadline_at is null and paused_remaining is not null and paused_remaining > interval '0 seconds')
    or (status in ('finished', 'cancelled') and deadline_at is null and paused_remaining is null)),
  check ((phase = 'break') = (focus_completed_at is not null)),
  check (status <> 'finished' or phase = 'break'),
  check (status <> 'cancelled' or phase = 'focus')
);
create unique index study_one_open_per_user on public.study_sessions(user_id)
  where status in ('running', 'paused');
create index study_due on public.study_sessions(deadline_at) where status = 'running';
create index study_credit on public.study_sessions(user_id, focus_ist_date) where focus_completed_at is not null;
create index study_recent on public.study_sessions(user_id, focus_completed_at desc) where focus_completed_at is not null;

create table public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null default 'post' check (kind in ('post', 'study_card')),
  body text check (char_length(body) <= 1000),
  image_path text unique,
  ist_date date,
  study_seconds integer,
  study_session_count integer,
  study_label text check (char_length(study_label) <= 60),
  created_at timestamptz not null default now(),
  check (
    (kind = 'post' and (coalesce(char_length(btrim(body)), 0) > 0 or image_path is not null)
      and ist_date is null and study_seconds is null and study_session_count is null and study_label is null)
    or (kind = 'study_card' and body is null and image_path is null and ist_date is not null
      and study_seconds is not null and study_seconds > 0 and study_session_count is not null and study_session_count > 0)
  )
);
create unique index posts_study_day on public.posts(author_id, ist_date) where kind = 'study_card';
create index posts_feed_order on public.posts(created_at desc, id desc);
create index posts_author on public.posts(author_id);

create table public.post_hearts (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  primary key (post_id, user_id)
);
create index post_hearts_user on public.post_hearts(user_id);

create table public.post_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);
create index post_comments_page on public.post_comments(post_id, created_at desc, id desc);
create index post_comments_author on public.post_comments(author_id);

create table public.notes (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  body text check (char_length(body) <= 60),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);
create index notes_expiration on public.notes(expires_at);

alter table public.profiles enable row level security;
alter table public.study_sessions enable row level security;
alter table public.posts enable row level security;
alter table public.post_hearts enable row level security;
alter table public.post_comments enable row level security;
alter table public.notes enable row level security;
revoke all on public.profiles, public.study_sessions, public.posts, public.post_hearts, public.post_comments, public.notes
  from public, anon, authenticated;
grant select, insert, update, delete on public.profiles, public.study_sessions, public.posts, public.post_hearts,
  public.post_comments, public.notes to service_role;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('moku-media', 'moku-media', false, 1048576, array['image/webp']);

create policy moku_realtime_receive on realtime.messages for select to authenticated
using (
  extension = 'broadcast'
  and (select auth.uid()) is not null
  and coalesce((select auth.jwt())->>'is_anonymous', 'false') = 'false'
  and (
    (select realtime.topic()) = 'moku:discover'
    or (select realtime.topic()) = ('moku:user:' || (select auth.uid())::text)
  )
);

create function moku_private.profile_json(p public.profiles)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'username', p.username, 'displayName', p.display_name,
    'bio', p.bio, 'studyTags', p.study_tags,
    'avatarUrl', case when p.avatar_path is not null
      then '/api/profile/avatar/' || p.id::text || '?v=' || p.avatar_path end
  );
$$;

create function moku_private.study_seconds(p_user uuid, p_day date)
returns integer language sql stable set search_path = '' as $$
  select coalesce(sum(case when s.mode = '25/5' then 1500 else 3000 end), 0)::integer
    from public.study_sessions s
    where s.user_id = p_user and s.focus_ist_date = p_day and s.focus_completed_at is not null;
$$;

create function moku_private.session_json(s public.study_sessions)
returns jsonb language sql stable set search_path = '' as $$
  select case when s.id is null then null else jsonb_build_object(
    'id', s.id, 'mode', s.mode, 'topic', s.topic, 'phase', s.phase, 'status', s.status,
    'deadlineAt', s.deadline_at,
    'remainingMs', ceil(extract(epoch from s.paused_remaining) * 1000)::integer,
    'revision', s.revision
  ) end;
$$;

create function moku_private.advance_study(p_id uuid, p_now timestamptz)
returns void language plpgsql set search_path = '' as $$
declare
  s public.study_sessions%rowtype;
  v_break_deadline timestamptz;
begin
  select * into s from public.study_sessions where id = p_id for update;
  if not found or s.status <> 'running' or s.deadline_at > p_now then return; end if;

  if s.phase = 'focus' then
    v_break_deadline := s.deadline_at + case when s.mode = '25/5' then interval '5 minutes' else interval '10 minutes' end;
    update public.study_sessions
    set focus_completed_at = s.deadline_at, phase = 'break',
        status = case when v_break_deadline <= p_now then 'finished' else 'running' end,
        deadline_at = case when v_break_deadline > p_now then v_break_deadline end,
        revision = s.revision + 1
    where id = s.id;
  else
    update public.study_sessions
    set status = 'finished', deadline_at = null, revision = s.revision + 1
    where id = s.id;
  end if;
end;
$$;

create function moku_private.sweep_study()
returns void language plpgsql set search_path = '' as $$
declare
  v_due uuid;
  v_now timestamptz := clock_timestamp();
begin
  for v_due in select id from public.study_sessions
    where status = 'running' and deadline_at <= v_now
    order by deadline_at limit 100 for update skip locked
  loop
    perform moku_private.advance_study(v_due, v_now);
  end loop;
end;
$$;

create function moku_private.study_changed()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_discover boolean := new.phase = 'focus' and new.status = 'running';
begin
  if tg_op = 'UPDATE' then
    v_discover := v_discover or (old.phase = 'focus' and old.status = 'running');
  end if;
  begin
    perform realtime.send(jsonb_build_object(
      'id', new.id, 'revision', new.revision, 'mode', new.mode, 'phase', new.phase,
      'status', new.status, 'deadlineAt', new.deadline_at
    ), 'study:changed', 'moku:user:' || new.user_id::text, true);
    if v_discover then
      perform realtime.send('{}'::jsonb, 'study:changed', 'moku:discover', true);
    end if;
  exception when others then
    raise warning 'Could not publish a Moku study transition: %', sqlstate;
  end;
  return new;
end;
$$;
create trigger study_changed after insert or update of revision on public.study_sessions
for each row execute function moku_private.study_changed();

create function public.moku_study_state(p_actor uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_day date := (v_now at time zone 'Asia/Kolkata')::date;
  s public.study_sessions%rowtype;
begin
  select * into s from public.study_sessions
    where user_id = p_actor and status = 'running' and deadline_at <= v_now for update;
  if found then
    v_now := clock_timestamp();
    v_day := (v_now at time zone 'Asia/Kolkata')::date;
    perform moku_private.advance_study(s.id, v_now);
  end if;
  select * into s from public.study_sessions where user_id = p_actor and status in ('running', 'paused');
  return jsonb_build_object(
    'session', moku_private.session_json(s),
    'todaySeconds', moku_private.study_seconds(p_actor, v_day),
    'istDate', v_day, 'serverNow', v_now
  );
end;
$$;

create function public.moku_study_command(
  p_actor uuid, p_action text, p_session uuid default null, p_revision integer default null,
  p_mode text default null, p_topic text default null, p_request uuid default null
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  s public.study_sessions%rowtype;
  v_now timestamptz;
  v_has_session boolean;
  v_conflict boolean := false;
begin
  perform 1 from public.profiles where id = p_actor for update;
  if not found then raise no_data_found; end if;

  select * into s from public.study_sessions
    where user_id = p_actor and status in ('running', 'paused') for update;
  v_has_session := found;
  v_now := clock_timestamp();
  if v_has_session and s.status = 'running' and s.deadline_at <= v_now then
    perform moku_private.advance_study(s.id, v_now);
    select * into s from public.study_sessions where id = s.id;
    v_has_session := s.status in ('running', 'paused');
  end if;

  if p_action = 'start' then
    if p_mode is null or p_mode not in ('25/5', '50/10') or p_request is null or p_topic is null then
      raise invalid_parameter_value;
    end if;
    if exists (select 1 from public.study_sessions where user_id = p_actor and start_request_id = p_request) then
      return public.moku_study_state(p_actor);
    end if;
    if v_has_session then
      v_conflict := true;
    else
      insert into public.study_sessions(user_id, start_request_id, mode, topic, deadline_at, created_at)
      values (p_actor, p_request, p_mode, p_topic,
        v_now + case when p_mode = '25/5' then interval '25 minutes' else interval '50 minutes' end, v_now);
    end if;
  elsif p_action not in ('pause', 'resume', 'end') or p_action is null then
    raise invalid_parameter_value;
  elsif not v_has_session or s.id is distinct from p_session or s.revision is distinct from p_revision then
    v_conflict := true;
  elsif p_action = 'pause' and s.status = 'running' then
    update public.study_sessions
    set status = 'paused', paused_remaining = s.deadline_at - v_now, deadline_at = null, revision = s.revision + 1
    where id = s.id;
  elsif p_action = 'resume' and s.status = 'paused' then
    update public.study_sessions
    set status = 'running', deadline_at = v_now + s.paused_remaining, paused_remaining = null, revision = s.revision + 1
    where id = s.id;
  elsif p_action = 'end' then
    update public.study_sessions
    set status = case when s.phase = 'focus' then 'cancelled' else 'finished' end,
        deadline_at = null, paused_remaining = null, revision = s.revision + 1
    where id = s.id;
  else
    v_conflict := true;
  end if;
  return public.moku_study_state(p_actor) || jsonb_build_object('conflict', v_conflict);
end;
$$;

create function moku_private.post_json(p public.posts, p_actor uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'kind', p.kind, 'author', moku_private.profile_json(author),
    'text', p.body,
    'imageUrl', case when p.image_path is not null then '/api/feed/' || p.id::text || '/image' end,
    'createdAt', p.created_at, 'istDate', p.ist_date, 'studySeconds', p.study_seconds,
    'studySessionCount', p.study_session_count, 'studyLabel', p.study_label,
    'heartCount', (select count(*) from public.post_hearts h where h.post_id = p.id),
    'commentCount', (select count(*) from public.post_comments c where c.post_id = p.id),
    'hearted', exists (select 1 from public.post_hearts h where h.post_id = p.id and h.user_id = p_actor)
  ) from public.profiles author where author.id = p.author_id;
$$;

create function public.moku_post(p_actor uuid, p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select moku_private.post_json(p, p_actor) from public.posts p where p.id = p_id;
$$;

create function public.moku_feed(p_actor uuid, p_limit integer, p_before timestamptz default null, p_before_id uuid default null)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(moku_private.post_json(p, p_actor) order by p.created_at desc, p.id desc), '[]'::jsonb)
  from (
    select item.* from public.posts item
    where p_before is null or (item.created_at, item.id) < (p_before, p_before_id)
    order by item.created_at desc, item.id desc
    limit least(greatest(p_limit, 1), 51)
  ) p;
$$;

create function public.moku_study_card(p_actor uuid, p_label text default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  s public.study_sessions%rowtype;
  p public.posts%rowtype;
  v_now timestamptz;
  v_day date;
  v_seconds integer;
  v_count integer;
begin
  perform 1 from public.profiles where id = p_actor for update;
  if not found then raise no_data_found; end if;
  select * into s from public.study_sessions
    where user_id = p_actor and status = 'running' for update;
  v_now := clock_timestamp();
  if s.deadline_at <= v_now then perform moku_private.advance_study(s.id, v_now); end if;
  v_day := (v_now at time zone 'Asia/Kolkata')::date;
  select count(*), coalesce(sum(case when mode = '25/5' then 1500 else 3000 end), 0)
    into v_count, v_seconds from public.study_sessions
    where user_id = p_actor and focus_ist_date = v_day and focus_completed_at is not null;
  if v_count = 0 then return null; end if;
  insert into public.posts(author_id, kind, ist_date, study_seconds, study_session_count, study_label)
  values (p_actor, 'study_card', v_day, v_seconds, v_count, nullif(btrim(p_label), ''))
  on conflict (author_id, ist_date) where kind = 'study_card'
  do update set study_seconds = excluded.study_seconds, study_session_count = excluded.study_session_count,
    study_label = case when p_label is null then posts.study_label else excluded.study_label end
  returning * into p;
  return moku_private.post_json(p, p_actor);
end;
$$;

create function public.moku_heart(p_actor uuid, p_post uuid, p_hearted boolean)
returns jsonb language plpgsql set search_path = '' as $$
begin
  perform 1 from public.posts where id = p_post for key share;
  if not found then raise no_data_found; end if;
  if p_hearted then
    insert into public.post_hearts(post_id, user_id) values (p_post, p_actor) on conflict do nothing;
  else
    delete from public.post_hearts where post_id = p_post and user_id = p_actor;
  end if;
  return jsonb_build_object(
    'hearted', p_hearted, 'heartCount', (select count(*) from public.post_hearts h where h.post_id = p_post)
  );
end;
$$;

create function moku_private.comment_json(c public.post_comments)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'author', moku_private.profile_json(author), 'text', c.body, 'createdAt', c.created_at
  ) from public.profiles author where author.id = c.author_id;
$$;

create function public.moku_comments(p_post uuid, p_limit integer, p_before timestamptz default null, p_before_id uuid default null)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  if not exists (select 1 from public.posts where id = p_post) then raise no_data_found; end if;
  return (
    select coalesce(jsonb_agg(moku_private.comment_json(c) order by c.created_at desc, c.id desc), '[]'::jsonb)
    from (
      select item.* from public.post_comments item where item.post_id = p_post
        and (p_before is null or (item.created_at, item.id) < (p_before, p_before_id))
      order by item.created_at desc, item.id desc
      limit least(greatest(p_limit, 1), 51)
    ) c
  );
end;
$$;

create function public.moku_add_comment(p_actor uuid, p_post uuid, p_body text)
returns jsonb language plpgsql set search_path = '' as $$
declare
  c public.post_comments%rowtype;
begin
  perform 1 from public.posts where id = p_post for key share;
  if not found then raise no_data_found; end if;
  insert into public.post_comments(post_id, author_id, body) values (p_post, p_actor, p_body) returning * into c;
  return moku_private.comment_json(c);
end;
$$;

create function moku_private.note_json(n public.notes, p_day date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', n.user_id, 'author', moku_private.profile_json(author),
    'text', n.body, 'todaySeconds', moku_private.study_seconds(n.user_id, p_day),
    'createdAt', n.created_at, 'expiresAt', n.expires_at
  ) from public.profiles author where author.id = n.user_id;
$$;

create function public.moku_notes()
returns jsonb language sql stable set search_path = '' as $$
  with today as (select (now() at time zone 'Asia/Kolkata')::date as ist_date),
  completed as (
    select s.user_id, sum(case when s.mode = '25/5' then 1500 else 3000 end) as seconds,
      max(s.focus_completed_at) as last_session
    from public.study_sessions s cross join today
    where s.focus_ist_date = today.ist_date and s.focus_completed_at is not null
    group by s.user_id
  )
  select coalesce(jsonb_agg(result.item order by result.created_at desc, result.id), '[]'::jsonb)
  from (
    select p.id, greatest(n.created_at, c.last_session) as created_at, jsonb_build_object(
      'id', p.id, 'author', moku_private.profile_json(p), 'text', n.body,
      'todaySeconds', coalesce(c.seconds, 0), 'createdAt', coalesce(n.created_at, c.last_session),
      'expiresAt', coalesce(n.expires_at, ((today.ist_date + 1)::timestamp at time zone 'Asia/Kolkata')),
      'hasNote', n.user_id is not null
    ) as item
    from public.profiles p cross join today
    left join public.notes n on n.user_id = p.id and n.expires_at > now()
    left join completed c on c.user_id = p.id
    where n.user_id is not null or c.user_id is not null
    order by created_at desc, p.id limit 60
  ) result;
$$;

create function public.moku_save_note(p_actor uuid, p_body text default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  n public.notes%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  insert into public.notes(user_id, body, created_at, expires_at)
  values (p_actor, nullif(btrim(p_body), ''), v_now, v_now + interval '24 hours')
  on conflict (user_id) do update
    set body = excluded.body, created_at = excluded.created_at, expires_at = excluded.expires_at
  returning * into n;
  return moku_private.note_json(n, (v_now at time zone 'Asia/Kolkata')::date) || '{"hasNote":true}'::jsonb;
end;
$$;

create function public.moku_discover(p_query text default '')
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(result.item order by result.is_idle, result.last_session desc nulls last, result.sort_name, result.id), '[]'::jsonb)
  from (
    select
      jsonb_build_object(
        'profile', moku_private.profile_json(p),
        'live', case when live.id is not null then
          jsonb_build_object('topic', live.topic, 'deadlineAt', live.deadline_at, 'mode', live.mode)
        end
      ) as item,
      live.id is null as is_idle, recent.last_session, lower(p.display_name) as sort_name, p.id
    from public.profiles p
    left join public.study_sessions live on live.user_id = p.id
      and live.phase = 'focus' and live.status = 'running' and live.deadline_at > now()
    left join lateral (
      select focus_completed_at as last_session from public.study_sessions
      where user_id = p.id and focus_completed_at is not null
      order by focus_completed_at desc limit 1
    ) recent on true
    where p_query = '' or strpos(p.username, lower(p_query)) > 0
      or strpos(lower(p.display_name), lower(p_query)) > 0
      or exists (select 1 from unnest(p.study_tags) tag where strpos(lower(tag), lower(p_query)) > 0)
    order by is_idle, recent.last_session desc nulls last, sort_name, p.id
    limit 48
  ) result;
$$;

revoke all on all functions in schema moku_private from public, anon, authenticated;
grant execute on all functions in schema moku_private to service_role;
do $$
declare
  v_function regprocedure;
begin
  for v_function in select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and left(p.proname, 5) = 'moku_'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_function);
    execute format('grant execute on function %s to service_role', v_function);
  end loop;
end;
$$;

select cron.schedule('moku-advance-study', '* * * * *', 'select moku_private.sweep_study()');
select cron.schedule('moku-expire-notes', '13 * * * *', 'delete from public.notes where expires_at <= now()');
select cron.schedule('moku-cron-history', '23 2 * * *', $$delete from cron.job_run_details where end_time < now() - interval '2 days' and jobid in (select jobid from cron.job where jobname like 'moku-%')$$);
