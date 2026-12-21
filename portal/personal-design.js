(() => {
  const form=document.querySelector('[data-personal-design-form]');
  if (!form || !window.GMTPortalApi) return;
  const status=document.querySelector('[data-personal-design-status]'), select=form.elements.theme, button=form.querySelector('button');
  let version=0;
  async function load() {
    const result=await window.GMTPortalApi.personalPortalDesign();
    if (!result || !Number.isSafeInteger(result.version)) throw new Error('Personal design is unavailable.');
    version=result.version; select.value=result.theme; select.disabled=false; button.disabled=false; status.textContent='';
  }
  load().catch(()=>{status.textContent='Could not load your portal design.';});
  form.addEventListener('submit',async event=>{
    event.preventDefault(); button.disabled=true; select.disabled=true;
    try {const result=await window.GMTPortalApi.savePersonalPortalDesign({theme:select.value,version}); version=result.version; status.textContent='Your design is saved. It will appear on supported portal pages.';}
    catch(error) {status.textContent=error.message || 'Could not save your design.';}
    finally {button.disabled=false;select.disabled=false;}
  });
})();
