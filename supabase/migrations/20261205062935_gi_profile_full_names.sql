-- Full names for future registrations and an owner-only correction flow.
-- Existing identities, roles and immutable accounting snapshots are untouched.
BEGIN;

CREATE FUNCTION private.gi_normalize_full_name(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $$
 SELECT btrim(regexp_replace(pg_catalog.normalize(p_name,'NFC'),
   U&'[\0020\00A0\1680\2000-\200A\202F\205F\3000]+',' ','g'),' ')
$$;

CREATE FUNCTION private.gi_valid_full_name(p_name text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE v_name text; word text; segment text; part text;
BEGIN
 v_name:=private.gi_normalize_full_name(p_name);
 IF v_name IS NULL OR char_length(v_name) NOT BETWEEN 5 AND 100
   OR array_length(string_to_array(v_name,' '),1)<2 THEN RETURN false; END IF;
 -- UTF-8 alpha preserves Lithuanian/other letters. NFC and explicit combining
 -- blocks match the browser grammar without depending on ASCII-only classes.
 FOREACH word IN ARRAY string_to_array(v_name,' ') LOOP
   FOREACH segment IN ARRAY string_to_array(word,'-') LOOP
     IF char_length(regexp_replace(translate(segment,$apos$'’ʼ$apos$,''),
       '[^[:alpha:]]','','g'))<2 THEN RETURN false; END IF;
     FOREACH part IN ARRAY regexp_split_to_array(segment,$apos$['’ʼ]$apos$) LOOP
       IF part !~ U&'^[[:alpha:]][[:alpha:]\0300-\036F\1AB0-\1AFF\1DC0-\1DFF\20D0-\20FF\FE20-\FE2F]*$'
         THEN RETURN false; END IF;
     END LOOP;
   END LOOP;
 END LOOP;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION private.gi_normalize_full_name(text),private.gi_valid_full_name(text)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.gi_my_profile_name() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_name text;
BEGIN
 IF auth.uid() IS NULL OR private.gi_access_session_ok() IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='GI profile access unavailable';
 END IF;
 SELECT private.gi_normalize_full_name(coalesce(n.full_name,p.display_name,'')) INTO v_name
 FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
 LEFT JOIN private.gi_receipt_full_names n ON n.owner_id=p.id
 WHERE p.id=auth.uid() AND p.registration_state='active' AND u.email_confirmed_at IS NOT NULL
   AND p.role IN ('pending','candidate','volunteer','coordinator','admin');
 IF NOT FOUND THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='GI profile access unavailable';
 END IF;
 RETURN jsonb_build_object('full_name',v_name,'needs_completion',NOT private.gi_valid_full_name(v_name));
END $$;
CREATE FUNCTION public.gi_my_profile_name() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$ SELECT private.gi_my_profile_name() $$;

CREATE FUNCTION private.gi_update_my_full_name(p_full_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_name text;
BEGIN
 IF auth.uid() IS NULL OR private.gi_access_session_ok() IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='GI profile access unavailable';
 END IF;
 -- The same profile lock as account suspension serializes access revocation.
 PERFORM 1 FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
 WHERE p.id=auth.uid() AND p.registration_state='active' AND u.email_confirmed_at IS NOT NULL
   AND p.role IN ('pending','candidate','volunteer','coordinator','admin') FOR UPDATE OF p;
 IF NOT FOUND OR private.gi_access_session_ok() IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='GI profile access unavailable';
 END IF;
 v_name:=private.gi_normalize_full_name(p_full_name);
 IF private.gi_valid_full_name(v_name) IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Įrašykite pilną vardą ir pavardę, ne inicialus.';
 END IF;
 UPDATE public.gi_profiles SET display_name=v_name
 WHERE id=auth.uid() AND display_name IS DISTINCT FROM v_name;
 INSERT INTO private.gi_receipt_full_names(owner_id,full_name) VALUES(auth.uid(),v_name)
 ON CONFLICT(owner_id) DO UPDATE SET full_name=excluded.full_name
 WHERE gi_receipt_full_names.full_name IS DISTINCT FROM excluded.full_name;
 RETURN jsonb_build_object('full_name',v_name,'needs_completion',false);
END $$;
CREATE FUNCTION public.gi_update_my_full_name(p_full_name text) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT private.gi_update_my_full_name(p_full_name) $$;

REVOKE ALL ON FUNCTION private.gi_my_profile_name(),public.gi_my_profile_name(),
 private.gi_update_my_full_name(text),public.gi_update_my_full_name(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.gi_my_profile_name(),public.gi_my_profile_name(),
 private.gi_update_my_full_name(text),public.gi_update_my_full_name(text) TO authenticated;

-- The Auth insertion trigger applies this rule to every new account, including
-- direct API registration. Self-reported name/intent can never set a role.
CREATE OR REPLACE FUNCTION public.gi_handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_name text;
BEGIN
 v_name:=private.gi_normalize_full_name(NEW.raw_user_meta_data->>'full_name');
 IF private.gi_valid_full_name(v_name) IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Įrašykite pilną vardą ir pavardę, ne inicialus.';
 END IF;
 INSERT INTO public.gi_profiles(id,display_name,role,membership_intent,preferred_activity,region_label)
 VALUES(NEW.id,v_name,'pending',
   CASE WHEN NEW.raw_user_meta_data->>'membership_intent' IN ('new_candidate','existing_volunteer')
     THEN NEW.raw_user_meta_data->>'membership_intent' ELSE 'unspecified' END,
   CASE WHEN NEW.raw_user_meta_data->>'preferred_activity' IN ('field','advocacy','gis','communications','other')
     THEN NEW.raw_user_meta_data->>'preferred_activity' ELSE 'other' END,
   nullif(left(btrim(coalesce(NEW.raw_user_meta_data->>'region_label','')),100),''))
 ON CONFLICT(id) DO NOTHING;
 INSERT INTO private.gi_receipt_full_names(owner_id,full_name) VALUES(NEW.id,v_name)
 ON CONFLICT(owner_id) DO NOTHING;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.gi_handle_new_user() FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
