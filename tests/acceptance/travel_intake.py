"""Project isolation and confirmation in the real mobile form, using synthetic RPCs."""
from pathlib import Path


def check_travel_form(page):
    page.set_viewport_size({"width": 375, "height": 667})
    page.set_content('<main id="root"></main>')
    page.add_script_tag(path=str(Path(__file__).resolve().parents[2] / "pilot/scoped-cases.js"))
    page.evaluate("""() => {
      const first='00000000-0000-4000-8000-000000000001', other='00000000-0000-4000-8000-000000000002';
      window.tripCalls=[];
      const client={rpc:async(name,args)=>{
        tripCalls.push([name,args]);
        let data=[];
        if(name==='gi_real_workspace_enabled')data=false;
        if(name==='gi_real_expense_workspace_enabled')data=true;
        if(name==='gi_real_my_expense_projects')data=[first,other].map((project_id,i)=>
          ({project_id,label:'Test project '+i,can_submit:true,can_review:false}));
        if(name==='gi_real_workspace_receipt_projects')data=[first,other];
        if(name==='gi_real_workspace_receipt_vehicles' && args.p_project===first)
          data=[{vehicle_id:'00000000-0000-4000-8000-000000000003',label:'Synthetic car'}];
        return {data,error:null};
      }};
      return giRealCases({client,user:()=>({id:'synthetic'}),isStaff:()=>false,volunteers:()=>[],
        root:document.querySelector('#root')}).open();
    }""")
    page.get_by_text("Pateikti kvitą", exact=True).click()
    form = page.locator("[data-receipt-intake]")
    field = lambda name: form.get_by_label(name, exact=True)
    field("Projektas").select_option(label="Test project 0")
    field("Kvito kategorija").select_option("fuel")
    assert field("Transporto priemonė").input_value().endswith("003")
    assert not field("Atstumas (km)").is_visible()
    field("Maršrutas").fill("Synthetic A – B")
    confirmed = field("Patvirtinu šiuos kelionės duomenis")
    confirmed.check()
    field("Maršrutas").fill("Synthetic A – B – A")
    assert not confirmed.is_checked()
    field("Kvito data").fill("2026-01-03")
    field("Patvirtinu kvito datą").check()
    assert field("Kelionės data").input_value() == "2026-01-03"
    field("Kelionės data").fill("2026-01-01")
    field("Kvito data").fill("2026-01-04")
    field("Patvirtinu kvito datą").check()
    assert field("Kelionės data").input_value() == "2026-01-01"
    form.get_by_text("Papildomi kelionės duomenys", exact=True).click()
    for label, value in [("Išlaidų paskirtis", "Synthetic purpose"), ("Išvykimo vieta", "Synthetic A"),
                         ("Kelionės tikslas", "Synthetic B"), ("Atstumas (km)", "8"), ("Kelionės data", "2026-01-01")]:
        field(label).fill(value)
    assert field("Maršrutas").is_disabled()
    confirmed.check()
    field("Išlaidų paskirtis").fill("Revised purpose")
    assert not confirmed.is_checked()
    confirmed.check()
    field("Projektas").select_option(label="Test project 1")
    form.get_by_text("Šiam projektui neturite aktyvios transporto priemonės.", exact=False).wait_for()
    assert not confirmed.is_checked() and field("Transporto priemonė").is_disabled()
    assert all(field(name).input_value() == "" for name in
               ["Išlaidų paskirtis", "Maršrutas", "Išvykimo vieta", "Kelionės tikslas", "Atstumas (km)", "Kelionės data"])
    assert page.evaluate("""!tripCalls.some(([name,args])=>
        name==='gi_real_workspace_receipt_journeys' && args.p_project.endsWith('002'))""")

