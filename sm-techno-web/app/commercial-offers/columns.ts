import type { ResizableColumnConfig } from "@/components/resizable-table";

/** Ширины колонок журнала КП. Сумма не больше 966 px: столько остаётся таблице на экране 1280 с раскрытой боковой панелью, «Создано» и «Действия» видны без горизонтальной прокрутки. */
export const OFFERS_TABLE_COLUMNS: ResizableColumnConfig[] = [
  { key: "number", width: 92, minWidth: 84, maxWidth: 190 },
  { key: "request", width: 72, minWidth: 66, maxWidth: 170 },
  { key: "date", width: 68, minWidth: 64, maxWidth: 140 },
  { key: "client", width: 110, minWidth: 100, maxWidth: 520 },
  { key: "status", width: 150, minWidth: 150, maxWidth: 260 },
  { key: "next", width: 84, minWidth: 80, maxWidth: 240 },
  { key: "lines", width: 40, minWidth: 36, maxWidth: 120 },
  { key: "amount", width: 84, minWidth: 76, maxWidth: 180 },
  { key: "author", width: 76, minWidth: 70, maxWidth: 240 },
  { key: "created", width: 94, minWidth: 88, maxWidth: 180 },
  { key: "actions", width: 96, minWidth: 92, maxWidth: 280 },
];
