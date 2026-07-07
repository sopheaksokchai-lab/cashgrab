import { AVATAR_COLORS } from "./state.js";
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
export function esc(value) { return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c])); }
export function initials(name) { return String(name || "").split(/[-_ ]/).filter(Boolean).map(w => w[0].toUpperCase()).slice(0, 2).join(""); }
export function prettyName(name) { return String(name || "").split(/[-_]/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(" "); }
export function colorFor(name) { let hash = 0; for (const char of String(name || "")) hash += char.charCodeAt(0); return AVATAR_COLORS[hash % AVATAR_COLORS.length]; }
export function setHTML(id, html) { const el = document.getElementById(id); if (el) el.innerHTML = html; }
export function setText(id, text) { const el = document.getElementById(id); if (el) el.textContent = text; }
export function viewError(message) { return '<div class="view-error">' + esc(message) + '</div>'; }
export async function isolate(label, fn, onError) { try { return await fn(); } catch (error) { console.error('[Boardroom UI]', label, error); if (onError) onError(error); return null; } }
