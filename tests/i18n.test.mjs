import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../pilot/i18n.js',import.meta.url),'utf8');
const dictionary=JSON.parse(readFileSync(new URL('../pilot/locales/en-ui.json',import.meta.url),'utf8'));

function element(tag='SPAN',text='',attributes={}) {
  const node={tagName:tag.toUpperCase(),type:'text',textContent:text,children:[],dataset:{},isConnected:true,
    attributes:{...attributes},handlers:{},value:'',defaultValue:'',checked:false,defaultChecked:false,
    hasAttribute(name){return Object.hasOwn(this.attributes,name);},
    getAttribute(name){return this.attributes[name]??null;},
    setAttribute(name,value){this.attributes[name]=String(value);},
    matches(selector){
      if(selector==='input, textarea, select')return ['INPUT','TEXTAREA','SELECT'].includes(this.tagName);
      return selector.split(',').some(part=>this.hasAttribute(part.trim().slice(1,-1)));
    },
    closest(){return null;},querySelectorAll(){return [];},
    addEventListener(name,fn){this.handlers[name]=fn;}};
  if(attributes['data-language'])node.dataset.language=attributes['data-language'];
  return node;
}
function harness({saved=null,browser='lt-LT',url='https://komanda.giriuinspekcija.lt/pilot/?task=sample#kvitas/example',
  blocked=false,nodes=[],translations=dictionary}={}) {
  const store=new Map(saved===null?[]:[['gi-language-v1',saved]]),events={},documentEvents={},replacements=[];
  let reloads=0,confirmAnswer=true;
  const confirmations=[];
  const storage={getItem(key){if(blocked)throw Error('Storage disabled');return store.get(key)??null;},
    setItem(key,value){if(blocked)throw Error('Storage disabled');store.set(key,String(value));}};
  const doc={readyState:'complete',documentElement:{},
    getElementById(id){return nodes.find(node=>node.getAttribute('id')===id)||null;},
    querySelectorAll(selector){return nodes.filter(node=>node.matches(selector));},
    addEventListener(name,fn){documentEvents[name]=fn;}};
  const window={document:doc,navigator:{languages:[browser],language:browser},localStorage:storage,sessionStorage:storage,
    giEnglishTranslations:translations,location:{href:url,reload(){reloads++;},replace(href){replacements.push(href);}},
    confirm(message){confirmations.push(message);return confirmAnswer;},
    addEventListener(name,fn){events[name]=fn;}};
  runInNewContext(source,{window,URL,queueMicrotask});
  return {api:window.giI18n,doc,store,events,documentEvents,confirmations,replacements,
    reloads:()=>reloads,confirm(value){confirmAnswer=value;},
    dispatch(name,target,extra={}){documentEvents[name]?.({target,...extra});}};
}

test('new visitors get a usable language and saved preference takes priority over browser language',()=>{
  assert.equal(harness({browser:'lt-LT'}).api.language(),'lt');
  assert.equal(harness({browser:'en-US'}).api.language(),'en');
  assert.equal(harness({browser:'fr-FR'}).api.language(),'en');
  const english=harness({browser:'lt-LT',saved:'en'});
  assert.equal(english.api.language(),'en');assert.equal(english.api.locale(),'en-GB');
  assert.equal(english.doc.documentElement.lang,'en');
  const lithuanian=harness({browser:'en-GB',saved:'lt'});
  assert.equal(lithuanian.api.locale(),'lt-LT');
  assert.equal(harness({browser:'en',saved:'invalid'}).api.language(),'en');
  const link=harness({browser:'lt-LT',saved:'lt',url:'https://example.test/pilot/?lang=en'});
  assert.equal(link.api.language(),'en');assert.equal(link.store.get('gi-language-v1'),'en');
  assert.equal(harness({browser:'lt-LT',saved:link.store.get('gi-language-v1')}).api.language(),'en',
    'the explicit language survives an OAuth callback without its query parameter');
});

test('translation interpolates named and positional values, retains unknown text and ignores inherited catalogue keys',()=>{
  const translations=Object.assign(Object.create({Inherited:'Should not be used'}),dictionary,{
    'Sveiki, {name}. Įrašų: {0}.':'Hello, {name}. Entries: {0}.'});
  const {api}=harness({saved:'en',translations});
  assert.equal(api.t('Darbai'),'Tasks');
  assert.equal(api.t('Sveiki, {name}. Įrašų: {0}.',{name:'Ona',0:3}),'Hello, Ona. Entries: 3.');
  assert.equal(api.t('Įrašai: {0}',['unchanged value']),'Įrašai: unchanged value');
  assert.equal(api.t('Unknown {missing}'),'Unknown {missing}');
  assert.equal(api.t('Inherited'),'Inherited');
  assert.equal(api.t('Anykščiai – Kaunas'),'Anykščiai – Kaunas');
  assert.equal(harness({saved:'lt'}).api.t('Darbai'),'Darbai');
});

test('only explicitly marked text and attributes change; control values and user text remain intact',()=>{
  const label=element('span','  Darbai  ',{'data-i18n':''});
  const userText=element('p','Darbai');
  const input=element('input','',{'placeholder':'Vardas ir pavardė','data-i18n-placeholder':''});
  input.value='Darbai';
  const button=element('button','EN',{'data-language':'en'});
  const h=harness({saved:'en',nodes:[label,userText,input,button]});
  assert.equal(label.textContent,'  Tasks  ');
  assert.equal(userText.textContent,'Darbai');assert.equal(input.value,'Darbai');
  assert.equal(input.getAttribute('placeholder'),'Full name');
  assert.equal(button.getAttribute('aria-pressed'),'true');
  h.api.apply();assert.equal(label.textContent,'  Tasks  ','applying static markers twice is stable');
});

test('choosing the same language does not reload, and changing language persists the preference',()=>{
  const h=harness({saved:'lt'});
  assert.equal(h.api.setLanguage('lt'),false);assert.equal(h.reloads(),0);
  assert.equal(h.api.setLanguage('invalid'),false);assert.equal(h.reloads(),0);
  assert.equal(h.api.setLanguage('en'),true);assert.equal(h.reloads(),1);
  assert.equal(h.store.get('gi-language-v1'),'en');assert.equal(h.confirmations.length,0);
  assert.equal(h.api.setLanguage('en'),false,'a second click cannot start duplicate navigation');
});

test('cancelled language change keeps a typed draft, selected files and the existing preference',()=>{
  const input=element('textarea');input.value='Initial note';
  const h=harness({saved:'lt'});
  h.dispatch('focusin',input);input.value='Unsent note';h.dispatch('input',input);
  assert.equal(h.api.hasUnsavedChanges(),true);
  h.confirm(false);assert.equal(h.api.setLanguage('en'),false);
  assert.equal(h.reloads(),0);assert.equal(h.store.get('gi-language-v1'),'lt');
  assert.equal(input.value,'Unsent note');assert.match(h.confirmations[0],/Neišsaugoti/);
  input.value='Initial note';assert.equal(h.api.hasUnsavedChanges(),false,'reverting an edit clears its dirty state');
  const file=element('input');file.type='file';file.files=[{name:'receipt.jpg',size:1200,lastModified:123}];
  h.dispatch('change',file);assert.equal(h.api.hasUnsavedChanges(),true,'a file picker without focus is guarded');
  assert.equal(h.api.setLanguage('en'),false);assert.equal(file.files.length,1);
});

test('draft confirmation is limited to language changes and saved forms can be marked clean',()=>{
  const input=element('input'),h=harness({saved:'en'});
  h.dispatch('focusin',input);input.value='Saved name';h.dispatch('input',input);
  assert.equal(h.api.hasUnsavedChanges(),true);
  assert.equal(h.events.beforeunload,undefined,'ordinary navigation does not gain a new global prompt');
  const form={querySelectorAll:()=>[input]};
  h.api.markClean(form);assert.equal(h.api.hasUnsavedChanges(),false);
  input.value='New unsaved name';h.dispatch('input',input);
  h.confirm(true);assert.equal(h.api.setLanguage('lt'),true);assert.equal(h.reloads(),1);
  assert.equal(h.confirmations.length,1);
  assert.match(h.confirmations[0],/Unsaved form entries and selected files will be lost/);
});

test('successful form resets clear draft protection but cancelled resets do not',async()=>{
  const form={},input=element('input'),h=harness();input.form=form;
  h.dispatch('focusin',input);input.value='Unsaved';h.dispatch('input',input);
  h.dispatch('reset',form,{defaultPrevented:true});await Promise.resolve();
  assert.equal(h.api.hasUnsavedChanges(),true);
  h.dispatch('reset',form);input.value='';await Promise.resolve();
  assert.equal(h.api.hasUnsavedChanges(),false);
});

test('programmatic drafts require language confirmation and can unregister their check',()=>{
  const h=harness({saved:'en'});let points=[];
  const unregister=h.api.addDraftCheck(()=>points.length>0);
  assert.equal(h.api.hasUnsavedChanges(),false);
  points=[[55.1,24.2]];
  assert.equal(h.api.hasUnsavedChanges(),true,'a map edit needs no input event to count as a draft');
  h.confirm(false);assert.equal(h.api.setLanguage('lt'),false);
  assert.equal(h.reloads(),0);assert.equal(h.store.get('gi-language-v1'),'en');
  unregister();unregister();
  assert.equal(h.api.hasUnsavedChanges(),false,'unregister is safe to repeat');
  assert.equal(h.api.setLanguage('lt'),true);assert.equal(h.reloads(),1);
  assert.equal(h.confirmations.length,1);
});

test('an uncertain programmatic draft check cannot silently reload the page',()=>{
  const h=harness({saved:'en'});
  const unregister=h.api.addDraftCheck(()=>{throw Error('Draft state unavailable');});
  assert.equal(h.api.hasUnsavedChanges(),true);
  h.confirm(false);assert.equal(h.api.setLanguage('lt'),false);assert.equal(h.reloads(),0);
  unregister();assert.equal(h.api.hasUnsavedChanges(),false);
});

test('closed dialogs do not keep prompting for completed decisions',()=>{
  const input=element('textarea'),dialog={open:true},h=harness();
  input.closest=selector=>selector==='dialog'?dialog:null;
  h.dispatch('focusin',input);input.value='Decision note';h.dispatch('input',input);
  assert.equal(h.api.hasUnsavedChanges(),true);
  dialog.open=false;assert.equal(h.api.hasUnsavedChanges(),false);
  dialog.open=true;assert.equal(h.api.hasUnsavedChanges(),true,'an unfinished reopened draft is still protected');
  h.api.markClean(input);assert.equal(h.api.hasUnsavedChanges(),false);
});

test('language selection works with blocked storage while preserving task links and receipt routes',()=>{
  const h=harness({blocked:true,browser:'lt'});
  assert.equal(h.api.setLanguage('en'),true);assert.equal(h.reloads(),0);
  const link=new URL(h.replacements[0]);
  assert.equal(link.searchParams.get('lang'),'en');assert.equal(link.searchParams.get('task'),'sample');
  assert.equal(link.hash,'#kvitas/example');
  assert.equal(harness({blocked:true,browser:'lt',url:link.href}).api.language(),'en');
  const next=harness({saved:'en',url:link.href});next.api.setLanguage('lt');
  assert.equal(new URL(next.replacements[0]).searchParams.get('lang'),'lt');
});
