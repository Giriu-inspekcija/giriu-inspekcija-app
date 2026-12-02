-- UNRUN acceptance fixture. Use ONLY a disposable local Supabase database after
-- applying the draft migration. This checks SQL authorization predicates, not
-- Storage HTTP upload/download/signature behavior. All fixtures roll back.
-- Runner must set gi.fixture_local_only='feedback-image-acceptance' explicitly.
BEGIN;
DO $$ BEGIN
  IF current_setting('gi.fixture_local_only',true) IS DISTINCT FROM 'feedback-image-acceptance'
    THEN RAISE EXCEPTION 'Isolated feedback image fixture opt-in is required'; END IF;
END $$;

INSERT INTO auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at,raw_user_meta_data)
VALUES
('f1111111-1111-4111-8111-111111111111','authenticated','authenticated','feedback-image-owner@example.invalid',now(),now(),now(),'{"full_name":"Fixture owner"}'),
('f2222222-2222-4222-8222-222222222222','authenticated','authenticated','feedback-image-other@example.invalid',now(),now(),now(),'{"full_name":"Fixture other"}'),
('f3333333-3333-4333-8333-333333333333','authenticated','authenticated','feedback-image-staff@example.invalid',now(),now(),now(),'{"full_name":"Fixture staff"}'),
('f4444444-4444-4444-8444-444444444444','authenticated','authenticated','feedback-image-pending@example.invalid',now(),now(),now(),'{"full_name":"Fixture pending"}');
UPDATE public.gi_profiles SET registration_state='active' WHERE id IN (
 'f1111111-1111-4111-8111-111111111111','f2222222-2222-4222-8222-222222222222',
 'f3333333-3333-4333-8333-333333333333','f4444444-4444-4444-8444-444444444444');
UPDATE public.gi_profiles SET role=CASE
 WHEN id='f3333333-3333-4333-8333-333333333333' THEN 'coordinator'
 WHEN id='f4444444-4444-4444-8444-444444444444' THEN 'pending'
 ELSE 'volunteer' END WHERE id IN (
 'f1111111-1111-4111-8111-111111111111','f2222222-2222-4222-8222-222222222222',
 'f3333333-3333-4333-8333-333333333333','f4444444-4444-4444-8444-444444444444');

-- Deliberately broad unrelated policy demonstrates that the restrictive bucket
-- guards continue to bound access. It exists only inside this rolled-back fixture.
CREATE POLICY gi_feedback_fixture_permissive ON storage.objects FOR ALL TO authenticated
USING(true) WITH CHECK(true);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claims','{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
INSERT INTO storage.objects(bucket_id,name,metadata) VALUES
('gi-feedback-images','f1111111-1111-4111-8111-111111111111/af111111-1111-4111-8111-111111111111/image','{"mimetype":"image/png","size":9}'),
('gi-feedback-images','f1111111-1111-4111-8111-111111111111/af222222-2222-4222-8222-222222222222/image','{"mimetype":"image/png","size":9}');
INSERT INTO public.gi_feedback(id,reporter_id,category,message,attachment_path) VALUES
('af111111-1111-4111-8111-111111111111','f1111111-1111-4111-8111-111111111111','klaida','Synthetic image fixture',
 'f1111111-1111-4111-8111-111111111111/af111111-1111-4111-8111-111111111111/image');
INSERT INTO public.gi_feedback(id,reporter_id,category,message) VALUES
('af333333-3333-4333-8333-333333333333','f1111111-1111-4111-8111-111111111111','pasiulymas','Synthetic text-only fixture');
DO $$ DECLARE affected integer; BEGIN
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id='gi-feedback-images'
      AND name LIKE 'f1111111-1111-4111-8111-111111111111/%')<>2
    THEN RAISE EXCEPTION 'Owner cannot read own linked and pending image'; END IF;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('gi-feedback-images',
      'f2222222-2222-4222-8222-222222222222/af444444-4444-4444-8444-444444444444/image','{"mimetype":"image/png","size":9}');
    RAISE EXCEPTION 'Cross-owner upload allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.gi_feedback(id,reporter_id,category,message,attachment_path) VALUES
      ('af444444-4444-4444-8444-444444444444','f1111111-1111-4111-8111-111111111111','klaida','Synthetic missing-image fixture',
       'f1111111-1111-4111-8111-111111111111/af444444-4444-4444-8444-444444444444/image');
    RAISE EXCEPTION 'Nonexistent image linked';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.gi_feedback(id,reporter_id,category,message,attachment_path) VALUES
      ('af555555-5555-4555-8555-555555555555','f1111111-1111-4111-8111-111111111111','klaida','Synthetic wrong-ID fixture',
       'f1111111-1111-4111-8111-111111111111/af222222-2222-4222-8222-222222222222/image');
    RAISE EXCEPTION 'Mismatched report/image ID accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  UPDATE storage.objects SET metadata='{"mimetype":"image/png","size":10}' WHERE bucket_id='gi-feedback-images'
    AND name='f1111111-1111-4111-8111-111111111111/af111111-1111-4111-8111-111111111111/image';
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>0 THEN RAISE EXCEPTION 'Image overwrite allowed'; END IF;
  -- Storage rejects direct SQL deletes before row policies run. Check the
  -- restrictive guard here. The HTTP fixture exercises owner and staff deletes
  -- through the Storage API and verifies the original bytes remain readable.
  IF NOT EXISTS (SELECT 1 FROM pg_policies
    WHERE schemaname='storage' AND tablename='objects'
      AND policyname='gi_feedback_image_delete_guard' AND permissive='RESTRICTIVE'
      AND cmd='DELETE' AND 'authenticated'=ANY(roles)
      AND qual='(bucket_id <> ''gi-feedback-images''::text)')
    THEN RAISE EXCEPTION 'Protected image deletion guard missing or changed'; END IF;
END $$;

SELECT set_config('request.jwt.claims','{"sub":"f2222222-2222-4222-8222-222222222222","role":"authenticated"}',true);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='gi-feedback-images'
      AND name LIKE 'f1111111-1111-4111-8111-111111111111/%')
    THEN RAISE EXCEPTION 'Other volunteer read image'; END IF;
  IF private.gi_feedback_image_read_allowed('f1111111-1111-4111-8111-111111111111/af111111-1111-4111-8111-111111111111/image')
    THEN RAISE EXCEPTION 'Other volunteer may sign image'; END IF;
END $$;

SELECT set_config('request.jwt.claims','{"sub":"f3333333-3333-4333-8333-333333333333","role":"authenticated"}',true);
DO $$ BEGIN
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id='gi-feedback-images'
      AND name LIKE 'f1111111-1111-4111-8111-111111111111/%')<>1
    THEN RAISE EXCEPTION 'Staff must see linked image only'; END IF;
  IF NOT private.gi_feedback_image_read_allowed('f1111111-1111-4111-8111-111111111111/af111111-1111-4111-8111-111111111111/image')
    THEN RAISE EXCEPTION 'Staff cannot sign visible report image'; END IF;
  IF private.gi_feedback_image_read_allowed('f1111111-1111-4111-8111-111111111111/af222222-2222-4222-8222-222222222222/image')
    THEN RAISE EXCEPTION 'Staff may sign unlinked image'; END IF;
END $$;

SELECT set_config('request.jwt.claims','{"sub":"f4444444-4444-4444-8444-444444444444","role":"authenticated"}',true);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='gi-feedback-images'
      AND name LIKE 'f1111111-1111-4111-8111-111111111111/%')
    THEN RAISE EXCEPTION 'Pending account read image'; END IF;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('gi-feedback-images',
      'f4444444-4444-4444-8444-444444444444/af444444-4444-4444-8444-444444444444/image','{"mimetype":"image/png","size":9}');
    RAISE EXCEPTION 'Pending account uploaded image';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

RESET ROLE;
INSERT INTO private.gi_access_controls(user_id,suspended,changed_by) VALUES
('f1111111-1111-4111-8111-111111111111',true,'f3333333-3333-4333-8333-333333333333');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"f1111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='gi-feedback-images'
      AND name LIKE 'f1111111-1111-4111-8111-111111111111/%')
    THEN RAISE EXCEPTION 'Suspended account read own image'; END IF;
  IF private.gi_feedback_image_read_allowed('f1111111-1111-4111-8111-111111111111/af111111-1111-4111-8111-111111111111/image')
    THEN RAISE EXCEPTION 'Suspended account may sign image'; END IF;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('gi-feedback-images',
      'f1111111-1111-4111-8111-111111111111/af444444-4444-4444-8444-444444444444/image','{"mimetype":"image/png","size":9}');
    RAISE EXCEPTION 'Suspended account uploaded image';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE private.gi_access_controls SET suspended=false WHERE user_id='f1111111-1111-4111-8111-111111111111';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF private.gi_feedback_image_read_allowed('f1111111-1111-4111-8111-111111111111/af111111-1111-4111-8111-111111111111/image')
    THEN RAISE EXCEPTION 'Stale session may sign after restoration'; END IF;
END $$;

RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{"role":"anon"}',true);
DO $$ BEGIN
  BEGIN
    IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='gi-feedback-images'
        AND name LIKE 'f1111111-1111-4111-8111-111111111111/%')
      THEN RAISE EXCEPTION 'Anonymous image access allowed'; END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
