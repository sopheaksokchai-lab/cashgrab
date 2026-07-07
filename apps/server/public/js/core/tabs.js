import { state, TAB_ORDER } from "./state.js";
import { $, $$ } from "./dom.js";
let afterTabChange = () => {};
export function initTabs(callback) { afterTabChange = callback || afterTabChange; setTab(state.currentTab); }
export function setTab(tab) {
  state.currentTab = tab;
  $$(".tabbtn").forEach(button => button.classList.toggle("active", button.dataset.tab === tab));
  $$(".tabpane").forEach(pane => { const active = pane.dataset.pane === tab; pane.classList.toggle("active", active); if (active) pane.scrollTop = 0; });
  afterTabChange(tab);
}
export function cycleTab(reverse) {
  const index = TAB_ORDER.indexOf(state.currentTab);
  const next = TAB_ORDER[(index + (reverse ? -1 : 1) + TAB_ORDER.length) % TAB_ORDER.length];
  setTab(next);
}
