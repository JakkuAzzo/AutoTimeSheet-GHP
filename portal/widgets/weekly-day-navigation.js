(function () {
  'use strict';
  function start() {
    var navigation=document.querySelector('[data-weekly-day-navigation]'), container=document.getElementById('days-container');
    if(!navigation || !container) return;
    function refresh() {
      var focused=document.activeElement, focusedIndex=focused && focused.dataset && focused.dataset.dayIndex;
      navigation.replaceChildren();
      Array.from(container.querySelectorAll('.day-card')).forEach(function(card,index){
        var input=card.querySelector('[data-field="date"]'), button=document.createElement('button');
        button.type='button'; button.className='weekly-day-link'; button.dataset.dayIndex=card.dataset.dayIndex || String(index+1);
        var value=input && input.value, parsed=value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value+'T12:00:00Z') : null;
        button.textContent=parsed && !Number.isNaN(parsed.getTime()) ? new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short'}).format(parsed) : 'Day '+(index+1);
        button.addEventListener('click',function(){var toggle=card.querySelector('.collapse-day');if(card.classList.contains('is-collapsed') && toggle) toggle.click(); card.scrollIntoView({behavior:'smooth',block:'center'}); if(toggle) toggle.focus({preventScroll:true});});
        navigation.append(button);
        if(focusedIndex && focusedIndex===button.dataset.dayIndex) button.focus({preventScroll:true});
      });
      navigation.hidden=!navigation.childElementCount;
    }
    new MutationObserver(refresh).observe(container,{childList:true});
    container.addEventListener('change',function(event){if(event.target.matches('[data-field="date"]')) refresh();});
    refresh();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
}());
