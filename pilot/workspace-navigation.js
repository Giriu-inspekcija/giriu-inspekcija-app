/* Exact, role-scoped counts. No private workspace data is cached in the shell. */
(() => {
  'use strict';
  const tr=(text,params={})=>(globalThis.giI18n||globalThis.window?.giI18n)?.t(text,params) ?? String(text).replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
  window.giWorkspaceNavigation = ({client,root,user,role,isApproved,feedbackPendingCount}) => {
    const keys=['tasks','time','incidents','expenses','team','feedback','documents'];
    let revision=0,paintedActor=null,paintedRole=null;
    const buttons=()=>[...root.querySelectorAll('[data-nav]')];
    function paint(values={},state='ready'){
      for(const button of buttons()){
        const badge=button.querySelector('[data-nav-count]');
        if(!badge)continue;
        const key=button.dataset.nav==='realCases'?'expenses':button.dataset.nav;
        const badgeState=state==='ready'&&key==='feedback'&&values.feedback===null?'unavailable':state;
        const count=badgeState==='ready'&&Number.isSafeInteger(values[key])&&values[key]>0?values[key]:0;
        badge.textContent=count>99?'99+':String(count);
        badge.hidden=!count;
        const text=count?tr('Laukia veiksmų: ')+count+'.':badgeState==='unavailable'?tr('Skaitiklio nepavyko atnaujinti.'):'';
        const description=button.querySelector('[data-nav-description]');
        if(description)description.textContent=text;
        button.title=text;
        button.dataset.countState=badgeState;
      }
    }
    function clear(){revision++;paintedActor=null;paintedRole=null;paint({},'idle');}
    async function refresh(){
      const actor=user()?.id,scope=role(),request=++revision;
      if(!actor||!isApproved()){paintedActor=null;paintedRole=null;paint({},'idle');return;}
      if(paintedActor!==actor||paintedRole!==scope){
        paintedActor=actor;paintedRole=scope;paint({},'loading');
      }
      const current=()=>user()?.id===actor&&role()===scope&&isApproved();
      try{
        const [result,pending]=await Promise.all([client.rpc('gi_navigation_counts'),
          feedbackPendingCount?Promise.resolve().then(feedbackPendingCount).catch(()=>({error:true})):null]);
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
        if(feedbackPendingCount){
          const count=pending===null?0:!pending?.error&&Number.isSafeInteger(pending?.count)&&pending.count>=0?pending.count:null;
          paint({...values,feedback:count});
        }else paint(values);
      }catch{
        if(request!==revision)return;
        if(!current()){clear();return;}
        paint({},'unavailable');
      }
    }
    return {refresh,clear};
  };
})();
