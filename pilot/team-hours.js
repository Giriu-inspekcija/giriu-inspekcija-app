/* Staff-only weekly hours. Reads use the existing gi_work_logs/profile RLS. */
(() => {
  'use strict';
  const tr=(text,params={})=>(globalThis.giI18n||globalThis.window?.giI18n)?.t(text,params) ?? String(text).replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
  const PAGE_SIZE = 250;
  const MAX_ROWS = 10000;
  const STATUSES = ['approved', 'submitted', 'returned'];
  const ROLES = ['candidate', 'volunteer', 'coordinator', 'admin'];
  const localFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Vilnius', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const zero = () => ({approved: 0, submitted: 0, returned: 0});

  function civilDate(value = new Date()) {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const stamp = Date.parse(value + 'T12:00:00Z');
      if (Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value) return value;
      throw Error(tr('Neteisinga data.'));
    }
    const instant = new Date(value);
    if (!Number.isFinite(instant.getTime())) throw Error(tr('Neteisinga data.'));
    const parts = Object.fromEntries(localFormat.formatToParts(instant).map(part => [part.type, part.value]));
    return parts.year + '-' + parts.month + '-' + parts.day;
  }

  function addDays(value, days) {
    const date = new Date(civilDate(value) + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function weekRange(value = new Date()) {
    const date = civilDate(value);
    const weekday = new Date(date + 'T12:00:00Z').getUTCDay();
    const from = addDays(date, -((weekday + 6) % 7));
    return {from, to: addDays(from, 6)};
  }

  function duration(minutes) {
    const hours = Math.floor(minutes / 60), remainder = minutes % 60;
    return hours ? hours + tr(' val.') + (remainder ? ' ' + remainder + tr(' min.') : '') : remainder + tr(' min.');
  }

  function dateLabel(date) {
    if((globalThis.giI18n||globalThis.window?.giI18n)?.language()==='en')
      return new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Vilnius',day:'2-digit',month:'short',year:'numeric'}).format(new Date(civilDate(date)+'T12:00:00Z'));
    return civilDate(date).split('-').reverse().join('.');
  }

  function summary(rows, people, range) {
    const byPerson = new Map(), seen = new Set(), totals = zero();
    for (const person of people) {
      if (person.id && ROLES.includes(person.role)) byPerson.set(person.id, {
        id: person.id, name: person.display_name || tr('Vardas nenurodytas'), totals: zero(), rows: []
      });
    }
    for (const row of rows) {
      // Unexpected or duplicated data must not produce a plausible partial total.
      if (!row.id || seen.has(row.id) || !row.volunteer_id || !STATUSES.includes(row.review_status)
        || !Number.isSafeInteger(row.minutes) || row.minutes < 0 || !row.work_date
        || civilDate(row.work_date) !== row.work_date || row.work_date < range.from || row.work_date > range.to) {
        throw Error(tr('Nepavyko patikimai suskaičiuoti visų savaitės įrašų.'));
      }
      seen.add(row.id);
      const person = byPerson.get(row.volunteer_id) || {
        id: row.volunteer_id,
        name: (Array.isArray(row.worker) ? row.worker[0] : row.worker)?.display_name || tr('Vardas nenurodytas'),
        totals: zero(), rows: []
      };
      person.rows.push(row);
      person.totals[row.review_status] += row.minutes;
      totals[row.review_status] += row.minutes;
      byPerson.set(person.id, person);
    }
    const groups = [...byPerson.values()].sort((a, b) => a.name.localeCompare(b.name, 'lt') || a.id.localeCompare(b.id));
    for (const person of groups) person.rows.sort((a, b) => b.work_date.localeCompare(a.work_date) || a.id.localeCompare(b.id));
    return {groups, totals, count: rows.length};
  }

  function cancelled() {
    const error = Error(tr('Suvestinės užklausa nebeaktuali.'));
    error.name = 'AbortError';
    return error;
  }

  async function allPages(queryFor, isCurrent, maxRows = MAX_ROWS) {
    const rows = [];
    let after = null;
    for (;;) {
      if (!isCurrent()) throw cancelled();
      let query = queryFor().order('id').limit(PAGE_SIZE);
      if (after) query = query.gt('id', after);
      const response = await query;
      if (!isCurrent()) throw cancelled();
      if (response.error) throw response.error;
      if (!Array.isArray(response.data)) throw Error(tr('Negauti savaitės duomenys.'));
      const page = response.data;
      if (!page.length) return rows;
      for (const row of page) {
        if (typeof row.id !== 'string' || (after && row.id <= after)) {
          throw Error(tr('Nepavyko patikimai gauti visų įrašų.'));
        }
        after = row.id;
        rows.push(row);
      }
      if (rows.length > maxRows) throw Error(tr('Suvestinėje per daug įrašų. Kreipkitės į administratorių.'));
      if (page.length < PAGE_SIZE) return rows;
    }
  }

  async function loadWeek(client, range, isCurrent = () => true) {
    // Independent from the 70-row personal cache and pending review queue.
    const [rows, people, undated] = await Promise.all([
      allPages(() => client.from('gi_work_logs')
        .select('id,volunteer_id,work_date,minutes,note,activity_title,project_label,general_activity,review_status,review_note,worker:gi_profiles!volunteer_id(display_name),job:gi_tasks!task_id(title)')
        .gte('work_date', range.from).lte('work_date', range.to), isCurrent),
      allPages(() => client.from('gi_profiles').select('id,display_name,role').in('role', ROLES), isCurrent),
      client.from('gi_work_logs').select('id', {count: 'exact', head: true}).is('work_date', null)
    ]);
    if (!isCurrent()) throw cancelled();
    if (undated.error) throw undated.error;
    if (!Number.isSafeInteger(undated.count) || undated.count < 0) throw Error(tr('Nepavyko patikrinti įrašų be datos.'));
    return {...summary(rows, people, range), undatedCount: undated.count};
  }

  function renderGroups(data, query = '', expanded = new Set()) {
    const needle = query.trim().toLocaleLowerCase('lt');
    const groups = data.groups.filter(person => person.name.toLocaleLowerCase('lt').includes(needle));
    if (!groups.length) return tr('<p class="muted">Pagal paiešką žmonių nerasta.</p>');
    const labels = {approved: tr('Patvirtinta'), submitted: tr('Laukia patvirtinimo'), returned: tr('Grąžinta tikslinti')};
    return groups.map(person => '<details class="team-hours-person" data-hours-person="' + escape(person.id) + '"' + (expanded.has(person.id) ? ' open' : '') + '>'
      + '<summary><span class="team-hours-name">' + escape(person.name) + '</span><span class="team-hours-person-total">'
      + tr('Patvirtinta ') + duration(person.totals.approved)
      + (person.totals.submitted ? tr(' · Laukia ') + duration(person.totals.submitted) : '')
      + (person.totals.returned ? tr(' · Grąžinta ') + duration(person.totals.returned) : '') + '</span></summary>'
      + (person.rows.length ? '<ul class="team-hours-entries">' + person.rows.map(row => {
        const job = Array.isArray(row.job) ? row.job[0] : row.job;
        const title = row.activity_title || job?.title || tr('Savanorystės veikla');
        return '<li><div class="team-hours-entry-head"><time datetime="' + escape(row.work_date) + '">' + dateLabel(row.work_date) + '</time><b>' + duration(row.minutes) + '</b></div>'
          + '<div>' + escape(title) + '</div><div class="small muted">' + labels[row.review_status]
          + (row.general_activity ? tr(' · Bendra savanorystė') : row.project_label ? ' · ' + escape(row.project_label) : '') + '</div>'
          + (row.note ? '<p class="team-hours-note">' + escape(row.note) + '</p>' : '')
          + (row.review_note ? tr('<p class="small">Peržiūros pastaba: ') + escape(row.review_note) + '</p>' : '') + '</li>';
      }).join('') + '</ul>' : tr('<p class="muted">Šią savaitę laiko įrašų nėra.</p>')) + '</details>').join('');
  }

  function create({client, root, user, isStaff, now = () => new Date()}) {
    let actor = null, range = weekRange(now()), data = null, query = '', expanded = new Set();
    let generation = 0, busy = false, stale = true, error = '';
    const allowed = () => !!user()?.id && isStaff();
    const valid = (owner, token) => allowed() && user().id === owner && generation === token;

    function clear() {
      generation++;
      actor = null; data = null; query = ''; expanded = new Set(); error = ''; busy = false; stale = true;
      root.innerHTML = ''; root.hidden = true;
    }

    function rememberExpanded() {
      expanded = new Set([...root.querySelectorAll('details[data-hours-person][open]')].map(node => node.dataset.hoursPerson));
    }

    function render() {
      if (!allowed() || actor !== user().id) return clear();
      root.hidden = false;
      const current = weekRange(now()), total = data?.totals;
      root.innerHTML = tr('<div class="team-hours-heading"><h3>Savanorių valandos</h3>')
        + '<button type="button" class="outline" data-hours-action="refresh"' + (busy ? ' disabled' : '') + tr('>Atnaujinti</button></div>')
        + tr('<div class="team-hours-filters"><button type="button" class="outline" data-hours-action="previous" aria-label="Ankstesnė savaitė"') + (busy ? ' disabled' : '') + tr('>Ankstesnė</button>')
        + tr('<label class="field">Savaitė<input type="date" data-hours-date value="') + range.from + '" max="' + civilDate(now()) + '"' + (busy ? ' disabled' : '') + '></label>'
        + tr('<button type="button" class="outline" data-hours-action="next" aria-label="Kita savaitė"') + (busy || range.from >= current.from ? ' disabled' : '') + tr('>Kita</button>')
        + '<button type="button" class="outline" data-hours-action="today"' + (busy || range.from === current.from ? ' disabled' : '') + tr('>Ši savaitė</button></div>')
        + '<p class="small muted">' + dateLabel(range.from) + ' – ' + dateLabel(range.to) + tr(' · Pagal darbo datą</p>')
        + '<p role="status" aria-live="polite" class="team-hours-status">' + (busy ? tr('Gaunama visa savaitės suvestinė…') : error ? escape(error) : total ? tr('Patvirtinta: ') + duration(total.approved) + tr(' · Laukia patvirtinimo: ') + duration(total.submitted) + (total.returned ? tr(' · Grąžinta tikslinti: ') + duration(total.returned) : '') : '') + '</p>'
        + (!busy && error ? tr('<button type="button" class="outline" data-hours-action="refresh">Bandyti dar kartą</button>') : '')
        + (!busy && !error && data ? (data.undatedCount ? tr('<p class="small">Į savaitės sumas neįtraukta ') + data.undatedCount + tr(' ankstesnių įrašų be darbo datos.</p>') : '')
          + tr('<label class="field">Rasti žmogų<input type="search" data-hours-search value="') + escape(query) + tr('" placeholder="Vardas arba pavardė" maxlength="100"></label>')
          + '<div data-hours-list>' + renderGroups(data, query, expanded) + '</div>' : '');
    }

    async function refresh() {
      if (!allowed()) return clear();
      if (actor !== user().id) {
        clear(); actor = user().id; range = weekRange(now());
      }
      rememberExpanded();
      const owner = actor, token = ++generation;
      busy = true; error = ''; data = null; render();
      try {
        const result = await loadWeek(client, range, () => valid(owner, token));
        if (!valid(owner, token)) return;
        data = result; stale = false;
      } catch (failure) {
        if (!valid(owner, token) || failure?.name === 'AbortError') return;
        error = tr('Nepavyko gauti visos savaitės suvestinės. Bandykite dar kartą.');
        stale = true;
      } finally {
        if (valid(owner, token)) {busy = false; render();}
      }
    }

    function open() {
      if (!allowed()) return clear();
      if (busy && actor === user().id) {root.hidden = false; return;}
      if (actor !== user().id || stale) return refresh();
      render();
    }

    root.addEventListener('click', event => {
      const button = event.target.closest('[data-hours-action]');
      if (!button || !root.contains(button) || !allowed() || busy) return;
      const action = button.dataset.hoursAction;
      if (action === 'previous') range = weekRange(addDays(range.from, -7));
      else if (action === 'next' && range.from < weekRange(now()).from) range = weekRange(addDays(range.from, 7));
      else if (action === 'today') range = weekRange(now());
      else if (action !== 'refresh') return;
      void refresh();
    });
    root.addEventListener('change', event => {
      if (!event.target.matches('[data-hours-date]') || !allowed() || busy) return;
      try {
        const selected = civilDate(event.target.value);
        if (selected > civilDate(now())) throw Error(tr('Būsima savaitė.'));
        range = weekRange(selected); void refresh();
      } catch {render();}
    });
    root.addEventListener('input', event => {
      if (!event.target.matches('[data-hours-search]') || !allowed() || busy || !data) return;
      rememberExpanded(); query = event.target.value.slice(0, 100);
      root.querySelector('[data-hours-list]').innerHTML = renderGroups(data, query, expanded);
    });
    return {open, refresh, clear, invalidate() {
      stale = true;
      // An approval may finish while the previous weekly read is still pending.
      // That read cannot make the just-invalidated cache fresh again.
      if (busy) {generation++; busy = false;}
    }};
  }

  const api = {create, civilDate, weekRange, addDays, duration, summary, allPages, loadWeek, renderGroups};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.giTeamHours = api;
})();
