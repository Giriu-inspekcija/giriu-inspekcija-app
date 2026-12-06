import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../pilot/profile-name.js',import.meta.url),'utf8');
const context={window:{}};runInNewContext(source,context);
const {normalize,validate}=context.window.giProfileName;

test('full names accept diacritics, multiple names, hyphens and apostrophes',()=>{
  for(const name of ['Ąžuolas Žemaitis','Jonas Petras Jonaitis','Ona Petraitienė-Jonaitienė',
    'Anne-Marie O’Neil',"Jean D'Arc",'Ana OʼNeil','Ludwig van Beethoven','Іван Петренко',
    'Αλέξανδρος Παπαδόπουλος','山田 太郎']){
    const result=validate(name);
    assert.equal(result.valid,true,name);assert.equal(result.value,name);
    assert.equal(result.error,'');
  }
});

test('Unicode spaces and combining marks normalize to a stable full name',()=>{
  const value='\u3000A\u0328z\u030cuolas\u00a0\u202fZ\u030cemaitis\u2009 ';
  assert.equal(normalize(value),'Ąžuolas Žemaitis');
  const result=validate(value);assert.equal(result.valid,true);
  assert.equal(result.value,'Ąžuolas Žemaitis');
  assert.equal(normalize(result.value),result.value,'normalization is idempotent');
});

test('single words, initials and broken separators cannot pass as a complete name',()=>{
  for(const value of ['', '   ', 'Jonas','J Jonaitis','Jonas J','Ieva D.','J. J.',
    'J-P Dupont','Anna B-C','Anna -Marie','Anna Marie-','Anna Marie--Claire',
    "Anna 'Marie",'Anna Marie’','Anna ʼʼ','A-B C-D',null,undefined,123,{}]){
    const result=validate(value);assert.equal(result.valid,false,String(value));
    assert.ok(result.error);
  }
});

test('digits, formula prefixes, markup and hidden controls stay invalid',()=>{
  for(const value of ['Jonas Jonaitis2','=Jonas Jonaitis','+Jonas Jonaitis','@Jonas Jonaitis',
    '<Jonas> Jonaitis','Jonas / Jonaitis','Jonas_Jonaitis','Jonas\nJonaitis',
    '\tJonas Jonaitis','Jonas Jonaitis\r','Jonas\u0000 Jonaitis','Jonas\u200b Jonaitis',
    'Jonas\u200d Jonaitis','Jonas\u202e Jonaitis','Jonas\ufeff Jonaitis',
    'Jonas\u2028Jonaitis','Jonas\u2029Jonaitis']){
    assert.equal(validate(value).valid,false,JSON.stringify(value));
  }
  assert.equal(normalize('\tJonas Jonaitis'),'\tJonas Jonaitis','normalization does not remove a tab');
  assert.equal(normalize('Jonas Jonaitis\n'),'Jonas Jonaitis\n','normalization does not remove a newline');
});

test('the 100-character limit uses normalized Unicode characters',()=>{
  const boundary='A'.repeat(49)+' '+'B'.repeat(50);
  assert.equal(validate(boundary).valid,true);
  assert.equal(validate(boundary+'B').valid,false);
  const astral='𐐀'.repeat(49)+' '+'𐐨'.repeat(50);
  assert.equal([...astral].length,100);assert.equal(validate(astral).valid,true);
  assert.equal(validate(astral+'𐐨').valid,false);
  assert.equal(validate('A\u0301'.repeat(49)+' '+'B'.repeat(50)).valid,true,'NFC normalization precedes length check');
});

test('validation never invents or changes a declared name beyond normalization',()=>{
  const result=validate('  Ona\u00a0Petraitienė-Jonaitienė  ');
  assert.equal(result.value,'Ona Petraitienė-Jonaitienė');
  assert.equal(validate('ona petraitienė').value,'ona petraitienė');
  assert.equal(validate('Ieva D.').value,'Ieva D.','an initial is not expanded or deleted');
});

const app=readFileSync(new URL('../pilot/app.js',import.meta.url),'utf8');
const profileFunctions=app.slice(app.indexOf('  function clearOwnProfileName(){'),app.indexOf('  const incidentCategoryLabel='));
const profileSubmit=app.slice(app.indexOf("  $('profileNameForm').addEventListener('submit'"),app.indexOf("  $('authForm').addEventListener('submit'"));

function profileHarness(){
  const elements=new Map(),requests=[],toasts=[];
  const element=id=>{
    if(!elements.has(id))elements.set(id,{value:'',textContent:'',disabled:false,hidden:false,open:false,
      validity:'',handlers:{},attributes:{},
      close(){this.open=false;},showModal(){this.open=true;},focus(){this.focused=true;},
      reset(){element('profileFullName').value='';},setCustomValidity(value){this.validity=value;},reportValidity(){},
      removeAttribute(name){delete this.attributes[name];},
      addEventListener(type,handler){this.handlers[type]=handler;}});
    return elements.get(id);
  };
  element('profileNameSave').textContent='Išsaugoti';
  const state={tr:value=>value,window:{},$:element,currentUser:{id:'first-user'},profile:{registration_state:'active',display_name:'Ona'},
    passwordRecovery:false,ownProfileName:null,ownProfileNameOwner:null,ownProfileNameRevision:0,ownProfileNameSaving:false,
    navigator:{onLine:true},expiredSession:()=>false,endExpiredSession(){throw Error('Unexpected expired-session path');},
    toast:message=>toasts.push(message),refreshWorkspace:async()=>{},
    client:{rpc(name,args){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
      requests.push({name,args,resolve,reject});return promise;}},
    busy(button,message){const before=button.textContent;button.disabled=true;button.textContent=message;
      button.attributes['aria-busy']='true';return()=>{button.disabled=false;button.textContent=before;button.removeAttribute('aria-busy');};}};
  runInNewContext(source+'\n'+profileFunctions+'\n'+profileSubmit,state);
  return {state,element,requests,toasts,reply(index,full_name,needs_completion=false){
    requests[index].resolve({data:{full_name,needs_completion},error:null});
  }};
}

test('a background profile refresh cannot invalidate the open name dialog request or discard typing',async()=>{
  const h=profileHarness(),opening=h.state.openOwnProfileName();
  assert.equal(h.requests.length,1);assert.equal(h.requests[0].name,'gi_my_profile_name');
  assert.equal(h.element('profileNameDialog').open,true);assert.equal(h.element('profileNameSave').disabled,true);
  const revision=h.state.ownProfileNameRevision;
  await h.state.refreshOwnProfileName();
  assert.equal(h.requests.length,1,'background refresh does not compete with the visible form');
  assert.equal(h.state.ownProfileNameRevision,revision);
  h.reply(0,'Ona',true);await opening;
  assert.equal(h.element('profileFullName').value,'Ona');
  assert.equal(h.element('profileFullName').disabled,false);assert.equal(h.element('profileNameSave').disabled,false);
  assert.equal(h.element('profileNameReminder').hidden,false);
  h.element('profileFullName').value='Ona Jonaitė';
  await h.state.refreshOwnProfileName();
  assert.equal(h.element('profileFullName').value,'Ona Jonaitė','typed correction survives a background refresh');
});

test('logout during save clears private fields and late replies cannot affect a new session',async()=>{
  for(const laterActor of ['first-user','second-user'])for(const failure of [false,true]){
    const h=profileHarness(),opening=h.state.openOwnProfileName();h.reply(0,'Ona',true);await opening;
    h.element('profileFullName').value='  Ona\u00a0Jonaitė  ';
    const saving=h.element('profileNameForm').handlers.submit({preventDefault(){}});
    assert.equal(h.requests[1].name,'gi_update_my_full_name');
    assert.equal(h.requests[1].args.p_full_name,'Ona Jonaitė');
    assert.equal(h.element('profileNameSave').disabled,true);assert.equal(h.element('profileNameClose').disabled,true);
    h.state.clearOwnProfileName();h.state.currentUser=null;h.state.profile=null;
    assert.equal(h.element('profileFullName').value,'');assert.equal(h.element('profileNameDialog').open,false);
    assert.equal(h.state.ownProfileName,null);assert.equal(h.state.ownProfileNameSaving,false);
    assert.equal(h.element('profileNameClose').disabled,false);assert.equal(h.element('profileNameSave').disabled,false);
    assert.equal(h.element('profileNameSave').textContent,'Išsaugoti');
    assert.equal(h.element('profileNameSave').attributes['aria-busy'],undefined);
    h.state.currentUser={id:laterActor};h.state.profile={registration_state:'active',display_name:'Jonas Petraitis'};
    const laterOpen=h.state.openOwnProfileName();h.reply(2,'Jonas Petraitis');await laterOpen;
    if(failure)h.requests[1].reject(Error('Late failed save'));else h.reply(1,'Ona Jonaitė');
    await saving;
    assert.equal(h.state.profile.display_name,'Jonas Petraitis');assert.equal(h.state.ownProfileNameOwner,laterActor);
    assert.equal(h.element('profileFullName').value,'Jonas Petraitis');assert.equal(h.element('profileNameDialog').open,true);
    assert.equal(h.element('profileNameClose').disabled,false);assert.equal(h.element('profileNameSave').disabled,false);
    assert.equal(h.element('profileNameSave').textContent,'Išsaugoti');assert.equal(h.toasts.length,0);
  }
});
