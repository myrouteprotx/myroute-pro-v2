/* MyRoute Pro: shared Google check code. Used by the Google Places / Address Verification tiles AND the Address Checker page,
   so both always give the same answers. It never holds a Google key: all Google calls go through the Supabase "places" function. */
(function () {
  var V = {};
  V.digits = function (t) { return String(t || '').replace(/\D/g, '').slice(-10); };
  V.norm = function (t) { return String(t || '').toLowerCase().replace(/&/g, 'and').replace(/\b(inc|llc|co|company|corp|the)\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); };
  V.nameOk = function (a, b) { var x = V.norm(a), y = V.norm(b); if (!x || !y) return false; if (x === y || x.indexOf(y) > -1 || y.indexOf(x) > -1) return true; var xs = x.split(' '), ys = y.split(' '), hit = 0; xs.forEach(function (w) { if (w.length > 2 && ys.indexOf(w) > -1) hit++; }); return hit >= Math.min(2, xs.length); };
  V.mail = function (p) { return /\b(pmb|p\.?\s*o\.?\s*box|mailbox)\b/i.test(String(p.address || '') + ' ' + String(p.suite || '')) || /\b(ups store|fedex office|fedex ship|regus|mail boxes|mailbox|postal annex|pak mail|usps|post office)\b/i.test(String(p.name || '')); };
  V.pretty = function (t) { return String(t || '').replace(/_/g, ' '); };
  /* Warning flags for one Google place */
  V.flags = function (p) {
    var f = [], b = String(p.bad || '');
    if (b === 'police') f.push({ k: 'police', t: 'Police station' });
    else if (b === 'post_office') f.push({ k: 'post', t: 'Post office' });
    else if (b) f.push({ k: 'gov', t: V.pretty(b).replace(/^./, function (c) { return c.toUpperCase(); }) });
    if (/\bp\.?\s*o\.?\s*box\b/i.test(String(p.address || '') + ' ' + String(p.street || ''))) f.push({ k: 'pobox', t: 'P.O. box' });
    else if (V.mail(p) && b !== 'post_office') f.push({ k: 'mail', t: 'Mailbox / shipping store' });
    if (p.status === 'CLOSED_PERMANENTLY') f.push({ k: 'closed', t: 'Permanently closed' });
    else if (p.status === 'CLOSED_TEMPORARILY') f.push({ k: 'closed', t: 'Temporarily closed' });
    return f;
  };
  V.openText = function (p) { return p.status === 'OPERATIONAL' ? 'Open' : p.status === 'CLOSED_PERMANENTLY' ? 'Permanently closed' : p.status === 'CLOSED_TEMPORARILY' ? 'Temporarily closed' : 'Status not listed'; };
  /* Turn any function error into a clear sentence */
  V.explain = function (code, detail) {
    var d = String(detail || '');
    if (code === 'offline' || code === 'network') return 'Could not reach Google or Supabase. Check your connection and try again.';
    if (code === 401 || /not_signed_in/.test(d)) return 'You are signed out. Sign in again, then try again.';
    if (code === 403 || /not_allowed/.test(d)) return 'Your login is not allowed to run Google checks. Ask the administrator.';
    if (code === 404) return 'The "places" function is not deployed in Supabase yet.';
    if (/no_key/.test(d)) return 'The Google key (GOOGLE_PLACES_KEY) is not saved in Supabase yet.';
    if (/empty_query/.test(d)) return 'Type something to search for first.';
    return 'Google could not complete that check' + (d ? ' (' + d.slice(0, 120) + ')' : '') + '. Try again in a moment.';
  };
  /* invoke(name, body) -> Promise({data, error}) is supplied by each page (it owns the Supabase login) */
  V.call = async function (invoke, body) {
    var res;
    try { res = await invoke('places', body); } catch (e) { throw { code: 'network', message: V.explain('network') }; }
    if (res && res.error) {
      var ctx = res.error.context, code = ctx && ctx.status, txt = '';
      try { txt = JSON.stringify(await ctx.clone().json()); } catch (x) {}
      throw { code: code || 'error', message: V.explain(code, txt || res.error.message) };
    }
    if (!res || !res.data || res.data.error) throw { code: 'error', message: V.explain('error', res && res.data && res.data.error) };
    return res.data;
  };
  V.search = async function (invoke, query, loc) {
    var b = { query: String(query || '').trim() }; if (loc && loc.lat != null) { b.lat = loc.lat; b.lng = loc.lng; }
    var d = await V.call(invoke, b); return d.places || [];
  };
  /* Address Validation (falls back to Places inside the function if Google has not enabled it on the key) */
  V.validate = async function (invoke, address) { return V.call(invoke, { action: 'validate', address: String(address || '').trim() }); };
  /* Quick street comparison used for the Places fallback */
  V.streetKey = function (s) { return String(s || '').toLowerCase().replace(/\b(street)\b/g, 'st').replace(/\b(road)\b/g, 'rd').replace(/\b(drive)\b/g, 'dr').replace(/\b(avenue)\b/g, 'ave').replace(/\b(boulevard)\b/g, 'blvd').replace(/\b(highway)\b/g, 'hwy').replace(/\b(lane)\b/g, 'ln').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim(); };
  /* Decide Verified / Review Needed from a validate() answer. Returns {status, reasons[], suggestion}. */
  V.judge = function (inputAddr, d) {
    var why = [], sug = null;
    if (d.mode === 'validation') {
      sug = d.formatted || null;
      if (!d.complete) why.push('Google says the address is incomplete');
      if (d.unconfirmed) why.push('Some parts of the address could not be confirmed');
      if (d.dpv && d.dpv !== 'Y') why.push(d.dpv === 'S' || d.dpv === 'D' ? 'The building is confirmed but the suite or unit is missing or not confirmed' : 'The US Postal Service does not recognize this delivery address');
      if (d.cmra) why.push('This is a mailbox or private mail-receiving store, not a business location');
      if (d.vacant) why.push('The US Postal Service lists it as vacant');
      if (d.granularity && !/PREMISE|SUB_PREMISE/.test(d.granularity)) why.push('Google could only match it to ' + V.pretty(d.granularity).toLowerCase() + ', not the exact building');
      if (d.changed) why.push('Google would write it differently (see the suggestion)');
    } else {
      var top = (d.places || [])[0];
      if (!top) { why.push('Google Places found nothing at this address'); }
      else {
        sug = top.address || null;
        var a = V.streetKey(inputAddr), s = V.streetKey(top.street);
        var num = (a.match(/^\d+/) || [''])[0];
        if (!s || !num || s.indexOf(num) !== 0 || a.indexOf(s.replace(/^\d+\s*/, '')) < 0) why.push('The closest Google result has a different street address');
        V.flags(top).forEach(function (f) { why.push(f.t); });
      }
    }
    return { status: why.length ? 'review' : 'verified', reasons: why, suggestion: sug };
  };
  /* Same building? Compares the street number and the street name (ignores North/Ave/Suite and similar words). */
  V.sameStreet = function (fileAddr, googleStreet) {
    var A = String(fileAddr || '').split(',')[0], G = String(googleStreet || '').split(',')[0];
    var na = (A.trim().match(/^\d+/) || [''])[0], ng = (G.trim().match(/^\d+/) || [''])[0];
    if (!na || !ng || na !== ng) return false;
    var drop = { n: 1, s: 1, e: 1, w: 1, ne: 1, nw: 1, se: 1, sw: 1, north: 1, south: 1, east: 1, west: 1, st: 1, rd: 1, dr: 1, ave: 1, blvd: 1, hwy: 1, ln: 1, pkwy: 1, parkway: 1, ct: 1, court: 1, fwy: 1, freeway: 1, frontage: 1, tx: 1, texas: 1, state: 1, fm: 1, farm: 1, market: 1, to: 1, road: 1, street: 1, drive: 1, avenue: 1, lane: 1, boulevard: 1, highway: 1 };
    var toks = function (t) { return V.streetKey(String(t).replace(/\b(ste|suite|unit|apt|bldg|building)\.?\s*#?\s*[a-z0-9-]+/ig, ' ').replace(/#\s*\w+/g, ' ')).replace(/^\d+[a-z]?\s*/, '').split(' ').filter(function (w) { return w && !drop[w]; }); };
    var ta = toks(A), tg = toks(G);
    if (!ta.length || !tg.length) return true;
    return ta.some(function (w) { return tg.indexOf(w) > -1; });
  };
  /* STRICT check used by the Address Checker page. rec = the stop in your file, list = Google Places results, val = Address Validation (USPS) answer.
     red = do not drive there. yellow = call first. green = every check passed. */
  V.classify = function (rec, list, val) {
    var out = { level: 'red', why: [], pick: null, top: list[0] || null };
    var fileAddr = String(rec.streetAddress || '').replace(/dispatch/ig, ' ').replace(/\s+/g, ' ').trim();
    if (!/^\d+/.test(fileAddr)) { out.why.push('Your file has no street address for this stop (only an area), so it cannot be verified'); return out; }
    var named = list.filter(function (p) { return V.nameOk(rec.businessName, p.name); });
    var cand = named.filter(function (p) { return V.sameStreet(fileAddr, p.street); })[0] || named[0];
    if (!cand) { out.why.push(list.length ? 'No Google listing with this name. Closest: ' + list[0].name + ' (' + list[0].address + ')' : 'Google found nothing'); return out; }
    out.pick = cand;
    var hard = [];
    if (cand.bad) hard.push('Google lists it as a ' + cand.bad.replace(/_/g, ' '));
    if (cand.status !== 'OPERATIONAL') hard.push(cand.status ? 'Google says it is ' + cand.status.replace(/_/g, ' ').toLowerCase() : 'Google does not say that it is open for business');
    if (V.mail(cand)) hard.push('Looks like a mailbox store or P.O. box');
    if (!cand.street) hard.push('Google has no street address for it');
    else if (!V.sameStreet(fileAddr, cand.street)) hard.push('Google has this business at a different address: ' + cand.address + ' (your file: ' + fileAddr.split(',')[0] + ')');
    if (cand.serviceArea) hard.push('Google lists it as a service-area business with no storefront to visit');
    var soft = [];
    if (val && val.mode === 'validation') {
      if (val.cmra) hard.push('The US Postal Service lists this address as a mailbox / mail-receiving store');
      if (val.vacant) hard.push('The US Postal Service lists this address as vacant');
      if (val.poBox) hard.push('This is a P.O. box');
      if (val.residential) hard.push('The US Postal Service lists this address as a residence, not a business');
      if (val.dpv === 'N' || !val.dpv) hard.push('The US Postal Service does not recognize this delivery address');
      else if (val.dpv !== 'Y') soft.push('The building is confirmed but the suite or unit is not');
      if (!val.complete) soft.push('Google says the address is incomplete');
    } else soft.push('The US Postal Service check was not available for this address');
    if (!cand.plumber) soft.push('Not listed as a plumber on Google (' + (cand.type || 'business').replace(/_/g, ' ') + ')');
    var fp = V.digits(rec.phone), gp = V.digits(cand.phone);
    if (!gp) soft.push('Google has no phone number for it');
    else if (!fp) soft.push('No phone in your file to compare');
    else if (fp !== gp) soft.push('Phone differs: file ' + rec.phone + ', Google ' + cand.phone);
    if (!cand.website) soft.push('No website on Google');
    if (!(cand.ratings >= 5)) soft.push('Only ' + (cand.ratings || 0) + ' Google review' + (cand.ratings === 1 ? '' : 's'));
    if (cand.hours === false) soft.push('No business hours listed on Google');
    if (hard.length) { out.why = hard; return out; }
    out.level = soft.length ? 'yellow' : 'green'; out.why = soft; return out;
  };
  window.MRPVerify = V;
})();

(function(){
function start(){
 const host=document.getElementById('vtPlRes'); if(!host||document.getElementById('bulkVerifyPanel'))return;
 const panel=document.createElement('div');panel.id='bulkVerifyPanel';panel.className='vt-card';
 panel.innerHTML='<b>Bulk Business Verification (v9)</b><div class="vt-sub">Upload JSON, then check businesses before importing. Google requests may incur charges.</div><input type="file" accept=".json,application/json" aria-label="Upload JSON"><button type="button" class="vt-btn alt">Verify All Businesses</button><button type="button" class="vt-btn alt" disabled>Import Verified Businesses</button><div role="status"></div><div></div>';
 host.after(panel);
 const input=panel.querySelector('input'),buttons=panel.querySelectorAll('button'),status=panel.querySelector('[role=status]'),results=panel.lastElementChild,V=window.MRPVerify;
 let rows=[],owner=null;
 const sendAll=document.createElement('button');sendAll.type='button';sendAll.className='vt-btn alt';sendAll.textContent='Send All to Address Verification';sendAll.disabled=true;panel.append(sendAll);
 let batchBusy=false;
 const clearSingle=()=>{if(window.vtResetAll)window.vtResetAll();};
 const clearSearch=()=>{if(window.vtClearSearch)window.vtClearSearch();else host.replaceChildren();};
 const clear=document.createElement('button');clear.type='button';clear.className='vt-btn alt';clear.textContent='Clear Bulk Results';panel.append(clear);
 clear.onclick=()=>{if(batchBusy||input.disabled)return;rows=[];input.value='';results.replaceChildren();status.textContent='';sendAll.disabled=true;buttons[1].disabled=true;document.getElementById('bulkAddressChecklist')?.remove();clearSingle();clearSearch();};
 results.style.cssText='max-height:320px;overflow-y:auto;min-height:0;';
 const reviewActions=(line,x,suggestion,remove)=>{const menu=document.createElement('div');menu.hidden=true;const toggle=document.createElement('button');toggle.type='button';toggle.className='vt-btn alt';toggle.textContent='Review options';line.append(toggle,menu);toggle.onclick=()=>{if(batchBusy)return;if(activeMenu&&activeMenu!==menu)activeMenu.hidden=true;menu.hidden=!menu.hidden;activeMenu=menu.hidden?null:menu;};const b=(label,fn)=>{const el=document.createElement('button');el.type='button';el.className='vt-btn alt';el.textContent=label;el.onclick=()=>{if(!batchBusy)fn();};menu.append(el);};b('Correct / recheck address',()=>{clearSingle();document.getElementById('vtAddr').value=suggestion||x.streetAddress||'';document.getElementById('vtBiz').textContent=x.businessName;document.getElementById('vtAddr').focus();});b('Remove from checklist',remove);line.style.cursor='pointer';line.onclick=e=>{if(!e.target.closest('button')&&!menu.contains(e.target))toggle.click();};};

let activeMenu=null;
 const actions=(line,x,address,coords,account,guard)=>{
 const toggle=document.createElement('button');toggle.type='button';toggle.className='vt-btn alt';toggle.textContent='Verified address — Options';line.append(toggle);
 const menu=document.createElement('div');menu.hidden=true;line.append(menu);
 const valid=()=>allowed()&&account===window.__mrpOwner&&guard();
 const matches=()=>visits.filter(v=>V.norm(v.businessName)===V.norm(x.businessName)||key(v.streetAddress)===key(address));
 const button=(label,fn)=>{const b=document.createElement('button');b.type='button';b.className='vt-btn alt';b.textContent=label;b.onclick=()=>{if(valid())fn();};menu.append(b);};
 const choose=()=>{const q=prompt('Enter existing file number or business name',matches().length===1?String(matches()[0].fileNo||matches()[0].businessName):'');if(!q||!q.trim())return null;const t=q.trim().replace(/^#/,'');const found=visits.filter(v=>String(v.fileNo||'')===t||V.norm(v.businessName)===V.norm(t));if(found.length!==1){alert('No unique match. Enter the exact file number or business name.');return null;}return found[0];};
 const update=(v,date)=>{if(!v||!valid())return;if(!confirm('Update '+v.businessName+' (#'+(v.fileNo||'unassigned')+')?\nOld: '+v.streetAddress+'\nVerified: '+address+(date?'\nRoute: '+date:'')))return;v.streetAddress=address;delete v.geoApprox;delete v.lat;delete v.lng;if(Number.isFinite(coords.lat)&&Number.isFinite(coords.lng)){v.lat=coords.lat;v.lng=coords.lng;}if(date){v.routeDate=date;v.inRoute=date===todayString; if(date!==todayString)delete v.inRoute;delete v.routeSkip;}saveRecords();renderTable();alert('Visit updated locally. Check sync status.');};
 const create=(date)=>{if(matches().length){alert('Possible existing file found. Use Update Existing Visit to avoid duplicates.');return;}if(!confirm('Create a new planned lead for '+x.businessName+' at '+address+(date?' on '+date:'')+'?'))return;const v={id:'stop-'+crypto.randomUUID(),businessName:x.businessName,streetAddress:address,clientName:String(x.clientName||'None'),clientRole:String(x.clientRole||''),phone:String(x.phone||''),email:String(x.email||''),notes:String(x.notes||'Address-verified planned lead; business occupancy not confirmed.'),visitDate:todayString,followUpDate:getOffsetDate(7),visitStatus:'New Lead',visitResult:'Planned stop',priority:'Medium',preferredContact:'In-Person Stop',removedFromToday:todayString,inRoute:date===todayString,propertyPhotoIds:[]};if(date){v.routeDate=date;if(date!==todayString)delete v.inRoute;}if(Number.isFinite(coords.lat)&&Number.isFinite(coords.lng)){v.lat=coords.lat;v.lng=coords.lng;}visits.unshift(v);saveRecords();renderTable();alert('Lead created locally. Check sync status.');};
 const schedule=date=>{const m=matches();if(m.length){update(choose(),date);}else create(date);};
 toggle.onclick=()=>{if(!valid())return;if(activeMenu&&activeMenu!==menu)activeMenu.hidden=true;menu.hidden=!menu.hidden;activeMenu=menu.hidden?null:menu;if(menu.hidden)return;menu.replaceChildren();const info=document.createElement('div');info.textContent=matches().map(v=>v.businessName+' #'+(v.fileNo||'unassigned')).join(' | ')||'No exact existing match';menu.append(info);
 button('Update Existing Visit',()=>update(choose()));button('Create New Visit',()=>create());button("Add to Today's Route",()=>schedule(todayString));button('Add to Future Route',()=>{const date=prompt('Future route date (YYYY-MM-DD)',getOffsetDate(1));if(!date)return;if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<=todayString||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date){alert('Enter a valid future date');return;}schedule(date);});button('Copy Verified Address',()=>navigator.clipboard.writeText(address).catch(()=>prompt('Copy address',address)));
 };
 line.style.cursor='pointer';line.addEventListener('click',e=>{if(!e.target.closest('button')&&!menu.contains(e.target))toggle.click();});
 };

 window.mrpVerifiedActions=actions;

 sendAll.onclick=()=>{
 if(!allowed()||!rows.length||batchBusy)return;
 clearSingle();clearSearch();const target=document.getElementById('vtRes');if(!target)return;
 let box=document.getElementById('bulkAddressChecklist');if(!box){box=document.createElement('div');box.id='bulkAddressChecklist';box.className='vt-card';target.after(box);}
 box.replaceChildren();const batch=rows.map(r=>({...r.rec})),account=window.__mrpOwner;
 const heading=document.createElement('b');heading.textContent='Bulk Address Verification — '+batch.length+' addresses';
 const note=document.createElement('div');note.textContent='Address checks only; green does not prove a business operates at that address. No records will be imported.';
 const run=document.createElement('button');run.type='button';run.className='vt-btn';run.textContent='Verify All Addresses';
 const summary=document.createElement('div');summary.setAttribute('role','status');
 const items=document.createElement('div');const clearAddressBatch=document.createElement('button');clearAddressBatch.type='button';clearAddressBatch.className='vt-btn alt';clearAddressBatch.textContent='Clear Bulk Results';clearAddressBatch.onclick=()=>{if(!batchBusy)clear.click();};box.append(heading,note,run,clearAddressBatch,summary,items);box.style.cssText='padding:8px;margin:6px 0;';run.style.cssText='display:block;margin:6px 0;';items.style.cssText='max-height:420px;overflow-y:auto;';
  const lines=batch.map(x=>{const line=document.createElement('div');line.className='vt-card';line.style.cssText='padding:5px 8px;margin:2px 0;line-height:1.3;';line.textContent=x.businessName+' — '+(x.streetAddress||'No address')+' — Pending';items.append(line);return line;});
 box.scrollIntoView({behavior:'smooth',block:'start'});
 run.onclick=async()=>{
 if(batchBusy||!allowed()||account!==window.__mrpOwner)return;
 if(!confirm('Check '+batch.length+' addresses with Google? API charges may apply.'))return;
 batchBusy=true;run.disabled=true;sendAll.disabled=true;input.disabled=true;buttons[0].disabled=true;
 const counts={green:0,yellow:0,red:0};let done=0;
 try{for(let i=0;i<batch.length;i++){
 if(!allowed()||account!==window.__mrpOwner){summary.textContent='Stopped: account changed';break;}
 const x=batch[i],a=String(x.streetAddress||'').trim();let level='yellow',reason='',suggestion='',coords={};
 try{
 if(!/^\d/.test(a)||/\bp\.?\s*o\.?\s*box\b/i.test(a)){level='red';reason='Missing physical street address or P.O. box';}
 else{const d=await V.validate((n,b)=>window.__mrpInvoke(n,b),a);const j=V.judge(a,d);suggestion=j.suggestion||'';coords={lat:d.lat,lng:d.lng};
 if(d.mode!=='validation'){reason='Full address validation unavailable';}
 else if(d.cmra||d.vacant||d.poBox||d.residential===true||d.dpv==='N'){level='red';reason='Not a confirmed commercial visit address: '+(j.reasons.join('; ')||'residential or undeliverable');}
 else if(j.status==='verified'&&d.dpv==='Y'&&d.complete&&/^(PREMISE|SUB_PREMISE)$/.test(d.granularity||'')){level='green';reason='Address verified';}
 else{reason=j.reasons.join('; ')||'Exact delivery address not confirmed';}}
 }catch(e){reason='Check unavailable: '+(e.message||'Try again');}
 const line=lines[i];line.replaceChildren();const label=document.createElement('b');label.style.color={green:'#16803c',yellow:'#b77900',red:'#dc2626'}[level];label.textContent={green:'GREEN — Verified',yellow:'YELLOW — Review',red:'RED — Failed'}[level];const detail=document.createElement('div');detail.textContent=x.businessName+' — '+a+' — '+reason;line.append(label,detail);if(suggestion&&key(suggestion)!==key(a)){const sug=document.createElement('div');sug.textContent='Google suggestion: '+suggestion;line.append(sug);}
 if(level==='green')actions(line,x,(suggestion||a).replace(/,?\s*(USA|United States)$/i,''),coords,account,()=>!batchBusy);reviewActions(line,x,suggestion,()=>{line.remove();counts[level]--;summary.textContent=counts.green+' green | '+counts.yellow+' yellow | '+counts.red+' red remaining';});counts[level]++;done++;summary.textContent=done+'/'+batch.length+' checked | '+counts.green+' green | '+counts.yellow+' yellow | '+counts.red+' red';
 }}finally{batchBusy=false;run.disabled=false;sendAll.disabled=!rows.length;input.disabled=false;buttons[0].disabled=false;}
 };
 };

 const allowed=()=>!window.__mrpViewOnly&&['owner','admin','manager'].includes(window.__mrpRole);
 const key=s=>V.streetKey(String(s||'').replace(/,?\s*(USA|United States)$/i,''));
 const duplicate=(a,b)=>a.id===b.id||(V.norm(a.businessName)===V.norm(b.businessName)&&key(a.streetAddress)===key(b.streetAddress));
 input.onchange=async()=>{clearSingle();clearSearch();document.getElementById('bulkAddressChecklist')?.remove();sendAll.disabled=true;rows=[];results.replaceChildren();buttons[1].disabled=true;try{const f=input.files[0];if(!f)return;if(f.size>2000000)throw Error('File too large');const j=JSON.parse(await f.text());const list=Array.isArray(j)?j:Object.values(j.visits||j);rows=list.filter(x=>x&&typeof x.businessName==='string').map(x=>({rec:x,ok:false}));if(!rows.length||rows.length>200)throw Error('Upload 1 to 200 business records');sendAll.disabled=false;status.textContent=rows.length+' businesses ready to check';for(const row of rows){const x=row.rec;const line=document.createElement('div');line.className='vt-card';line.style.cssText='padding:4px 8px;margin:2px 0;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;';const name=document.createElement('div');name.textContent=x.businessName+' — '+(x.streetAddress||'No address');const send=document.createElement('button');send.type='button';send.className='vt-btn alt';send.textContent='Send to Address Verification';send.onclick=()=>{if(window.vtClearSrc)window.vtClearSrc();document.getElementById('vtFile').value='';const a=document.getElementById('vtAddr');a.value=x.streetAddress||'';document.getElementById('vtBiz').textContent=x.businessName;document.getElementById('vtStatus').className='vt-chip nc';document.getElementById('vtStatus').textContent='Not Checked';document.getElementById('vtRes').textContent='Select Verify Address to check this address.';a.scrollIntoView({behavior:'smooth',block:'center'});};line.append(name,send);results.append(line);}}catch(e){rows=[];status.textContent=e.message;}};
 buttons[0].onclick=async()=>{if(batchBusy||!allowed()||!rows.length)return;owner=window.__mrpOwner;sendAll.disabled=true;input.disabled=buttons[0].disabled=true;buttons[1].disabled=true;results.replaceChildren();let count=0;try{for(const row of rows){row.ok=false;const x=row.rec;let msg='Review needed';try{if(!allowed()||owner!==window.__mrpOwner)throw Error('Account changed');const invoke=(n,b)=>window.__mrpInvoke(n,b);const list=await V.search(invoke,x.businessName+' '+(x.streetAddress||'Texas'));const p=list.find(p=>V.norm(p.name)===V.norm(x.businessName)&&p.status==='OPERATIONAL'&&!p.serviceArea&&!V.flags(p).length&&/^\d/.test(p.address||'')&&key(p.address)===key(x.streetAddress));if(!p)throw Error('No exact operational business and address match');const d=await V.validate(invoke,p.address);if(d.mode!=='validation'||d.dpv!=='Y'||!d.complete||d.residential!==false||d.cmra||d.vacant||d.poBox||V.judge(p.address,d).status!=='verified')throw Error('Physical commercial address not confirmed');if(visits.some(v=>duplicate(v,x)))throw Error('Already in database');row.ok=true;row.address=p.address.replace(/,?\s*(USA|United States)$/i,'');msg='Verified';}catch(e){msg=e.message||'Check failed';}const line=document.createElement('div');line.className='vt-sub';line.textContent=x.businessName+' — '+msg;const send=document.createElement('button');send.type='button';send.className='vt-btn alt';send.textContent='Send to Address Verification';send.style.margin='4px 0 8px';send.onclick=()=>{const a=document.getElementById('vtAddr');if(!a)return;if(window.vtClearSrc)window.vtClearSrc();document.getElementById('vtFile').value='';a.value=x.streetAddress||'';document.getElementById('vtBiz').textContent=x.businessName+' — '+(x.phone||'');document.getElementById('vtStatus').className='vt-chip nc';document.getElementById('vtStatus').textContent='Not Checked';document.getElementById('vtRes').textContent='Review the address and select Verify Address.';a.scrollIntoView({behavior:'smooth',block:'center'});a.focus({preventScroll:true});};results.append(line,send);status.textContent=++count+' / '+rows.length+' checked';} }finally{sendAll.disabled=!rows.length;input.disabled=buttons[0].disabled=false;buttons[1].disabled=!rows.some(r=>r.ok);}};
 buttons[1].onclick=()=>{if(!allowed()||owner!==window.__mrpOwner)return;const ready=rows.filter(r=>r.ok&&!visits.some(v=>duplicate(v,r.rec)));if(!ready.length||!confirm('Import '+ready.length+' verified businesses as unscheduled leads?'))return;let n=0;for(const r of ready){const x=r.rec;if(visits.some(v=>duplicate(v,x)))continue;const v={id:'stop-'+crypto.randomUUID(),businessName:x.businessName,streetAddress:r.address,clientName:String(x.clientName||'None'),clientRole:String(x.clientRole||''),phone:String(x.phone||''),email:String(x.email||''),notes:String(x.notes||'Bulk verified business lead'),visitDate:getOffsetDate(0),followUpDate:getOffsetDate(7),visitStatus:'New Lead',visitResult:'Planned stop',priority:'Medium',preferredContact:'In-Person Stop',removedFromToday:true,inRoute:false,propertyPhotoIds:[]};visits.unshift(v);r.ok=false;n++;}saveRecords();renderTable();buttons[1].disabled=true;status.textContent=n+' leads added locally; check sync status.';};
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();