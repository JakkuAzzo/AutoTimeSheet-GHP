(() => {
  const frame=document.querySelector('[data-design-frame]'), theme=document.querySelector('[data-design-theme]'), status=document.querySelector('[data-design-status]');
  const buttons=Array.from(document.querySelectorAll('[data-design-page]'));
  if (!frame || !theme || !status || !buttons.length) return;
  let observer;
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
      observer=new MutationObserver(applyTheme); observer.observe(root,{attributes:true,attributeFilter:['data-gmt-theme']}); applyTheme();
    } catch (_) { status.textContent='This page cannot be previewed here. Check your portal access.'; }
  });
  buttons.forEach(button=>button.addEventListener('click',()=>{
    buttons.forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
    frame.src=button.dataset.designPage;
  }));
  theme.addEventListener('change',applyTheme);
  document.querySelector('[data-design-set]').addEventListener('click',()=>{
    const choice=document.querySelector('[data-appearance-form] select[name="theme"]');
    if (!choice || choice.disabled) { status.textContent='Appearance settings are unavailable.'; return; }
    choice.value=theme.value; choice.dispatchEvent(new Event('change',{bubbles:true}));
    status.textContent='Draft design selected for the currently selected audience. Save appearance to apply it.';
  });
  document.querySelector('[data-design-edit]').addEventListener('click',()=>{
    const chosen=buttons.find(button=>button.getAttribute('aria-pressed')==='true');
    const groups={'index.html':'Record your day','submissions.html':'My Submissions','../timesheets/':'Timesheets','../timesheets/create.html':'Weekly timesheet entry','../jobs/':'Job Cards','../tasks/':'Tasks','../tools/':'Tools','../training/':'Training videos','../':'Public homepage'};
    document.dispatchEvent(new CustomEvent('gmt-edit-widgets',{detail:groups[chosen?.dataset.designPage]}));
  });
  frame.src=buttons[0].dataset.designPage;
})();
