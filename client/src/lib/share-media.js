// The project kit shows every visual; a flat link shows only project-wide,
// matching flat-type, and exact-flat visuals.
export function galleryForShare(media, unitId, units, project = {}, unitTypes = []) {
  const sources = [...media];
  if (project.cover_url && !sources.some((item) => item.url === project.cover_url)) {
    sources.unshift({ kind: 'image', url: project.cover_url, title: project.name || 'Project' });
  }
  for (const type of unitTypes) {
    if (type.floorplan_url && !sources.some((item) => item.url === type.floorplan_url)) {
      sources.push({
        kind: 'floorplan',
        url: type.floorplan_url,
        title: `${type.name} floor plan`,
        unit_type_id: type.id,
      });
    }
  }
  const visual = (item) => ['image', 'video', 'youtube', 'floorplan'].includes(item.kind);
  if (!unitId) return sources.filter(visual);
  const typeId = units.find((unit) => unit.id === unitId)?.unit_type_id;
  return sources.filter(
    (item) =>
      visual(item) &&
      ((!item.unit_id && !item.unit_type_id) ||
        item.unit_id === unitId ||
        (!item.unit_id && item.unit_type_id === typeId)),
  );
}
