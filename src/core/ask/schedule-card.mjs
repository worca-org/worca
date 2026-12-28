export function cardOwnedByTicket(block, ticket) {
  if (!block || !ticket || block.state !== 'scheduled') return false;
  if (block.runId === ticket.id) return true;
  return cardFollowsSeries(block, ticket);
}

export function cardFollowsSeries(block, ticket) {
  return !!(block && ticket && ticket.scheduleId && block.scheduleId === ticket.scheduleId);
}

export function cardFailsWithRun(block, runId) {
  if (!block) return false;
  if (block.state === 'tracked') return true;
  return block.state === 'started' && !!runId && block.runId === runId;
}

export function cardStateRefusal(block) {
  if (block.state !== 'scheduled') return `card is ${block.state}`;
  return block.scheduleId
    ? 'card is scheduled: it is a repeating schedule now. Open it in Schedules to run it now or manage it'
    : 'card is scheduled: it already waits as a scheduled run. Open it in Schedules to run it now, or cancel it there to start it by hand';
}

export function seriesCardTimePatch(block, schedule) {
  if (!block || !schedule || block.state !== 'scheduled' || block.scheduleId !== schedule.id) return null;
  const next = schedule.nextRunAt || null;
  if ((block.scheduledFor || null) === next) return null;
  return { scheduledFor: next };
}

export function followSeriesCard(ticket, { getSchedule, findCard, flipCard, log = () => {} }) {
  try {
    const s = ticket && ticket.scheduleId ? getSchedule(ticket.scheduleId) : null;
    const found = s && s.askThreadId && s.askCardId ? findCard(s.askThreadId, s.askCardId) : null;
    const patch = found ? seriesCardTimePatch(found.block, s) : null;
    if (patch) flipCard(s.askThreadId, s.askCardId, patch);
    return patch;
  } catch (err) {
    log(`[worca-ui] ask series card follow failed: ${err && err.message ? err.message : err}`);
    return null;
  }
}
