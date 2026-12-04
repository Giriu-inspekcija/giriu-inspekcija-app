const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const providerId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const routeKey = value => typeof value === 'string' && /^[a-z0-9_-]{1,64}$/.test(value);

// Rows come only from the private recovery connection. A client cannot supply
// these mappings or provider destinations. The existing secret map supplies
// credentials' approved templates; per-project overrides are stored privately.
export function resolveReceiptRoutes(templates, rows) {
  if (!(templates instanceof Map) || !Array.isArray(rows) || rows.length > 2000)
    throw Error('Invalid receipt route configuration');
  const resolved = new Map();
  for (const row of rows) {
    const template = templates.get(row?.templateRouteKey);
    if (!template || !routeKey(row.routeKey) || resolved.has(row.routeKey) ||
        !uuid(row.projectId) || !uuid(row.ownerId) ||
        typeof row.registryId !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,179}$/.test(row.registryId))
      throw Error('Invalid receipt route configuration');
    const override = row.rootId != null;
    if (override ? !providerId(row.rootId) || !(row.driveId === null || providerId(row.driveId))
        : row.projectId !== template.projectId || row.driveId != null)
      throw Error('Invalid receipt route destination');
    if (row.pendingSince != null && !Number.isFinite(Date.parse(row.pendingSince)))
      throw Error('Invalid receipt route schedule');
    resolved.set(row.routeKey, {routeKey:row.routeKey, projectId:row.projectId,
      ownerId:row.ownerId, registryId:row.registryId,
      driveId:override ? row.driveId : template.driveId,
      rootId:override ? row.rootId : template.rootId,
      scanAuthorized:true, pendingSince:row.pendingSince ?? null});
  }
  return resolved;
}
