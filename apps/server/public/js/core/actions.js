export const ACTIONS = {};
export function registerActions(entries) { Object.assign(ACTIONS, entries); }
export function runAction(id, source) {
  const action = ACTIONS[id];
  if (!action) return;
  try { return action.run(source); }
  catch (error) { console.error('[Boardroom action failed]', id, error); alert('Action failed: ' + error.message); }
}
