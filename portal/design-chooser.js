(() => {
  const frame=document.querySelector('[data-design-frame]'), theme=document.querySelector('[data-design-theme]'), status=document.querySelector('[data-design-status]');
  const buttons=Array.from(document.querySelectorAll('[data-design-page]'));
  const setButton=document.querySelector('[data-design-set]');
  if (!frame || !theme || !status || !buttons.length) return;
  const frameHost=frame.parentElement;
  function fitViewport() {
    const width=document.documentElement.clientWidth, height=document.documentElement.clientHeight;
    if (!width || !height || !frameHost.clientWidth || !frameHost.clientHeight) return;
    const scale=Math.min(frameHost.clientWidth/width,frameHost.clientHeight/height);
    frame.style.width=`${width}px`; frame.style.height=`${height}px`;
    frame.style.left=`${(frameHost.clientWidth-width*scale)/2}px`;
    frame.style.top=`${(frameHost.clientHeight-height*scale)/2}px`;
    frame.style.transform=`scale(${scale})`;
  }
  window.addEventListener('resize',fitViewport);
  if (window.ResizeObserver) new ResizeObserver(fitViewport).observe(frameHost);
  fitViewport();
  let observer;
  const form=document.querySelector('[data-appearance-form]');
  const dashboardIds=new Set(['record-day','my-work','statistics','shared-calendar']);
  const legacyPages={'design-preview.html':'index.html','submissions-design-preview.html':'submissions.html','../timesheets/design-preview.html':'../timesheets/','../timesheets/create-design-preview.html':'../timesheets/create.html','../jobs/design-preview.html':'../jobs/','../tasks/design-preview.html':'../tasks/','../tools/design-preview.html':'../tools/','../training/design-preview.html':'../training/'};
  function selectedPage() { return buttons.find(button=>button.getAttribute('aria-pressed')==='true')?.dataset.designPage; }
  function showSelectedPage() {
    const page=selectedPage();
    frame.src=theme.value==='legacy' && legacyPages[page] ? legacyPages[page] : page;
  }
  function previewDraft() {
    if (!form || !frame.contentWindow || theme.value==='legacy') return;
    const widgets={}, pages={};
    for (const input of form.elements) {
      const match=/^(.+)\.(heading|style|width|minHeight|position)$/.exec(input.name || '');
      if (!match) continue;
      const [,id,key]=match, target=dashboardIds.has(id)?widgets:pages;
      target[id] ||= {};
      target[id][key]=['width','minHeight','position'].includes(key) ? Number(input.value)-(key==='position'?1:0) : input.value;
    }
    if (Object.keys(widgets).length !== 4) return;
    try { frame.contentWindow.dispatchEvent(new frame.contentWindow.CustomEvent('gmt-preview-appearance',{detail:{theme:theme.value,widgets,pages}})); }
    catch (_) { status.textContent='This page cannot be previewed here. Check your portal access.'; }
  }
  form?.addEventListener('input',previewDraft);
  form?.addEventListener('change',previewDraft);
  document.addEventListener('gmt-appearance-draft-loaded',previewDraft);
  function applyTheme() {
    try {
      const root=frame.contentDocument.documentElement, value=theme.value;
      if (!['classic','heritage','modern'].includes(value)) return;
      if (root.dataset.gmtTheme !== value) root.dataset.gmtTheme=value;
    } catch (_) { status.textContent='This page cannot be previewed here. Check your portal access.'; }
  }
  frame.addEventListener('load', () => {
    if (observer) observer.disconnect();
    try {
      const root=frame.contentDocument.documentElement;
      observer=new MutationObserver(applyTheme); observer.observe(root,{attributes:true,attributeFilter:['data-gmt-theme']}); frame.contentWindow.addEventListener('gmt-appearance-ready',previewDraft); applyTheme(); previewDraft();
    } catch (_) { status.textContent='This page cannot be previewed here. Check your portal access.'; }
  });
  buttons.forEach(button=>button.addEventListener('click',()=>{
    buttons.forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
    setButton.disabled=button.dataset.designPage !== '../';
    const legacyOption=theme.querySelector('option[value="legacy"]');
    legacyOption.disabled=button.dataset.designPage==='../';
    if (legacyOption.disabled && theme.value==='legacy') theme.value='classic';
    previousTheme=theme.value;
    status.textContent=setButton.disabled ? 'Staff designs are preview only. Audience-based layout rollout is not connected yet.' : 'Set a draft public design, then save the shared appearance to apply it.';
    showSelectedPage();
  }));
  let previousTheme=theme.value;
  theme.addEventListener('change',()=>{if ((previousTheme==='legacy') !== (theme.value==='legacy')) showSelectedPage(); else {applyTheme(); previewDraft();} previousTheme=theme.value;});
  setButton.addEventListener('click',()=>{
    const choice=document.querySelector('[data-appearance-form] select[name="theme"]');
    if (!choice || choice.disabled) { status.textContent='Appearance settings are unavailable.'; return; }
    choice.value=theme.value; choice.dispatchEvent(new Event('change',{bubbles:true}));
    status.textContent='Draft design selected for the currently selected audience. Save appearance to apply it.';
  });
  document.querySelector('[data-design-edit]').addEventListener('click',()=>{
    const chosen=buttons.find(button=>button.getAttribute('aria-pressed')==='true');
    const groups={'design-preview.html':'Record your day','submissions-design-preview.html':'My Submissions','../timesheets/design-preview.html':'Timesheets','../timesheets/create-design-preview.html':'Weekly timesheet entry','../jobs/design-preview.html':'Job Cards','../tasks/design-preview.html':'Tasks','../tools/design-preview.html':'Tools','../training/design-preview.html':'Training videos','../':'Public homepage'};
    document.dispatchEvent(new CustomEvent('gmt-edit-widgets',{detail:groups[chosen?.dataset.designPage]}));
  });
  setButton.disabled=true;
  frame.src=buttons[0].dataset.designPage;
})();
