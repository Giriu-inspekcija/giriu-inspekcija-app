"""Project isolation and confirmation in the real mobile form, using synthetic RPCs."""
from pathlib import Path


def check_route_purpose_contract(sql, token, fuel, db_url):
    """One rollback-only SQL scenario on the already authorized disposable fixture.

    Existing core acceptance covers detailed origin/destination travel. This adds
    the changed contract: separate short route/purpose and legacy combined text,
    including exact replay, linked originals and immutable journey validation.
    """
    import base64
    import json
    from urllib.parse import urlparse
    from uuid import uuid4

    if urlparse(db_url).hostname not in ('127.0.0.1', 'localhost'):
        raise ValueError('Route acceptance requires disposable loopback PostgreSQL')
    if fuel.get('p_kind') != 'fuel' or not fuel.get('p_receipt_base64'):
        raise ValueError('Route acceptance requires the existing inline synthetic fuel fixture')
    claims = base64.urlsafe_b64decode(token.split('.')[1] + '===').hex()
    original = base64.b64decode(fuel['p_receipt_base64'])
    cases = []
    for mode in ('combined', 'separate'):
        ids = [str(uuid4()) for _ in range(4)]
        route = 'Synthetic A via B and back'
        purpose = route if mode == 'combined' else 'Synthetic site inspection'
        travel = {key: value for key, value in fuel['p_travel'].items()
                  if key not in ('origin', 'destination', 'distance_m', 'journey_id', 'route')}
        travel['route'] = route
        cases.append({'root': {**fuel, 'p_id': ids[0], 'p_purpose': purpose, 'p_travel': travel},
                      'linked_id': ids[1], 'reject_route_id': ids[2], 'reject_purpose_id': ids[3],
                      'linked_original': base64.b64encode(original + b'\n').decode()})
    encoded = json.dumps(cases, ensure_ascii=False).encode().hex()
    sql(f"""BEGIN;
      SET LOCAL ROLE authenticated;
      DO $route_contract$
      DECLARE fixture jsonb; input jsonb; result uuid; snapshot jsonb; linked jsonb;
        journey uuid; expected jsonb; saved_travel jsonb; attempt integer; rejected boolean;
      BEGIN
        PERFORM set_config('request.jwt.claims',convert_from(decode('{claims}','hex'),'UTF8'),true);
        FOR fixture IN SELECT value FROM jsonb_array_elements(
          convert_from(decode('{encoded}','hex'),'UTF8')::jsonb) LOOP
          input:=fixture->'root';
          FOR attempt IN 1..2 LOOP
            result:=public.gi_real_submit_workspace_receipt(
              (input->>'p_project')::uuid,(input->>'p_id')::uuid,(input->>'p_expected_user')::uuid,
              (input->>'p_amount_eur_cents')::integer,input->>'p_purpose',
              (input->>'p_request_compensation')::boolean,input->>'p_kind',input->'p_travel',
              input->>'p_receipt_base64',input->>'p_mime',input->>'p_filename');
            IF result IS DISTINCT FROM (input->>'p_id')::uuid THEN
              RAISE EXCEPTION 'Short route receipt or identical replay was not confirmed';
            END IF;
          END LOOP;
          SELECT value INTO STRICT snapshot FROM public.gi_real_project_expenses(
            (input->>'p_project')::uuid,result,NULL) value;
          IF snapshot->>'purpose' IS DISTINCT FROM input->>'p_purpose'
             OR decode(snapshot->>'receipt_base64','base64') IS DISTINCT FROM decode(input->>'p_receipt_base64','base64') THEN
            RAISE EXCEPTION 'Short route intake changed purpose or original bytes';
          END IF;
          journey:=(snapshot->'delivery'->>'journey_id')::uuid;
          expected:=(input->'p_travel')-ARRAY['receipt_confirmed','receipt_on','fuel_litres','vehicle_id'];
          SELECT travel INTO STRICT saved_travel FROM public.gi_real_workspace_receipt_journeys(
            (input->>'p_project')::uuid,NULL,NULL) choice WHERE choice.journey_id=journey;
          IF saved_travel IS DISTINCT FROM expected THEN
            RAISE EXCEPTION 'Short route journey changed its confirmed snapshot';
          END IF;
          linked:=input || jsonb_build_object('p_id',fixture->>'linked_id',
            'p_receipt_base64',fixture->>'linked_original',
            'p_travel',(input->'p_travel') || jsonb_build_object('journey_id',journey));
          input:=linked;
          result:=public.gi_real_submit_workspace_receipt(
            (input->>'p_project')::uuid,(input->>'p_id')::uuid,(input->>'p_expected_user')::uuid,
            (input->>'p_amount_eur_cents')::integer,input->>'p_purpose',
            (input->>'p_request_compensation')::boolean,input->>'p_kind',input->'p_travel',
            input->>'p_receipt_base64',input->>'p_mime',input->>'p_filename');
          SELECT value INTO STRICT snapshot FROM public.gi_real_project_expenses(
            (input->>'p_project')::uuid,result,NULL) value;
          IF result IS DISTINCT FROM (fixture->>'linked_id')::uuid
             OR snapshot->'delivery'->>'journey_id' IS DISTINCT FROM journey::text
             OR decode(snapshot->>'receipt_base64','base64') IS DISTINCT FROM decode(fixture->>'linked_original','base64') THEN
            RAISE EXCEPTION 'Linked short route original did not preserve the scoped journey';
          END IF;
          FOR attempt IN 1..2 LOOP
            input:=linked || CASE WHEN attempt=1 THEN jsonb_build_object(
              'p_id',fixture->>'reject_route_id',
              'p_travel',(linked->'p_travel') || jsonb_build_object('route','Changed synthetic route'))
              ELSE jsonb_build_object('p_id',fixture->>'reject_purpose_id','p_purpose','Changed synthetic purpose') END;
            rejected:=false;
            BEGIN
              PERFORM public.gi_real_submit_workspace_receipt(
                (input->>'p_project')::uuid,(input->>'p_id')::uuid,(input->>'p_expected_user')::uuid,
                (input->>'p_amount_eur_cents')::integer,input->>'p_purpose',
                (input->>'p_request_compensation')::boolean,input->>'p_kind',input->'p_travel',
                input->>'p_receipt_base64',input->>'p_mime',input->>'p_filename');
            EXCEPTION WHEN SQLSTATE '22023' THEN rejected:=true;
            END;
            IF NOT rejected OR EXISTS(SELECT 1 FROM public.gi_real_project_expenses(
              (input->>'p_project')::uuid,(input->>'p_id')::uuid,NULL)) THEN
              RAISE EXCEPTION 'Linked journey mutation escaped rejection or left a partial receipt';
            END IF;
          END LOOP;
        END LOOP;
      END $route_contract$;
      ROLLBACK;""")
    ids = [case['root']['p_id'] for case in cases] + [case['linked_id'] for case in cases]
    literals = ','.join("'" + value + "'::uuid" for value in ids)
    assert sql(f'SELECT count(*) FROM private.gi_real_expenses WHERE id IN ({literals})') == '0'
    print('PASS isolated short routes: separate and legacy combined purpose, exact replay, linked originals, immutable snapshot; rolled back', flush=True)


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

