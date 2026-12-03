-- Required visit action items. Review and test on a non-production database before deployment.
begin;
create table public.mrp_action_items (
 id uuid primary key default gen_random_uuid(),
 owner uuid not null,
 visit_path text not null check (visit_path like 'visits/%'),
 file_no bigint not null,
 message_id uuid not null references public.mrp_messages(id) on delete restrict,
 conv_id uuid not null references public.mrp_conversations(id) on delete restrict,
 assigned_by uuid not null,
 assigned_to uuid not null check (assigned_to <> assigned_by),
 kind text not null check (kind in ('field','call','follow_up','custom')),
 field_key text,
 instructions text not null check (length(btrim(instructions)) between 1 and 2000),
 due_on date,
 created_at timestamptz not null default now(),
 completed_at timestamptz,
 completed_by uuid,
 completed_initials text,
 outcome text,
 evidence_audit_id bigint references public.mrp_audit(id),
 check ((kind='field' and field_key is not null and field_key in ('businessName','streetAddress','clientName','clientRole','phone','email','visitDate','visitTime','followUpDate','visitStatus','visitResult','currentStatus','preferredContact','notes')) or (kind<>'field' and field_key is null)),
 check ((completed_at is null and completed_by is null and outcome is null) or (completed_at is not null and completed_by is not null and length(btrim(outcome))>=3))
);
alter table public.mrp_action_items enable row level security;
revoke all on public.mrp_action_items from public, anon, authenticated;
grant select on public.mrp_action_items to authenticated;
create policy mrp_action_read on public.mrp_action_items for select to authenticated
using (owner=public.mrp_my_owner() and public.mrp_in_team() and (assigned_to=auth.uid() or assigned_by=auth.uid()));
create index mrp_action_recipient on public.mrp_action_items(owner,assigned_to,completed_at);
create index mrp_action_visit on public.mrp_action_items(owner,visit_path);
create index mrp_action_message on public.mrp_action_items(message_id);
-- All mutations go through checked RPCs; never trust client-supplied actor identity.
create function public.mrp_action_send(p_path text,p_to uuid,p_body text,p_items jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); o uuid:=public.mrp_my_owner(); r text:=public.mrp_role(); tr text; d jsonb; f bigint; cid uuid; mid uuid; j jsonb; k text; fld text;
begin
 if me is null or not public.mrp_in_team() or coalesce(r,'') not in ('owner','admin','manager') then raise exception 'Not authorized to assign action items'; end if;
 if p_to is null or p_to=me or not public.mrp_same_team(p_to) then raise exception 'Choose an eligible team member'; end if;
 tr:=public.mrp_role_of(p_to);
 if tr is null or tr not in ('admin','manager','user') then raise exception 'Recipient must have editing access'; end if;
 if r='manager' and not exists(select 1 from public.members m where m.owner=o and m.member=p_to and m.manager=me) then raise exception 'Choose someone on your team'; end if;
 if r='admin' and tr='admin' then raise exception 'Only the Owner can assign actions to an Administrator'; end if;
 if p_path is null or p_path not like 'visits/%' or split_part(p_path,'/',3)<>'' then raise exception 'Choose a visit'; end if;
 select x.data into d from public.docs x where x.owner=o and x.path=p_path;
 if d is null or not public.mrp_can_see_doc(p_path,d) then raise exception 'Visit unavailable'; end if;
 if tr='user' and coalesce(d->>'assignedTo','')<>p_to::text then raise exception 'Assign the visit to this employee before sending required edits'; end if;
 select v.file_no into f from public.mrp_visit_files v where v.owner=o and v.visit_id=split_part(p_path,'/',2);
 if f is null then raise exception 'Visit needs a file number'; end if;
 if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Provide action items'; end if;
 if jsonb_array_length(p_items) not between 1 and 20 then raise exception 'Add 1–20 action items'; end if;
 if length(coalesce(p_body,''))>3900 then raise exception 'Message too long'; end if;
 cid:=(public.mrp_msg_start(array[p_to],'separate','',null,f))[1];
 insert into public.mrp_messages(conv_id,sender,body,visit_no) values(cid,me,coalesce(nullif(btrim(p_body),''),'Please complete the following required action items.'),f) returning id into mid;
 for j in select value from jsonb_array_elements(p_items) loop
   k:=j->>'kind'; fld:=case when k='field' then j->>'field_key' end;
   insert into public.mrp_action_items(owner,visit_path,file_no,message_id,conv_id,assigned_by,assigned_to,kind,field_key,instructions,due_on)
   values(o,p_path,f,mid,cid,me,p_to,k,fld,btrim(j->>'instructions'),nullif(j->>'due_on','')::date);
 end loop;
 return cid;
end $$;
revoke all on function public.mrp_action_send(text,uuid,text,jsonb) from public,anon;
grant execute on function public.mrp_action_send(text,uuid,text,jsonb) to authenticated;
create function public.mrp_action_complete(p_id uuid,p_outcome text)
returns void language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); o uuid:=public.mrp_my_owner(); a public.mrp_action_items; d jsonb; ev bigint; ini text;
begin
 if me is null or not public.mrp_in_team() then raise exception 'Not authorized'; end if;
 if length(btrim(coalesce(p_outcome,''))) not between 3 and 2000 then raise exception 'Describe the completed work or call outcome'; end if;
 select * into a from public.mrp_action_items x where x.id=p_id and x.owner=o and x.assigned_to=me for update;
 if a.id is null or a.completed_at is not null then raise exception 'Action unavailable or already completed'; end if;
 select x.data into d from public.docs x where x.owner=o and x.path=a.visit_path;
 if d is null or not public.mrp_can_see_doc(a.visit_path,d) or not public.mrp_can_edit_doc(d,o) then raise exception 'Visit is no longer editable'; end if;
 if a.kind='field' then
   select x.id into ev from public.mrp_audit x
   where x.owner=o and x.record_key=a.visit_path and x.table_name='docs' and x.action='update'
     and x.actor=me and x.at>=a.created_at and a.field_key=any(x.changed_fields)
     and x.new_value ? a.field_key and (x.new_value->a.field_key) is not distinct from (d->a.field_key)
     and (x.old_value->a.field_key) is distinct from (x.new_value->a.field_key)
   order by x.at desc,x.id desc limit 1;
   if ev is null then raise exception 'Save the requested field change first. It must be recorded under your own initials.'; end if;
 end if;
 ini:=coalesce(public.mrp_actor_initials(me),'');
 update public.mrp_action_items set completed_at=now(),completed_by=me,completed_initials=ini,outcome=btrim(p_outcome),evidence_audit_id=ev where id=a.id;
 insert into public.mrp_messages(conv_id,sender,body,visit_no)
 values(a.conv_id,me,left('ACTION ITEM COMPLETED: '||a.instructions||E'\nOutcome: '||btrim(p_outcome),4000),a.file_no);
 insert into public.mrp_audit(actor,actor_role,actor_name,actor_initials,action,table_name,owner,record_key,changed_fields,old_value,new_value)
 values(me,public.mrp_role(),public.mrp_actor_name(me),ini,'complete','mrp_action_items',o,a.visit_path,array['action_item'],jsonb_build_object('id',a.id,'status','open'),jsonb_build_object('id',a.id,'status','completed','outcome',btrim(p_outcome),'evidence_audit_id',ev));
end $$;
revoke all on function public.mrp_action_complete(uuid,text) from public,anon;
grant execute on function public.mrp_action_complete(uuid,text) to authenticated;
-- Owner-only preview reads another team member's perspective without changing auth.uid().
create function public.mrp_action_preview(p_member uuid)
returns setof public.mrp_action_items language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or public.mrp_role() is distinct from 'owner' or not public.mrp_same_team(p_member) then raise exception 'Owner access required'; end if;
 return query select a.* from public.mrp_action_items a where a.owner=auth.uid() and (a.assigned_to=p_member or a.assigned_by=p_member);
end $$;
revoke all on function public.mrp_action_preview(uuid) from public,anon;
grant execute on function public.mrp_action_preview(uuid) to authenticated;
commit;
