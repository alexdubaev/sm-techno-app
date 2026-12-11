/** Русская форма числительного: [1 заявка, 2 заявки, 5 заявок]. */
export function plural(count: number, forms: readonly [string, string, string]) {
  const tail = Math.abs(count) % 100;
  const last = tail % 10;
  if (tail >= 11 && tail <= 14) return forms[2];
  if (last === 1) return forms[0];
  return last >= 2 && last <= 4 ? forms[1] : forms[2];
}

export const withCount = (count: number, forms: readonly [string, string, string]) => `${count} ${plural(count, forms)}`;
