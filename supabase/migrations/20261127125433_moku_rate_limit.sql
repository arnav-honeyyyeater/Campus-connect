create table moku_private.rate_events (
  scope_id text not null,
  occurred_at timestamptz not null,
  id uuid not null default gen_random_uuid(),
  primary key (scope_id, occurred_at, id)
);
create index moku_rate_expiration on moku_private.rate_events(occurred_at);
grant select, insert, delete on moku_private.rate_events to service_role;

create function public.moku_rate_limit(p_keys text[], p_limits integer[], p_window_ms integer)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_lock bigint;
  v_request record;
  v_now timestamptz;
  v_oldest timestamptz;
  v_seen integer;
  v_retry_ms bigint := 0;
  v_interval interval;
begin
  if cardinality(p_keys) not between 1 and 2 or cardinality(p_keys) <> cardinality(p_limits)
    or p_window_ms not between 1000 and 600000 then
    raise invalid_parameter_value;
  end if;

  for v_lock in
    select distinct hashtextextended(key, 0) as lock_key from unnest(p_keys) key order by lock_key
  loop
    perform pg_advisory_xact_lock(v_lock);
  end loop;

  v_now := clock_timestamp();
  v_interval := p_window_ms * interval '1 millisecond';
  delete from moku_private.rate_events where scope_id = any(p_keys) and occurred_at <= v_now - v_interval;

  for v_request in select * from unnest(p_keys, p_limits) as requested(key, maximum)
  loop
    select count(*), min(occurred_at) into v_seen, v_oldest
      from moku_private.rate_events where scope_id = v_request.key;
    if v_seen >= v_request.maximum then
      v_retry_ms := greatest(v_retry_ms, ceil(extract(epoch from (v_oldest + v_interval - v_now)) * 1000)::bigint);
    end if;
  end loop;

  if v_retry_ms > 0 then return jsonb_build_object('retryMs', v_retry_ms); end if;
  insert into moku_private.rate_events(scope_id, occurred_at) select key, v_now from unnest(p_keys) key;
  return '{"retryMs":0}'::jsonb;
end;
$$;

revoke all on function public.moku_rate_limit(text[], integer[], integer) from public, anon, authenticated;
grant execute on function public.moku_rate_limit(text[], integer[], integer) to service_role;

select cron.schedule('moku-expire-rate-events', '*/15 * * * *',
  $$delete from moku_private.rate_events where occurred_at <= now() - interval '10 minutes'$$);
