import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MobileSheet } from '@/components/crm/mobile/mobile-sheets';
import { requestUi } from '@/components/requests/request-api';

const source = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');

it('sheet header touches the sheet top: top padding sits inside the sticky header, not above it', () => {
  render(<MobileSheet title="Новый клиент" onClose={() => {}}><p>тело</p></MobileSheet>);
  const header = screen.getByText('Новый клиент').closest('.app-crm-sheet-header') as HTMLElement;
  expect(header.className).toMatch(/\bsticky\b/);
  expect(header.className).toMatch(/pt-\[max\(1rem,env\(safe-area-inset-top\)\)\]/);
  const content = header.parentElement as HTMLElement;
  expect(content.className).toMatch(/\bpt-0\b/);
  expect(content.className).not.toMatch(/safe-area-inset-top/);
});

it('request and allocation fields keep 16px text on narrow screens', () => {
  expect(requestUi.field).toMatch(/\btext-base\b.*\bmd:text-sm\b/);
  expect(source('components/crm/crm-allocation-actions.tsx')).toMatch(/const field = "[^"]*\btext-base md:text-sm\b/);
});

it('mobile client tabs stay on one scrollable row', () => {
  const detail = source('components/crm/mobile/mobile-client-detail.tsx');
  expect(detail).toMatch(/role="tablist"[\s\S]{0,200}flex-nowrap[^"]*overflow-x-auto/);
  // Шесть вкладок помещаются в 390 px без полосы прокрутки страницы; на уже экранах полоса прокручивается внутри себя.
  expect(detail).toMatch(/app-crm-tab[^`]*\bgrow\b[^`]*whitespace-nowrap[^`]*\bpx-1\.5\b[^`]*\btext-xs\b/);
});
