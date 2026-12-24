import {readRecipe} from './video-recipes.mjs';

// Tell a dropped connection or a busy provider (worth retrying) apart from
// missing access or configuration (not worth retrying).
export async function failure(error){
  if(error?.name==='FunctionsFetchError' || error?.name==='FunctionsRelayError') return 'network';
  if(error?.name!=='FunctionsHttpError') return 'unavailable';
  const status=error.context?.status;
  let code;
  try { code=(await error.context.json())?.error; } catch {}
  if(status===429) return 'limited';
  if(status===401 || status===403) return 'denied';
  if(status===400 || status===413) return 'invalid';
  if(status>=500 && !['unavailable','config'].includes(code)) return 'busy';
  return 'unavailable';
}
// Only reached through the signed-in GI app. Provide scoped operations to
// our same-origin editor. Never send credentials or the database client.
export function versions(client,owner,active){
  const table=()=>{
    if(!owner || active()!==owner) throw Error('session');
    return client.from('gi_video_versions');
  };
  async function result(query){
    const {data,error}=await query;
    if(error || active()!==owner) throw Error('session');
    return data;
  }
  return {
    scope:owner,
    archive:async(body,signal)=>{
      if(!owner || active()!==owner || signal.aborted)throw Error('session');
      const {data,error}=await client.functions.invoke('gi-video-archive',{body,signal});
      if(active()!==owner || signal.aborted)throw Error('session');
      if(error?.context?.status===409)throw Error('integrity');
      if(error)throw Error(await failure(error));
      return data;
    },
    suggest:async (body,signal)=>{
      if(!owner || active()!==owner) throw Error('session');
      const {data,error}=await client.functions.invoke('gi-video-ai',{body,signal});
      if(active()!==owner || signal.aborted)throw Error('session');
      if(error)throw Error(await failure(error));
      return data;
    },
    list:async offset=>result(table().select('id,created_at,title:recipe->>title,project:recipe->>project,revision:recipe->>revision,day:recipe->>day')
      .eq('owner_id',owner).order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+9)),
    get:async id=>readRecipe(JSON.stringify((await result(table().select('recipe').eq('owner_id',owner).eq('id',id).single())).recipe)),
    save:async raw=>result(table().insert({recipe:readRecipe(raw),owner_id:owner}).select('id').single()),
    remove:async id=>result(table().delete().eq('owner_id',owner).eq('id',id).select('id').single())
  };
}
export function openDesk(client,active,en){
  const owner=active();
  if(!owner) return;
  const dialog=document.createElement('dialog'),frame=document.createElement('iframe');
  dialog.style.cssText='padding:0;border:0;width:100%;height:100%;max-width:100%;max-height:100%;background:#f1f4ef';
  frame.title=en?'Videos':'Vaizdo įrašai';
  frame.style.cssText='display:block;width:100%;height:100%;border:0';
  frame.src='./video.html';
  const close=()=>{dialog.close();dialog.remove();frame.src='about:blank';};
  const leave=()=>{
    if(!frame.contentWindow?.giVideoHasChanges?.() || confirm(en?'Close the editor? Unsaved edits and the preview will be lost.':'Užverti redaktorių? Neišsaugoti pakeitimai ir peržiūra dings.')) close();
  };
  dialog.addEventListener('cancel',e=>{e.preventDefault();leave();});
  frame.onload=()=>{
    if(!dialog.isConnected) return;
    if(active()!==owner) return close();
    if(!frame.contentWindow.giVideoAttach){
      close();
      location.assign('./video.html');
      return;
    }
    frame.contentWindow.giVideoAttach(versions(client,owner,active),leave);
  };
  dialog.append(frame);
  document.body.append(dialog);
  dialog.showModal();
  return close;
}
