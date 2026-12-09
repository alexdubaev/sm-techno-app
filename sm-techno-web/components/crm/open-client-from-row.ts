import type { MouseEvent } from "react";

/** Forward a click on row content to its keyboard-accessible company button. */
export function openClientFromRow(event: MouseEvent<HTMLElement>) {
  const target = event.target;
  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
  const row = target.closest("[data-crm-row-id], [data-mobile-crm-card-id]");
  if (!row) return;
  if (target.closest("a, button, select, input, textarea, label, details, [role='button'], [role='dialog']")) return;
  if (window.getSelection()?.toString()) return;
  const opener = row.querySelector<HTMLButtonElement>("button[data-open-client]");
  if (!opener || opener.disabled) return;
  opener.focus({ preventScroll: true });
  opener.click();
}
