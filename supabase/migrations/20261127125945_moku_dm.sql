create table public.dm_identities (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  key_id uuid not null unique,
  public_key text not null check (public_key ~ '^[A-Za-z0-9_-]{87}$'),
  version smallint not null check (version = 1),
  backup_ciphertext text not null check (backup_ciphertext ~ '^[A-Za-z0-9_-]{100,1024}$'),
  backup_iv text not null check (backup_iv ~ '^[A-Za-z0-9_-]{16}$'),
  backup_salt text not null check (backup_salt ~ '^[A-Za-z0-9_-]{22}$'),
  backup_iterations integer not null check (backup_iterations = 600000),
  unique (user_id, key_id)
);

create table public.dm_threads (
  id uuid primary key default gen_random_uuid(),
  user_a uuid not null references public.dm_identities(user_id) on delete cascade,
  user_b uuid not null references public.dm_identities(user_id) on delete cascade,
  next_seq bigint not null default 0 check (next_seq between 0 and 10000000),
  created_at timestamptz not null default now(),
  last_message_at timestamptz,
  check (user_a < user_b),
  unique (user_a, user_b)
);

create index dm_threads_user_a_recent on public.dm_threads (user_a, last_message_at desc nulls last, created_at desc);
create index dm_threads_user_b_recent on public.dm_threads (user_b, last_message_at desc nulls last, created_at desc);

create table public.dm_messages (
  thread_id uuid not null references public.dm_threads(id) on delete cascade,
  seq bigint not null check (seq > 0),
  client_id uuid not null,
  sender_id uuid not null,
  recipient_id uuid not null,
  sender_key_id uuid not null,
  recipient_key_id uuid not null,
  version smallint not null check (version = 1),
  iv text not null check (iv ~ '^[A-Za-z0-9_-]{16}$'),
  ciphertext text not null check (ciphertext ~ '^[A-Za-z0-9_-]{23,10688}$'),
  created_at timestamptz not null default now(),
  primary key (thread_id, seq),
  unique (sender_id, client_id),
  unique (thread_id, sender_key_id, recipient_key_id, iv),
  check (sender_id <> recipient_id),
  foreign key (sender_id, sender_key_id) references public.dm_identities(user_id, key_id) on delete cascade,
  foreign key (recipient_id, recipient_key_id) references public.dm_identities(user_id, key_id) on delete cascade
);

alter table public.dm_identities enable row level security;
alter table public.dm_threads enable row level security;
alter table public.dm_messages enable row level security;

revoke all on public.dm_identities, public.dm_threads, public.dm_messages from public, anon, authenticated;
grant select, insert on public.dm_identities to service_role;
grant select, insert on public.dm_threads to service_role;
grant update (next_seq, last_message_at) on public.dm_threads to service_role;
grant select, insert on public.dm_messages to service_role;

create function public.moku_start_dm(p_actor uuid, p_peer uuid)
returns public.dm_threads
language plpgsql
security invoker
set search_path = ''
as $$
declare
  result public.dm_threads;
begin
  if p_actor is null or p_peer is null or p_actor = p_peer then
    raise exception 'Invalid member pair' using errcode = '22023';
  end if;
  if not exists (select 1 from public.dm_identities where user_id = p_actor) then
    raise exception 'Set up Inbox first' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.dm_identities where user_id = p_peer) then
    raise exception 'Member has not set up Inbox' using errcode = 'P0001';
  end if;

  insert into public.dm_threads (user_a, user_b)
  values (least(p_actor, p_peer), greatest(p_actor, p_peer))
  on conflict (user_a, user_b) do nothing
  returning * into result;

  if not found then
    select * into strict result from public.dm_threads
      where user_a = least(p_actor, p_peer) and user_b = greatest(p_actor, p_peer);
  end if;
  return result;
end;
$$;

create function public.moku_append_dm(
  p_actor uuid, p_recipient uuid, p_thread uuid, p_client uuid,
  p_sender_key uuid, p_recipient_key uuid, p_version smallint,
  p_iv text, p_ciphertext text
)
returns public.dm_messages
language plpgsql
security invoker
set search_path = ''
as $$
declare
  thread public.dm_threads;
  message public.dm_messages;
  event_payload jsonb;
begin
  -- The row lock keeps the cursor in commit order for this thread.
  select * into thread from public.dm_threads
    where id = p_thread and p_actor in (user_a, user_b)
    for update;
  if not found then
    raise exception 'Conversation not found' using errcode = 'P0002';
  end if;
  if p_recipient is distinct from (case when thread.user_a = p_actor then thread.user_b else thread.user_a end)
    or not exists (select 1 from public.dm_identities where user_id = p_actor and key_id = p_sender_key)
    or not exists (select 1 from public.dm_identities where user_id = p_recipient and key_id = p_recipient_key)
    or p_version is distinct from 1 then
    raise exception 'Conversation identity changed' using errcode = 'P0001';
  end if;

  select * into message from public.dm_messages where sender_id = p_actor and client_id = p_client;
  if found then
    if (message.thread_id, message.recipient_id, message.sender_key_id, message.recipient_key_id, message.version, message.iv, message.ciphertext)
        is distinct from (p_thread, p_recipient, p_sender_key, p_recipient_key, p_version, p_iv, p_ciphertext) then
      raise exception 'Message ID already used' using errcode = '23505';
    end if;
    return message;
  end if;

  insert into public.dm_messages (
    thread_id, seq, client_id, sender_id, recipient_id, sender_key_id, recipient_key_id, version, iv, ciphertext, created_at
  ) values (
    p_thread, thread.next_seq + 1, p_client, p_actor, p_recipient,
    p_sender_key, p_recipient_key, p_version, p_iv, p_ciphertext, clock_timestamp()
  ) returning * into message;
  update public.dm_threads set next_seq = message.seq, last_message_at = message.created_at where id = p_thread;

  event_payload := jsonb_build_object('message', jsonb_build_object(
    'threadId', message.thread_id, 'seq', message.seq, 'clientId', message.client_id,
    'senderId', message.sender_id, 'recipientId', message.recipient_id, 'senderKeyId', message.sender_key_id,
    'recipientKeyId', message.recipient_key_id, 'version', message.version, 'iv', message.iv,
    'ciphertext', message.ciphertext, 'createdAt', message.created_at
  ));
  begin
    perform realtime.send(event_payload, 'dm:changed', 'moku:user:' || p_actor::text, true);
    perform realtime.send(event_payload, 'dm:changed', 'moku:user:' || p_recipient::text, true);
  exception when others then
    -- HTTP catch-up can still deliver the stored message when Broadcast is unavailable.
    raise log 'Moku DM Realtime notification failed (%)', sqlstate;
  end;
  return message;
end;
$$;

revoke all on function public.moku_start_dm(uuid, uuid) from public, anon, authenticated;
revoke all on function public.moku_append_dm(uuid, uuid, uuid, uuid, uuid, uuid, smallint, text, text) from public, anon, authenticated;
grant execute on function public.moku_start_dm(uuid, uuid) to service_role;
grant execute on function public.moku_append_dm(uuid, uuid, uuid, uuid, uuid, uuid, smallint, text, text) to service_role;
