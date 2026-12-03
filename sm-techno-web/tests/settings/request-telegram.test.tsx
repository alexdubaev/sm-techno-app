import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { RequestTelegramSettings } from '@/components/settings/telegram/request-telegram-settings';

const api = vi.hoisted(() => ({ request: vi.fn(), company: { id: 'supply-company', role: 'supplier' } }));
vi.mock('@/components/auth-provider', () => ({ useAuth: () => ({ company: api.company }) }));
vi.mock('@/lib/api', () => ({ requestJsonWithInit: api.request }));

it('lets the supplier opt in and cancel without exposing company settings', async () => {
  const user = userEvent.setup();
  api.company.role = 'supplier';
  api.request.mockImplementation((_path, options) => {
    if (options.method === 'POST') return Promise.resolve({ url: 'https://t.me/example_bot?start=test', expiresIn: 600 });
    return Promise.resolve({ configured: true, enabled: true, linked: false });
  });

  render(<RequestTelegramSettings />);
  await user.click(screen.getByText('Оповещения в Telegram'));
  await user.click(await screen.findByRole('button', { name: 'Подключить личный Telegram' }));
  const bot = await screen.findByRole('link', { name: 'Открыть бота в Telegram' });
  expect(bot).toHaveAttribute('href', 'https://t.me/example_bot?start=test');
  expect(screen.queryByRole('button', { name: /для компании/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Отключить личный Telegram' }));
  expect(await screen.findByRole('button', { name: 'Подключить личный Telegram' })).toBeVisible();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(api.request).toHaveBeenCalledWith(
    '/api/requests/telegram/link',
    { method: 'DELETE', headers: { 'X-Company-Id': 'supply-company' } },
    expect.any(String),
  );
});

it('shows unavailable server configuration to the administrator', async () => {
  api.company.role = 'admin';
  api.request.mockResolvedValue({ configured: false, enabled: false, linked: false });

  const user = userEvent.setup();
  render(<RequestTelegramSettings />);
  await user.click(screen.getByText('Оповещения в Telegram'));

  expect(await screen.findByText('Telegram ещё не настроен на сервере.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Включить для компании' })).toBeDisabled();
});
