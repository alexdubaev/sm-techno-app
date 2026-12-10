import type { ResizableColumnConfig } from "@/components/resizable-table";

/** Ширины колонок журнала КП. Сумма 1240 px: на экране 1280 влезают «Создано» и «Действия», статус не обрезается. */
export const OFFERS_TABLE_COLUMNS: ResizableColumnConfig[] = [
  { key: "number", width: 118, minWidth: 100, maxWidth: 190 },
  { key: "request", width: 90, minWidth: 84, maxWidth: 170 },
  { key: "date", width: 80, minWidth: 80, maxWidth: 140 },
  { key: "client", width: 150, minWidth: 150, maxWidth: 520 },
  { key: "status", width: 170, minWidth: 150, maxWidth: 260 },
  { key: "next", width: 120, minWidth: 100, maxWidth: 240 },
  { key: "lines", width: 56, minWidth: 52, maxWidth: 120 },
  { key: "amount", width: 110, minWidth: 96, maxWidth: 180 },
  { key: "author", width: 100, minWidth: 90, maxWidth: 240 },
  { key: "created", width: 112, minWidth: 104, maxWidth: 180 },
  { key: "actions", width: 130, minWidth: 124, maxWidth: 280 },
];
