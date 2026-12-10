export type MobileDetailSection = "note" | "overview" | "history" | "reminders" | "documents" | "more";

/** Соседние клиенты списка на момент открытия карточки (снимок порядка). */
export type ClientSiblingNav = {
  hasPrev: boolean;
  hasNext: boolean;
  goPrev: () => void;
  /** На последнем клиенте возвращает к списку с сообщением. */
  goNext: () => void;
};
