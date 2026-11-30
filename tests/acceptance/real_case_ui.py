"""Focused browser contract for scoped-case UI with synthetic mocked SDK.
Real authorization is exercised separately by real_case_core.py.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

JS=Path(__file__).resolve().parents[2]/'pilot'/'scoped-cases.js'
with sync_playwright() as p:
    for engine in (p.chromium,p.webkit):
        browser=engine.launch()
        page=browser.new_page()
        page.set_content('<main id="root"></main>')
        page.add_script_tag(path=str(JS))
        page.evaluate("""() => {
          window.calls=[]; window.on=true; window.staff=true; window.full=false; window.cats=[];
          window.visible=true; window.uid='member';
          const scope={id:'event-id',scope_kind:'incident',cursor_key:'incident:event-id',label:'Synthetic event',description_visible:true};
          const client={
            rpc:async(name,args)=>{calls.push([name,args]);let data=[];
              if(name==='gi_real_workspace_enabled') data=on;
              if(name==='gi_real_scope_list') data=visible?[scope]:[];
              if(name==='gi_real_full_access_state') data=[{direct_access:full,inherited_access:false}];
              if(name==='gi_real_partial_access_state') data=[{direct_categories:cats,inherited_categories:[]}];
              if(name==='gi_real_set_full_access'){full=args.p_grant;data=full}
              if(name==='gi_real_set_partial_access'){cats=args.p_categories;data=cats}
              return {data,error:null}
            },
            from:()=>({select(){return this},eq(){return this},limit(){return Promise.resolve({data:[],error:null})}})
          };
          window.ui=giRealCases({client,user:()=>({id:uid}),isStaff:()=>staff,volunteers:()=>[{id:'vol',display_name:'Test volunteer'}],root:document.querySelector('#root')});
        }""")
        page.evaluate("ui.open()")
        page.get_by_role('button',name='Įvykis: Synthetic event').click()
        page.get_by_label('Pasirinkti savanorį').select_option('vol')
        page.get_by_role('button',name='Suteikti visą prieigą',exact=True).click()
        page.get_by_role('button',name='Atšaukti visą prieigą',exact=True).wait_for()
        assert page.evaluate("calls.filter(x=>x[0]==='gi_real_set_full_access').length")==1
        page.get_by_text('Pasirinktinė prieiga',exact=True).click()
        page.get_by_label('Kontaktai',exact=True).check()
        page.get_by_role('button',name='Išsaugoti pasirinktinę prieigą').click()
        page.wait_for_function("cats.includes('contacts')")
        page.get_by_role('button',name='Atšaukti visą prieigą',exact=True).click()
        page.get_by_role('button',name='Suteikti visą prieigą',exact=True).wait_for()
        assert page.evaluate("cats.includes('contacts')")
        page.evaluate("visible=false; staff=false; ui.refresh()")
        page.get_by_text('Nėra prieinamų atvejų.').wait_for()
        assert page.get_by_text('Synthetic event').count()==0
        page.evaluate("on=false; ui.open()")
        page.get_by_text('Atvejų darbo vieta šiuo metu neaktyvi.').wait_for()
        page.evaluate("ui.clear()")
        assert page.locator('#root').inner_text()==''
        browser.close()
        print('PASS scoped cases UI '+engine.name+' one-click full/revoke, independent choices, stale scope removal, closed gate')
