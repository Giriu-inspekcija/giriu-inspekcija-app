/* Exact, role-scoped counts. No private workspace data is cached in the shell. */
(() => {
  'use strict';
  const tr=(text,params={})=>(globalThis.giI18n||globalThis.window?.giI18n)?.t(text,params) ?? String(text).replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
  window.giWorkspaceNavigation = ({client,root,user,role,isApproved,feedbackPendingCount}) => {
    const keys=['tasks','time','incidents','expenses','team','feedback','documents'];
    let revision=0,paintedActor=null,paintedRole=null;
    const buttons=()=>[...root.querySelectorAll('[data-nav]')];
    function paint(values={},state='ready',onlyFeedback=false){
      for(const button of buttons()){
        const badge=button.querySelector('[data-nav-count]');
        if(!badge)continue;
        const key=button.dataset.nav==='realCases'?'expenses':button.dataset.nav;
        if(onlyFeedback&&key!=='feedback')continue;
        const scoped=key==='feedback'&&feedbackPendingCount&&isApproved();
        const value=scoped&&state!=='idle'?feedbackPendingCount():values[key];
        const badgeState=scoped&&state!=='idle'?(value===null?'unavailable':'ready'):state;
        const count=badgeState==='ready'&&Number.isSafeInteger(value)&&value>0?value:0;
        badge.textContent=count>99?'99+':String(count);
        badge.hidden=!count;
        const text=count?tr('Laukia veiksmų: ')+count+'.':badgeState==='unavailable'?tr('Skaitiklio nepavyko atnaujinti.'):'';
        const description=button.querySelector('[data-nav-description]');
        if(description)description.textContent=text;
        button.title=text;
        button.dataset.countState=badgeState;
      }
    }
    function refreshFeedback(){if(feedbackPendingCount)paint({},user()?.id&&isApproved()?'ready':'idle',true);}
    function clear(){revision++;paintedActor=null;paintedRole=null;paint({},'idle');}
    async function refresh(){
      const actor=user()?.id,scope=role(),request=++revision;
      if(!actor||!isApproved()){paintedActor=null;paintedRole=null;paint({},'idle');return;}
      if(paintedActor!==actor||paintedRole!==scope){
        paintedActor=actor;paintedRole=scope;paint({},'loading');
      }
      const current=()=>user()?.id===actor&&role()===scope&&isApproved();
      try{
        const result=await client.rpc('gi_navigation_counts');
        if(request!==revision)return;
        if(!current()){clear();return;}
        if(result?.error){paint({},'unavailable');return;}
        const values=Array.isArray(result?.data)&&result.data.length===1?result.data[0]:result?.data;
        // Missing or malformed data is an unavailable count, never proof that
        // the user's queue is empty. The SQL result always includes all keys.
        if(!values||Array.isArray(values)||typeof values!=='object'
          ||!keys.every(key=>Object.hasOwn(values,key)&&Number.isSafeInteger(values[key])&&values[key]>=0)){
          paint({},'unavailable');return;
        }
        paint(values);
      }catch{
        if(request!==revision)return;
        if(!current()){clear();return;}
        paint({},'unavailable');
      }
    }
    return {refresh,clear,refreshFeedback};
  };
})();
