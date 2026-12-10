/** Finds the opposite left/right bone name if the naming follows a left/right or .L/.R convention, else null. */
export function mirrorBoneName(name) {
  if (name.startsWith('left')) return `right${name.slice(4)}`;
  if (name.startsWith('right')) return `left${name.slice(5)}`;
  if (name.startsWith('Left')) return `Right${name.slice(4)}`;
  if (name.startsWith('Right')) return `Left${name.slice(5)}`;
  if (name.endsWith('.L')) return `${name.slice(0, -2)}.R`;
  if (name.endsWith('.R')) return `${name.slice(0, -2)}.L`;
  if (name.endsWith('_L')) return `${name.slice(0, -2)}_R`;
  if (name.endsWith('_R')) return `${name.slice(0, -2)}_L`;
  return null;
}
