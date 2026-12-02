-- DRAFT ONLY. Not an applied migration and not part of automatic migration discovery.
-- Release executor: compare with current schema, create the next migration via CLI,
-- then run transactional RLS + authenticated Storage tests in isolation before rollout.
-- This adds one optional image per feedback report without changing feedback readers.
BEGIN;

ALTER TABLE public.gi_feedback ADD COLUMN attachment_path text;
ALTER TABLE public.gi_feedback ADD CONSTRAINT gi_feedback_attachment_path_shape CHECK (
  attachment_path IS NULL OR attachment_path=reporter_id::text||'/'||id::text||'/image'
);
CREATE UNIQUE INDEX gi_feedback_attachment_path_idx ON public.gi_feedback(attachment_path)
  WHERE attachment_path IS NOT NULL;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('gi-feedback-images','gi-feedback-images',false,5242880,
  ARRAY['image/jpeg','image/png','image/webp']);

CREATE FUNCTION private.gi_feedback_image_own_path(p_path text) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(
    (SELECT private.gi_access_session_ok())
    AND (SELECT private.gi_role()) IN ('candidate','volunteer','coordinator','admin')
    AND p_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/image$'
    AND split_part(p_path,'/',1)=(SELECT auth.uid())::text,false)
$$;

-- Privileged, tightly scoped existence check avoids INSERT feedback -> Storage
-- SELECT -> feedback SELECT recursion. It cannot inspect another owner's object.
CREATE FUNCTION private.gi_feedback_image_exists(p_path text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT private.gi_feedback_image_own_path(p_path) AND EXISTS(
    SELECT 1 FROM storage.objects o
    WHERE o.bucket_id='gi-feedback-images' AND o.name=p_path
      AND o.metadata->>'mimetype' IN ('image/jpeg','image/png','image/webp')
      AND CASE WHEN o.metadata->>'size' ~ '^[0-9]{1,8}$'
        THEN (o.metadata->>'size')::integer BETWEEN 1 AND 5242880 ELSE false END
  )
$$;

-- Invoker visibility reuses gi_feedback RLS, including the restrictive account
-- session gate. Reviewers gain no path to a report they cannot already read.
CREATE FUNCTION private.gi_feedback_image_read_allowed(p_path text) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce((SELECT private.gi_access_session_ok()) AND (
    private.gi_feedback_image_own_path(p_path)
    OR EXISTS(SELECT 1 FROM public.gi_feedback f WHERE f.attachment_path=p_path)
  ),false)
$$;

REVOKE ALL ON FUNCTION private.gi_feedback_image_own_path(text),
  private.gi_feedback_image_exists(text),private.gi_feedback_image_read_allowed(text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_feedback_image_own_path(text),
  private.gi_feedback_image_exists(text),private.gi_feedback_image_read_allowed(text)
  TO authenticated;

DROP POLICY gi_feedback_insert_own ON public.gi_feedback;
CREATE POLICY gi_feedback_insert_own ON public.gi_feedback FOR INSERT TO authenticated
WITH CHECK (
  reporter_id=(SELECT auth.uid())
  AND (SELECT private.gi_role()) IN ('candidate','volunteer','coordinator','admin')
  AND (attachment_path IS NULL OR private.gi_feedback_image_exists(attachment_path))
);

CREATE POLICY gi_feedback_image_upload ON storage.objects FOR INSERT TO authenticated
WITH CHECK(bucket_id='gi-feedback-images' AND private.gi_feedback_image_own_path(name));
CREATE POLICY gi_feedback_image_read ON storage.objects FOR SELECT TO authenticated
USING(bucket_id='gi-feedback-images' AND private.gi_feedback_image_read_allowed(name));

-- Restrictive guards keep unrelated permissive Storage policies from granting
-- access. Existing buckets are unaffected. Linked and unlinked images are immutable.
CREATE POLICY gi_feedback_image_insert_guard ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK(bucket_id<>'gi-feedback-images' OR private.gi_feedback_image_own_path(name));
CREATE POLICY gi_feedback_image_read_guard ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
USING(bucket_id<>'gi-feedback-images' OR private.gi_feedback_image_read_allowed(name));
CREATE POLICY gi_feedback_image_update_guard ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
USING(bucket_id<>'gi-feedback-images') WITH CHECK(bucket_id<>'gi-feedback-images');
CREATE POLICY gi_feedback_image_delete_guard ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
USING(bucket_id<>'gi-feedback-images');
CREATE POLICY gi_feedback_image_anon_guard ON storage.objects AS RESTRICTIVE FOR ALL TO anon
USING(bucket_id<>'gi-feedback-images') WITH CHECK(bucket_id<>'gi-feedback-images');

-- Existing INSERT/SELECT grants and feedback review grouping remain unchanged.
-- Do not remove stored images in a UI rollback: retain the bucket and nullable
-- column; rolling back the frontend restores text-only feedback safely.
COMMIT;
