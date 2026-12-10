/** One newest-first timeline of revisions and status events. */
export function jobHistoryTimeline(result) {
  const revisions = (result?.items || []).map((item) => ({ kind: "revision", at: Number(item.created) || 0, item }));
  const events = (result?.events || []).map((item) => ({ kind: "event", at: Number(item.created) || 0, item }));
  return [...revisions, ...events].sort((a, b) => b.at - a.at);
}
