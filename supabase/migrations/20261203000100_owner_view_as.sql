-- Read the employee's data through existing RLS. No employee credential is issued.
create function public.mrp_view_as_read(
  p_member uuid,
  p_resource text,
  p_offset integer default 0,
  p_key text default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  claims text := current_setting('request.jwt.claims', true);
  subject text := current_setting('request.jwt.claim.sub', true);
  employee record;
  result jsonb;
begin
  if current_user <> 'authenticated' or actor is null
     or public.mrp_role() is distinct from 'owner'
     or public.mrp_my_owner() is distinct from actor
     or p_member is null or p_member = actor then
    raise insufficient_privilege using message = 'Only the team Owner can use View As User';
  end if;

  select r.member, r.role, coalesce(nullif(btrim(r.name), ''), r.email, 'Team member') as label
    into employee
    from public.mrp_team_roster() r where r.member = p_member;
  if not found or employee.role not in ('admin', 'manager', 'user', 'viewer') then
    raise insufficient_privilege using message = 'This employee is not on your team';
  end if;

  if p_resource = 'context' then
    return to_jsonb(employee);
  end if;

  -- Keep the authenticated database role. Only the subject of these fixed reads changes.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_member, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_member::text, true);

  if public.mrp_my_owner() is distinct from actor or public.mrp_role() is distinct from employee.role then
    raise insufficient_privilege using message = 'This employee is not on your team';
  end if;

  case p_resource
    when 'docs' then
      select jsonb_agg(d order by d.path) into result
        from (select path, data from public.docs where owner = actor
              order by path limit 500 offset greatest(p_offset, 0)) d;
    when 'messages' then
      select jsonb_build_object(
        'people', coalesce((select jsonb_agg(r) from public.mrp_msg_people() r), '[]'::jsonb),
        'members', coalesce((select jsonb_agg(r) from
          (select conv_id, user_id, last_read_at, history_from from public.mrp_conv_members) r), '[]'::jsonb),
        'conversations', coalesce((select jsonb_agg(r) from
          (select id, kind, title, created_at, visit_path from public.mrp_conversations where owner = actor) r), '[]'::jsonb),
        'messages', coalesce((select jsonb_agg(r order by r.created_at, r.id) from
          (select id, conv_id, sender, body, visit_no, created_at from public.mrp_messages
           order by created_at desc, id desc limit 1500) r), '[]'::jsonb)
      ) into result;
    when 'inbox' then
      select jsonb_build_object(
        'assignments', coalesce((select jsonb_agg(r) from public.mrp_assignments r where r.owner = actor and r.assigned_to = p_member), '[]'::jsonb),
        'notifications', coalesce((select jsonb_agg(r) from public.mrp_notifications r where r.owner = actor and r.user_id = p_member), '[]'::jsonb)
      ) into result;
    when 'route_checks' then
      select jsonb_agg(r) into result from
        (select visit_path, level, reasons, address, reviewed_at, reviewed_by
         from public.mrp_route_checks where owner = actor and check_date = p_key::date) r;
    when 'roster' then
      select jsonb_agg(r) into result from public.mrp_team_roster() r;
    when 'history' then
      select jsonb_agg(r) into result from public.mrp_record_history(p_key) r;
    else
      raise invalid_parameter_value using message = 'Unknown View As resource';
  end case;

  perform set_config('request.jwt.claims', coalesce(claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(subject, ''), true);
  return coalesce(result, '[]'::jsonb);
end;
$$;

revoke all on function public.mrp_view_as_read(uuid, text, integer, text) from public, anon, service_role;
grant execute on function public.mrp_view_as_read(uuid, text, integer, text) to authenticated;
