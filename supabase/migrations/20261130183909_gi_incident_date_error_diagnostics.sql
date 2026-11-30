CREATE OR REPLACE FUNCTION private.gi_incident_draft(p_id uuid, p_description text, p_category text, p_event_state text, p_lat numeric, p_lon numeric, p_observed timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF private.gi_role() NOT IN ('candidate','volunteer','coordinator','admin') THEN RAISE EXCEPTION 'Neturite prieigos registruoti įvykio. Prisijunkite iš naujo.'; END IF;
  IF p_id IS NULL THEN RAISE EXCEPTION 'Trūksta įvykio identifikatoriaus. Atnaujinkite programėlę.'; END IF;
  IF p_observed IS NULL THEN RAISE EXCEPTION 'Pasirinkite įvykio datą ir laiką.'; END IF;
  IF p_observed>now()+interval '10 minutes' THEN
    RAISE EXCEPTION 'Įvykio laikas yra ateityje (%). Dabar Vilniaus laiku: %. Patikslinkite įvykio laiką.', to_char(p_observed AT TIME ZONE 'Europe/Vilnius','YYYY-MM-DD HH24:MI'), to_char(now() AT TIME ZONE 'Europe/Vilnius','YYYY-MM-DD HH24:MI');
  END IF;
  INSERT INTO public.gi_incidents(id,reporter_id,description,category,event_state,latitude,longitude,observed_at)
    VALUES(p_id,auth.uid(),trim(p_description),p_category,p_event_state,p_lat,p_lon,p_observed)
    ON CONFLICT(id) DO UPDATE SET description=excluded.description,category=excluded.category,
      event_state=excluded.event_state,latitude=excluded.latitude,longitude=excluded.longitude,observed_at=excluded.observed_at,updated_at=now()
    WHERE gi_incidents.reporter_id=auth.uid() AND gi_incidents.status='draft';
  IF NOT FOUND THEN RAISE EXCEPTION 'Juodraštis jau pateiktas arba nepasiekiamas. Atnaujinkite sąrašą.'; END IF;
  RETURN p_id;
END $function$;
