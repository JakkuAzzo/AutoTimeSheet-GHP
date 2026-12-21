(() => {
  const form = document.querySelector('[data-appearance-form]'), host = document.querySelector('[data-widget-settings]');
  const status = document.querySelector('[data-appearance-status]'), audience = document.querySelector('[data-appearance-audience]');
  if (!form || !host || !window.GMTPortalApi) return;
  const labels = {'record-day':'Record your day', 'my-work':'My work', 'statistics':'My statistics', 'shared-calendar':'Shared calendar'};
  const pageGroups = {
    'My Submissions': {'submissions-intro':'Introduction','submissions-records':'Records'},
    'My Submissions panels': {'submissions-list-panel':'Record list','submissions-preview-panel':'Record details'},
    'Timesheets': {'timesheets-entry':'Weekly entry','timesheets-submissions':'Submitted documents'},
    'Weekly timesheet entry': {'weekly-intro':'Guidance','weekly-form':'Timesheet form'},
    'Weekly timesheet sections': {'weekly-employee':'Employee details','weekly-days':'Daily entries','weekly-totals':'Calculated totals'},
    'Job Cards': {'jobs-intro':'Introduction','jobs-editor':'Job card editor','jobs-history':'Job card history'},
    'Job card editor panels': {'jobs-form':'Job card details','jobs-preview':'Card preview'},
    'Tasks': {'tasks-intro':'Introduction','tasks-request':'Task request','tasks-board':'Task board'},
    'Tools': {'tools-time':'Time and attendance','tools-workshop':'Workshop','tools-accounts':'Accounts'},
    'Training videos': {'training-intro':'Introduction','training-videos':'Videos'},
    'Public homepage': {'public-reviews':'Reviews','public-services':'Services','public-gallery':'Gallery','public-contact':'Contact'}
  };
  let version = 0, activeAudience = 'all', dirty = false;
  const inheritButton = document.querySelector('[data-appearance-inherit]');
  let selectGroup = () => {};
  function field(parent, title, input) { const label = document.createElement('label'); label.textContent = title; label.append(input); parent.append(label); }
  function styleField(parent,id,value) { const select=document.createElement('select'); select.name=`${id}.style`; [['default','Default'],['soft','Soft'],['outlined','Outlined']].forEach(([key,label])=>{const option=document.createElement('option'); option.value=key; option.textContent=label; select.append(option);}); select.value=value || 'default'; field(parent,'Style',select); }
  function addReorderControls(section, id, group) {
    const controls=document.createElement('div'); controls.className='widget-reorder-controls';
    for (const [step,label] of [[-1,'Move earlier'],[1,'Move later']]) {
      const button=document.createElement('button'); button.type='button'; button.className='secondary'; button.textContent=label;
      button.setAttribute('aria-label', `${label}: ${section.querySelector('legend').textContent}`);
      button.addEventListener('click',()=>{
        const field=form.elements[`${id}.position`], position=Number(field.value), next=position+step;
        if (!Number.isInteger(position) || next<1 || next>group.length) {status.textContent='This widget is already at the edge of its group.'; return;}
        const other=group.find(otherId=>otherId!==id && Number(form.elements[`${otherId}.position`].value)===next);
        if (!other) {status.textContent='Give each widget a different position before moving it.'; return;}
        form.elements[`${other}.position`].value=position; field.value=next; field.dispatchEvent(new Event('input', {bubbles:true})); dirty=true;
        status.textContent=`${section.querySelector('legend').textContent} moved to position ${next}. Save appearance to apply.`;
      }); controls.append(button);
    }
    section.append(controls);
  }
  function addSwapControls(section, id, group) {
    if (Object.keys(group).length < 2) return;
    const select=document.createElement('select');
    const empty=document.createElement('option'); empty.value=''; empty.textContent='Choose a widget'; select.append(empty);
    for (const [other,name] of Object.entries(group)) if (other !== id) {
      const option=document.createElement('option'); option.value=other; option.textContent=name; select.append(option);
    }
    field(section,'Swap position with',select);
    const button=document.createElement('button'); button.type='button'; button.className='secondary'; button.textContent='Swap positions';
    button.addEventListener('click',()=>{
      const other=select.value, a=form.elements[`${id}.position`], b=form.elements[`${other}.position`];
      if (!other || !a || !b) {status.textContent='Choose a widget to swap with.'; return;}
      const left=Number(a.value), right=Number(b.value);
      if (!Number.isInteger(left) || !Number.isInteger(right) || left<1 || right<1 || left>Object.keys(group).length || right>Object.keys(group).length || left===right) {status.textContent='Give each widget a different valid position before swapping.'; return;}
      if (group['shared-calendar'] && ((id==='shared-calendar' && ![1,4].includes(right)) || (other==='shared-calendar' && ![1,4].includes(left)))) {status.textContent='The calendar must remain before or after the tabbed card.'; return;}
      a.value=right; b.value=left; a.dispatchEvent(new Event('input',{bubbles:true}));
      status.textContent=`${group[id]} and ${group[other]} swapped positions. Save appearance to apply.`;
    }); section.append(button);
  }
  async function load() {
    const result = await window.GMTPortalApi.adminAppearance(activeAudience);
    if (!result) throw new Error('Protected portal access is not connected.');
    version = result.version; form.elements.theme.value = result.settings.theme; host.replaceChildren();
    Object.entries(labels).forEach(([id, name]) => {
      const section = document.createElement('fieldset'), legend = document.createElement('legend');
      legend.textContent = name; section.append(legend); const entry = result.settings.widgets[id];
      const heading = document.createElement('input'); heading.type='text'; heading.name=`${id}.heading`; heading.maxLength=70; heading.value=entry.heading; heading.placeholder=name; field(section,'Heading (blank uses the default)',heading);
      styleField(section,id,entry.style);
      for (const [key,label,min,max] of [['width','Width (%)',50,100],['minHeight','Minimum height (pixels)',200,1200],['position','Position (1–4)',1,4]]) {
        const input=document.createElement('input'); input.type='number'; input.name=`${id}.${key}`; input.min=min; input.max=max; input.required=true; input.value=key==='position' ? entry.position+1 : entry[key]; field(section,label,input);
      }
      addSwapControls(section,id,labels);
      const details=document.createElement('details'), summary=document.createElement('summary'); summary.textContent=name; details.append(summary, section); host.append(details);
    });
    Object.entries(pageGroups).forEach(([page, group]) => {
      const details=document.createElement('details'), summary=document.createElement('summary'); summary.textContent=page; details.append(summary);
      Object.entries(group).forEach(([id,name])=>{
        const section=document.createElement('fieldset'), legend=document.createElement('legend'); legend.textContent=name; section.append(legend);
        const entry=result.settings.pages[id], heading=document.createElement('input'); heading.type='text'; heading.name=`${id}.heading`; heading.maxLength=70; heading.value=entry.heading; heading.placeholder='Default'; field(section,'Heading (blank uses the default)',heading);
        styleField(section,id,entry.style);
        for (const [key,label,min,max] of [['width','Width (%)',50,100],['minHeight','Minimum height (pixels)',0,1200],['position',`Position (1–${Object.keys(group).length})`,1,Object.keys(group).length]]) {
          const input=document.createElement('input'); input.type='number'; input.name=`${id}.${key}`; input.min=min; input.max=max; input.required=true; input.value=key==='position'?entry.position+1:entry[key]; field(section,label,input);
        }
        addReorderControls(section,id,Object.keys(group));
        addSwapControls(section,id,group);
        details.append(section);
      }); host.append(details);
    });
    const groups=Array.from(host.children), navigation=document.createElement('nav'), content=document.createElement('div');
    navigation.className='widget-group-list'; navigation.setAttribute('aria-label','Choose widgets to edit');
    content.className='widget-group-content';
    const groupButtons=groups.map(group => {
      const button=document.createElement('button'); button.type='button'; button.textContent=group.querySelector('summary').textContent;
      if (activeAudience!=='all' && button.textContent==='Public homepage') button.hidden=true;
      button.addEventListener('click',()=>selectGroup(group)); navigation.append(button); group.open=true; content.append(group); return button;
    });
    selectGroup=group=>groups.forEach((item,index)=>{const active=item===group; item.hidden=!active; groupButtons[index].setAttribute('aria-pressed',String(active));});
    host.replaceChildren(navigation,content); if(groups.length) selectGroup(groups[0]);
    dirty=false; if (inheritButton) { inheritButton.hidden = activeAudience === 'all' || !!result.inherited; inheritButton.disabled = false; }
    status.textContent = result.inherited ? 'No audience override yet; showing the shared design.' : 'Appearance loaded.';
    document.dispatchEvent(new Event('gmt-appearance-draft-loaded'));
  }
  document.addEventListener('gmt-edit-widgets', event => { const button=Array.from(host.querySelectorAll('.widget-group-list button')).find(item=>item.textContent===event.detail); if(button) button.click(); });
  window.GMTPortalApi.access().then(access => { if (!access?.isAdmin) throw new Error('Only portal administrators can change appearance.'); const option=audience.querySelector('option[value=engineers]'); if (option && access.engineerAppearanceAvailable) { option.disabled=false; option.textContent='Engineers only (staff portal)'; } return load(); }).catch(error => {status.textContent=error.message; form.hidden=true;});
  form.addEventListener('input',()=>{dirty=true;});
  form.addEventListener('change',()=>{dirty=true;});
  audience.addEventListener('change', async () => {
    if (dirty && !window.confirm('Discard unsaved appearance changes and switch audience?')) { audience.value=activeAudience; return; }
    const previous=activeAudience; activeAudience=audience.value; audience.disabled=true;
    try { await load(); } catch(error) {activeAudience=previous; audience.value=previous; status.textContent=error.message;} finally {audience.disabled=false;}
  });
  form.addEventListener('invalid', event => { for (let node=event.target.parentElement; node && node!==form; node=node.parentElement) if (node.tagName==='DETAILS') { node.open=true; selectGroup(node); } }, true);
  form.addEventListener('submit', async event => {
    event.preventDefault(); const button=form.querySelector('[type=submit]'); button.disabled=true; audience.disabled=true;
    try {
      const widgets={}; for (const id of Object.keys(labels)) widgets[id]={heading:form.elements[`${id}.heading`].value,style:form.elements[`${id}.style`].value,width:Number(form.elements[`${id}.width`].value),minHeight:Number(form.elements[`${id}.minHeight`].value),position:Number(form.elements[`${id}.position`].value)-1};
      const pages={}; for (const group of Object.values(pageGroups)) for (const id of Object.keys(group)) pages[id]={heading:form.elements[`${id}.heading`].value,style:form.elements[`${id}.style`].value,width:Number(form.elements[`${id}.width`].value),minHeight:Number(form.elements[`${id}.minHeight`].value),position:Number(form.elements[`${id}.position`].value)-1};
      await window.GMTPortalApi.saveAppearance({version,settings:{theme:form.elements.theme.value,widgets,pages}},activeAudience);
      await load(); status.textContent='Appearance saved.';
    } catch(error) {status.textContent=error.message || 'Could not save appearance.';} finally {button.disabled=false; audience.disabled=false;}
  });
  inheritButton?.addEventListener('click', async () => {
    if (dirty && !window.confirm('Discard unsaved appearance changes and use the shared design for this audience?')) return;
    inheritButton.disabled = true; audience.disabled = true;
    try { await window.GMTPortalApi.inheritAppearance(version, activeAudience); await load(); status.textContent='This audience now uses the shared design.'; }
    catch(error) {status.textContent=error.message || 'Could not restore the shared design.';}
    finally {inheritButton.disabled=false; audience.disabled=false;}
  });
  document.querySelector('[data-appearance-reload]').addEventListener('click',()=>{ if (dirty && !window.confirm('Discard unsaved appearance changes and reload?')) return; load().catch(error=>{status.textContent=error.message;}); });
})();
