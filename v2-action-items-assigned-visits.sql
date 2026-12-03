create or replace function public.mrp_action_send(p_path text,p_to uuid,p_body text,p_items jsonb)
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
 if coalesce(d->>'assignedTo','')<>p_to::text then raise exception 'This visit is not assigned to the selected employee. Assign the file to them before sending required actions.'; end if;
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
