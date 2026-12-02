import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dashboard } from '@/components/admin-dashboard/dashboard';
import { uiThemeAttribute } from '@/lib/ui-theme';
import { LEGACY_COMPANY_ID } from '@/lib/company-context';

const api = vi.hoisted(() => ({sales: vi.fn(), usage: vi.fn(), balance: vi.fn(), companySales: vi.fn(), managers: vi.fn(), admin: true, companyId: null as string | null, listeners:new Set<(reason:'data'|'session')=>void>()}));
vi.mock('@/components/auth-provider', () => ({useAuth: () => ({isAdmin:api.admin,user:{id:1},companyId:api.companyId})}));
vi.mock('@/lib/api', () => ({fetchAdminSales:api.sales,fetchAdminUsage:api.usage,fetchAdminBalance:api.balance,fetchCompanySales:api.companySales,fetchManagers:api.managers,fetchCachedManagers:api.managers,invalidateApiCache:(reason:'data'|'session'='session')=>api.listeners.forEach(listener=>listener(reason)),getApiCacheGeneration:()=>0,subscribeApiCacheInvalidation:(listener:(reason:'data'|'session')=>void)=>{api.listeners.add(listener);return ()=>{api.listeners.delete(listener);};}}));
vi.mock('recharts', () => ({Bar:()=>null,BarChart:()=>null,CartesianGrid:()=>null,ResponsiveContainer:()=>null,Tooltip:()=>null,XAxis:()=>null,YAxis:()=>null}));

beforeEach(() => {
  document.documentElement.setAttribute(uiThemeAttribute, 'classic');
  api.admin = true;
  api.companyId = null;
  api.companySales.mockResolvedValue({items:[],page:1,pages:1,total:0});
  api.managers.mockResolvedValue([]);
  api.sales.mockImplementation(async (kind:string, date:string) => ({period:{kind,anchorDate:date,start:date,end:date},totals:{salesTotal:0,count:0},series:[],managers:[],monthlyPlans:{month:date.slice(0,7),managers:[]},sources:{manualCount:0,onecCount:0,odataConnected:false}}));
  api.usage.mockRejectedValue(new Error('offline'));
  api.balance.mockResolvedValue({status:'available',checkedAt:'2026-11-01T00:00:00Z',isAvailable:true,balances:[{currency:'USD',totalBalance:'0',grantedBalance:'0',toppedUpBalance:'0'}]});
});
afterEach(() => { document.documentElement.removeAttribute(uiThemeAttribute); vi.useRealTimers(); });
it('keeps sales and zero balance visible when usage fails and switches period', async () => {
  render(<Dashboard />);
  expect(await screen.findByText(/За этот период продаж нет/)).toBeInTheDocument();
  expect(await screen.findByText('0 USD')).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить');
  await userEvent.click(screen.getByRole('button',{name:'Год'}));
  await waitFor(() => expect(api.sales).toHaveBeenLastCalledWith('year', expect.any(String)));
});
it('shows the same-scope snapshot immediately after returning to the overview', async () => {
  const first = render(<Dashboard />);
  expect(await screen.findByText(/За этот период продаж нет/)).toBeVisible();
  first.unmount();

  render(<Dashboard />);
  expect(screen.getByText(/За этот период продаж нет/)).toBeVisible();
});
it('keeps active sales visible after cache TTL when an unrelated control rerenders the page', async () => {
  vi.useFakeTimers({toFake:['Date']});
  render(<Dashboard />);
  expect(await screen.findByText(/За этот период продаж нет/)).toBeVisible();
  vi.setSystemTime(Date.now() + 6 * 60_000);

  await userEvent.click(screen.getByRole('button',{name:'Выбрать дату'}));

  expect(screen.getByText(/За этот период продаж нет/)).toBeVisible();
});
it('drops a warm overview snapshot when the refreshed request is forbidden', async () => {
  const first = render(<Dashboard />);
  expect(await screen.findByText(/За этот период продаж нет/)).toBeVisible();
  first.unmount();
  api.sales.mockRejectedValueOnce({status:403,message:'forbidden'});

  render(<Dashboard />);
  expect(screen.getByText(/За этот период продаж нет/)).toBeVisible();
  await waitFor(() => expect(screen.queryByText(/За этот период продаж нет/)).not.toBeInTheDocument());
  expect(screen.queryByText(/продаж за период/)).not.toBeInTheDocument();
});
it('does not load admin data for an ordinary user', () => {
  api.admin = false;
  render(<Dashboard />);
  expect(screen.getByText('Нет доступа')).toBeInTheDocument();
  expect(api.sales).not.toHaveBeenCalled();
  expect(api.usage).not.toHaveBeenCalled();
  expect(api.balance).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:'Загрузить выписку'})).not.toBeInTheDocument();
});
it('offers one company-wide bank entry point on the company overview', async () => {
  render(<Dashboard />);
  expect(await screen.findByRole('button',{name:'Загрузить выписку'})).toBeVisible();
  expect(screen.queryByRole('button',{name:'История выписок'})).not.toBeInTheDocument();
});
it.each([
  [LEGACY_COMPANY_ID, ''],
  ['sirnice-test', '&companyId=sirnice-test'],
])('uses company %s in dashboard links when needed', async (companyId, suffix) => {
  api.companyId = companyId;
  api.sales.mockImplementation(async (kind:string, date:string) => ({period:{kind,anchorDate:date,start:date,end:date},
    totals:{salesTotal:0,count:0},series:[],managers:[{id:31,name:'Тестовый менеджер',salesTotal:0,count:0,active:true,archived:false}],
    monthlyPlans:{month:'2026-09',managers:[]},sources:{manualCount:0,onecCount:0,odataConnected:false}}));
  render(<Dashboard />);
  expect(await screen.findByRole('link',{name:'Открыть кабинет: Тестовый менеджер'})).toHaveAttribute('href',`/manager?managerId=31&month=2026-09${suffix}`);
  expect(screen.getByRole('link',{name:'Мои продажи →'})).toHaveAttribute('href',suffix ? `/manager?companyId=${companyId}` : '/manager');
});
it('includes unallocated sales and identifies bank receipts separately from manual entry', async () => {
  api.sales.mockImplementation(async (kind:string, date:string) => ({period:{kind,anchorDate:date,start:date,end:date},totals:{salesTotal:90000,count:2,unallocatedSalesTotal:40000,unallocatedCount:1},series:[],managers:[],monthlyPlans:{month:date.slice(0,7),managers:[]},sources:{manualCount:1,onecCount:0,bankCount:1,odataConnected:false}}));
  render(<Dashboard />);
  expect(await screen.findByText(/Не распределено:/)).toHaveTextContent('400 ₽ · 1 оплат');
  expect(screen.getByText(/Ручной учёт:/)).toHaveTextContent('Ручной учёт: 1; банковские поступления: 1');
});
it('opens the selected sales chart in a dialog and closes it with Escape', async () => {
  api.sales.mockImplementation(async (kind:string, date:string) => ({period:{kind,anchorDate:date,start:date,end:date},totals:{salesTotal:123400,count:2},series:[{date,amount:123400,count:2}],managers:[],monthlyPlans:{month:date.slice(0,7),managers:[]},sources:{manualCount:2,onecCount:0,odataConnected:false}}));
  render(<Dashboard />);
  await screen.findByText(/2 продаж за период/);
  await userEvent.click(screen.getByRole('button',{name:'Развернуть график продаж'}));
  expect(await screen.findByRole('dialog')).toBeVisible();
  expect(screen.getByText('1 234 ₽')).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});
it('opens the plot itself and returns keyboard focus to its opening control', async () => {
  render(<Dashboard />);
  await screen.findByText(/За этот период продаж нет/);
  const plot = screen.getByRole('button', {name:'Открыть подробный график продаж'});
  await userEvent.click(plot);
  expect(await screen.findByRole('dialog')).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await waitFor(() => expect(plot).toHaveFocus());
});
it('selects a calendar date without changing the chosen period and preserves it after chart closure', async () => {
  render(<Dashboard />);
  await screen.findByText(/За этот период продаж нет/);
  await userEvent.click(screen.getByRole('button', {name:'Квартал'}));
  await userEvent.click(screen.getByRole('button', {name:'Выбрать дату'}));
  const dateInput = screen.getByLabelText('Дата отчёта');
  const {fireEvent} = await import('@testing-library/react');
  fireEvent.change(dateInput, {target:{value:'2026-09-09'}});
  await waitFor(() => expect(api.sales).toHaveBeenLastCalledWith('quarter','2026-09-09'));
  await userEvent.click(screen.getByRole('button', {name:'Развернуть график продаж'}));
  await userEvent.click(await screen.findByRole('button', {name:'Закрыть график'}));
  expect(screen.getByRole('button', {name:'Квартал'})).toHaveAttribute('aria-pressed','true');
  expect(api.sales).toHaveBeenLastCalledWith('quarter','2026-09-09');
});
