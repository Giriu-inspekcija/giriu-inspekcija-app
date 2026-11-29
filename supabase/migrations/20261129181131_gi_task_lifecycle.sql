-- II.A.2 task lifecycle. CLI-generated migration; test on disposable Supabase before deployment.
-- Preserve task identity, existing logs, documents and history. No DELETE.
ALTER TABLE public.gi_tasks
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid,
  ADD COLUMN archive_reason text,
  ADD CONSTRAINT gi_tasks_archive_fields_check CHECK (
    (archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
    OR (archived_at IS NOT NULL AND archived_by IS NOT NULL
        AND char_length(btrim(coalesce(archive_reason,''))) BETWEEN 3 AND 1000)
  );
ALTER TABLE public.gi_tasks DROP CONSTRAINT gi_tasks_status_check;
ALTER TABLE public.gi_tasks ADD CONSTRAINT gi_tasks_status_check CHECK (
  status IN ('proposed','pool','assigned','accepted','in_progress','submitted','returned','approved','cancelled')
);
CREATE INDEX gi_tasks_active_page_idx ON public.gi_tasks(created_at DESC,id DESC)
  WHERE archived_at IS NULL AND status NOT IN ('approved','cancelled');
CREATE INDEX gi_tasks_archive_page_idx ON public.gi_tasks(created_at DESC,id DESC) WHERE archived_at IS NOT NULL;

CREATE TABLE private.gi_task_lifecycle_requests (
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  task_ids uuid[] NOT NULL,
  action text NOT NULL CHECK (action IN ('archive','restore','cancel')),
  reason text NOT NULL,
  changed_count integer NOT NULL CHECK (changed_count BETWEEN 0 AND 50),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE private.gi_task_lifecycle_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_task_lifecycle_requests FROM PUBLIC,anon,authenticated;

-- Legacy RPCs cannot mutate archived/cancelled tasks. The only exceptions
-- are narrow lifecycle transitions, with existing staff authority.
CREATE FUNCTION private.gi_guard_task_lifecycle()
RETURNS trigger LANGUAGE plpgsql SET search_path=''
AS $f$
DECLARE metadata_changed boolean;
BEGIN
  metadata_changed := ROW(NEW.archived_at,NEW.archived_by,NEW.archive_reason)
    IS DISTINCT FROM ROW(OLD.archived_at,OLD.archived_by,OLD.archive_reason);
  IF metadata_changed THEN
    IF auth.uid() IS NULL OR private.gi_role() NOT IN ('admin','coordinator') OR NOT OLD.is_demo
       OR (to_jsonb(NEW)-ARRAY['archived_at','archived_by','archive_reason','updated_at'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['archived_at','archived_by','archive_reason','updated_at'])
       OR NOT (
         (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL AND NEW.archived_by=auth.uid())
         OR (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL
             AND NEW.archived_by IS NULL AND NEW.archive_reason IS NULL)
       ) THEN
      RAISE EXCEPTION 'Netinkamas archyvo veiksmas.';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.archived_at IS NOT NULL OR OLD.status='cancelled' THEN
    RAISE EXCEPTION 'Užduotis archyvuota arba atšaukta. Vykdymo keisti negalima.';
  END IF;
  IF NEW.status='cancelled' THEN
    IF auth.uid() IS NULL OR private.gi_role() NOT IN ('admin','coordinator') OR NOT OLD.is_demo
       OR OLD.status='approved'
       OR (to_jsonb(NEW)-ARRAY['status','updated_at'])
         IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','updated_at']) THEN
      RAISE EXCEPTION 'Netinkamas užduoties atšaukimas.';
    END IF;
  END IF;
  RETURN NEW;
END
$f$;
REVOKE ALL ON FUNCTION private.gi_guard_task_lifecycle() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gi_guard_task_lifecycle BEFORE UPDATE ON public.gi_tasks
  FOR EACH ROW EXECUTE FUNCTION private.gi_guard_task_lifecycle();

-- Serialize new time/contribution writes with lifecycle changes. Existing time
-- reviews, project corrections and historical reads are deliberately untouched.
CREATE FUNCTION private.gi_guard_task_child_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $f$
DECLARE t public.gi_tasks%rowtype;
BEGIN
  IF NEW.task_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO t FROM public.gi_tasks WHERE id=NEW.task_id FOR UPDATE;
  IF NOT FOUND OR t.archived_at IS NOT NULL OR t.status='cancelled' THEN
    RAISE EXCEPTION 'Prie archyvuotos arba atšauktos užduoties naujų įrašų pridėti negalima.';
  END IF;
  RETURN NEW;
END
$f$;
REVOKE ALL ON FUNCTION private.gi_guard_task_child_insert() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gi_guard_task_time_insert BEFORE INSERT ON public.gi_work_logs
  FOR EACH ROW EXECUTE FUNCTION private.gi_guard_task_child_insert();
CREATE TRIGGER gi_guard_task_thread_insert BEFORE INSERT ON public.gi_thread_entries
  FOR EACH ROW EXECUTE FUNCTION private.gi_guard_task_child_insert();
-- Do not change historical evidence read policies; add only a restrictive
-- upload condition to the existing private bucket's policies.
CREATE POLICY gi_thread_task_lifecycle_upload ON storage.objects
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (
    bucket_id <> 'gi-thread-files' OR split_part(name,'/',2) <> 'task'
    OR EXISTS (SELECT 1 FROM public.gi_tasks t
      WHERE t.id::text=split_part(name,'/',3)
        AND t.archived_at IS NULL AND t.status<>'cancelled')
  );

CREATE FUNCTION private.gi_task_lifecycle(p_ids uuid[],p_action text,p_reason text,p_request uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $f$
DECLARE
  actor uuid:=auth.uid();
  ids uuid[];
  reason text:=btrim(coalesce(p_reason,''));
  previous private.gi_task_lifecycle_requests%rowtype;
  t public.gi_tasks%rowtype;
  changed integer:=0;
  seen integer:=0;
BEGIN
  IF actor IS NULL OR private.gi_role() NOT IN ('admin','coordinator') THEN
    RAISE EXCEPTION 'Reikalinga koordinatoriaus teisė.';
  END IF;
  IF p_request IS NULL OR p_action IS NULL OR p_action NOT IN ('archive','restore','cancel')
     OR p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 50
     OR array_position(p_ids,NULL) IS NOT NULL
     OR char_length(reason) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'Netinkami užduoties veiksmo duomenys.';
  END IF;
  SELECT array_agg(DISTINCT id ORDER BY id) INTO ids FROM unnest(p_ids) AS u(id);
  IF cardinality(ids)<>cardinality(p_ids) THEN RAISE EXCEPTION 'Pasirinktos pasikartojančios užduotys.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||p_request::text,0));
  SELECT * INTO previous FROM private.gi_task_lifecycle_requests r
    WHERE r.actor_id=actor AND r.request_id=p_request;
  IF FOUND THEN
    IF previous.task_ids IS DISTINCT FROM ids OR previous.action<>p_action OR previous.reason<>reason THEN
      RAISE EXCEPTION 'Pateikimo kodas jau panaudotas kitam veiksmui.';
    END IF;
    RETURN previous.changed_count;
  END IF;
  FOR t IN SELECT * FROM public.gi_tasks WHERE id=ANY(ids) AND is_demo ORDER BY id FOR UPDATE LOOP
    seen:=seen+1;
    IF p_action='archive' AND t.archived_at IS NULL THEN
      UPDATE public.gi_tasks SET archived_at=now(),archived_by=actor,archive_reason=reason,updated_at=now() WHERE id=t.id;
    ELSIF p_action='restore' AND t.archived_at IS NOT NULL THEN
      UPDATE public.gi_tasks SET archived_at=NULL,archived_by=NULL,archive_reason=NULL,updated_at=now() WHERE id=t.id;
    ELSIF p_action='cancel' AND t.status<>'cancelled' THEN
      IF t.archived_at IS NOT NULL OR t.status='approved' THEN
        RAISE EXCEPTION 'Archyvuotą užduotį pirmiausia atkurkite; patvirtinto darbo atšaukti negalima.';
      END IF;
      UPDATE public.gi_tasks SET status='cancelled',updated_at=now() WHERE id=t.id;
    ELSE CONTINUE;
    END IF;
    INSERT INTO public.gi_task_events(task_id,actor_id,action,note) VALUES(t.id,actor,p_action,reason);
    changed:=changed+1;
  END LOOP;
  IF seen<>cardinality(ids) THEN RAISE EXCEPTION 'Bent viena užduotis nepasiekiama; niekas nepakeista.'; END IF;
  INSERT INTO private.gi_task_lifecycle_requests(actor_id,request_id,task_ids,action,reason,changed_count)
    VALUES(actor,p_request,ids,p_action,reason,changed);
  RETURN changed;
END
$f$;
REVOKE ALL ON FUNCTION private.gi_task_lifecycle(uuid[],text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_task_lifecycle(uuid[],text,text,uuid) TO authenticated;
CREATE FUNCTION public.gi_task_lifecycle(p_ids uuid[],p_action text,p_reason text,p_request uuid)
RETURNS integer LANGUAGE sql SECURITY INVOKER SET search_path=''
AS $f$ SELECT private.gi_task_lifecycle(p_ids,p_action,p_reason,p_request) $f$;
REVOKE ALL ON FUNCTION public.gi_task_lifecycle(uuid[],text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gi_task_lifecycle(uuid[],text,text,uuid) TO authenticated;

-- Shared server filter preserves old "all" (non-archived, non-cancelled,
-- including completed); "active" is the new default UI.
CREATE FUNCTION private.gi_task_matches_view(t public.gi_tasks,p_filter text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $f$
 SELECT CASE
   WHEN p_filter='archived' THEN t.archived_at IS NOT NULL
   WHEN t.archived_at IS NOT NULL THEN false
   WHEN p_filter='cancelled' THEN t.status='cancelled'
   WHEN t.status='cancelled' THEN false
   WHEN p_filter='all' THEN true
   WHEN p_filter='active' THEN t.status<>'approved'
   WHEN p_filter='pool' THEN t.status IN ('pool','proposed')
   WHEN p_filter='assigned' THEN t.status IN ('assigned','accepted','in_progress','returned')
   WHEN p_filter='unassigned' THEN t.assigned_to IS NULL AND t.status<>'approved'
   ELSE t.status=p_filter END
$f$;
REVOKE ALL ON FUNCTION private.gi_task_matches_view(public.gi_tasks,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_task_matches_view(public.gi_tasks,text) TO authenticated;
CREATE OR REPLACE FUNCTION public.gi_list_tasks_page(
  p_before_created_at timestamptz DEFAULT NULL,p_before_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 51,p_filter text DEFAULT 'all')
RETURNS SETOF public.gi_tasks LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $f$
 SELECT t.* FROM public.gi_tasks t
 WHERE (p_before_created_at IS NULL OR (p_before_id IS NOT NULL AND (t.created_at,t.id)<(p_before_created_at,p_before_id)))
 AND private.gi_task_matches_view(t,p_filter)
 ORDER BY t.created_at DESC,t.id DESC LIMIT least(greatest(coalesce(p_limit,51),1),100)
$f$;
CREATE OR REPLACE FUNCTION public.gi_search_tasks_page(
  p_before_created_at timestamptz,p_before_id uuid,p_limit integer,p_filter text,
  p_search text,p_owner uuid,p_due_filter text)
RETURNS SETOF public.gi_tasks LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $f$
 SELECT t.* FROM public.gi_tasks t
 WHERE (p_before_created_at IS NULL OR (t.created_at,t.id)<(p_before_created_at,p_before_id))
 AND (p_owner IS NULL OR t.assigned_to=p_owner)
 AND (coalesce(p_search,'')='' OR strpos(lower(t.title||' '||t.details),lower(left(trim(p_search),100)))>0)
 AND private.gi_task_matches_view(t,p_filter)
 AND (p_due_filter='all' OR (p_due_filter='none' AND t.due_at IS NULL)
   OR (t.archived_at IS NULL AND t.status NOT IN ('approved','submitted','cancelled') AND
      ((p_due_filter='overdue' AND t.due_at<now()) OR (p_due_filter='week' AND t.due_at BETWEEN now() AND now()+interval '7 days'))))
 ORDER BY t.created_at DESC,t.id DESC LIMIT least(greatest(coalesce(p_limit,51),1),100)
$f$;
CREATE OR REPLACE FUNCTION public.gi_deadline_counts()
RETURNS TABLE(overdue bigint,upcoming bigint) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $f$
 SELECT count(*) FILTER (WHERE due_at<now()),count(*) FILTER (WHERE due_at BETWEEN now() AND now()+interval '7 days')
 FROM public.gi_tasks WHERE assigned_to=(SELECT auth.uid()) AND archived_at IS NULL
   AND status IN ('assigned','accepted','in_progress','returned')
$f$;
