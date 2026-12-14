import type {
  AppMeta,
  AppUser,
  ActionBucket,
  ActionQueue,
  CrmHomeSummary,
  CloseReason,
  FunnelMetricId,
  OfferAcceptanceState,
  OfferFunnel,
  CommercialOffer,
  OfferCallback,
  OfferCallbackAssignee,
  CommercialOfferDetails,
  CommercialOfferDraftLine,
  Contract,
  Counterparty,
  CrmAssignment,
  CrmAuditAction,
  CrmContact,
  CrmClientNote,
  CrmEvent,
  CrmImportPreview,
  CrmImportResult,
  CrmLinkCandidate,
  CrmPrimaryArchiveResponse,
  CrmPrimaryListResponse,
  CrmPrimaryRowPreference,
  CrmReminder,
  CrmClient,
  CrmRowPreference,
  CrmSyncConflict,
  CrmTab,
  CrmWorkspaceClient,
  GeneratedDocument,
  OrderDetails,
  OrderHistoryItem,
  Organization,
  PasswordRevealResponse,
  StockCatalogResponse,
  StockSortOrder,
  StockItem,
  SystemSettings,
  Warehouse,
} from "@/lib/types";
import { loadAuthTokenFromStorage } from "@/lib/storage";
import { getActiveCompanyId, type CompanyAccess } from "@/lib/company-context";


export class ApiRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number, readonly detail?: unknown) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
  }
}

export const COMPANY_ACCESS_LOST_EVENT = "sm-techno-company-access-lost";

const transientResponseStatuses = new Set([502, 503, 504]);
const retryDelaysMs = [500, 1500];
const REQUEST_TIMEOUT_MS = 15_000;
const CRM_SYNC_TIMEOUT_MS = 90_000;

type FetchRetryOptions = {
  retryTransient?: boolean;
  timeoutMs?: number;
};

function waitForRetry(delayMs: number) {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, delayMs);
  });
}

function companyHeaderFor(path: string) {
  const [pathname, query] = path.split('?', 2);
  if (!pathname.startsWith('/api/') || /^\/api\/(auth|companies)(\/|$)/.test(pathname)
      || new URLSearchParams(query).has('companyId')) return null;
  return getActiveCompanyId();
}

function scopeRequest(path: string, init?: RequestInit): RequestInit {
  const companyId = companyHeaderFor(path);
  if (!companyId) return init ?? {};
  const headers = new Headers(init?.headers);
  if (!headers.has('X-Company-Id')) headers.set('X-Company-Id', companyId);
  return { ...init, headers };
}

function fetchApi(path: string, init: RequestInit) {
  return fetch(path, scopeRequest(path, init));
}

async function fetchWithRetry(
  input: string,
  init?: RequestInit,
  { retryTransient = false, timeoutMs = REQUEST_TIMEOUT_MS }: FetchRetryOptions = {},
): Promise<Response> {
  const requestGeneration = cacheGeneration;
  const scopedInit = scopeRequest(input, init);
  const isSafeGet = (init?.method ?? "GET").toUpperCase() === "GET";
  const maxAttempts = retryTransient && isSafeGet ? retryDelaysMs.length + 1 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const timeoutController = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, timeoutMs);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, timeoutController.signal])
      : timeoutController.signal;

    try {
      const response = await fetch(input, { ...scopedInit, signal });
      if (
        retryTransient &&
        transientResponseStatuses.has(response.status) &&
        attempt < maxAttempts - 1
      ) {
        await waitForRetry(retryDelaysMs[attempt]);
        continue;
      }

      const context: ResponseContext = { generation: requestGeneration };
      if (response.status === 403) {
        const headers = new Headers(scopedInit.headers);
        const [pathname, query] = input.split("?", 2);
        context.companyId = new URLSearchParams(query).get("companyId")
          ?? headers.get("X-Company-Id")
          ?? /^\/api\/companies\/([^/]+)\//.exec(pathname)?.[1];
        context.authorization = headers.get("Authorization");
      }
      responseContexts.set(response, context);
      if (!isSafeGet && response.ok && !["HEAD", "OPTIONS"].includes((init?.method ?? "").toUpperCase())) {
        invalidateApiCache('data', input);
      }
      return response;
    } catch (error: unknown) {
      if (timedOut) {
        throw new ApiRequestError("Время ожидания ответа сервера истекло. Повторите попытку.", 0);
      }

      if (attempt >= maxAttempts - 1 || (error instanceof Error && error.name === "AbortError")) {
        throw error;
      }

      await waitForRetry(retryDelaysMs[attempt]);
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  throw new Error("Сетевой запрос не выполнен.");
}

const GET_CACHE_TTL_MS = 30_000;

type GetCacheEntry = {
  expiresAt: number;
  data: unknown;
};

// Клиентский кэш GET-запросов: повторные переходы между разделами не
// перезакачивают одни и те же списки. Любая мутация и ответ 401 сбрасывают
// кэш целиком. Существует только в браузере, на сервере кэширование выключено.
const getCache = new Map<string, GetCacheEntry>();
const inflightGetRequests = new Map<string, Promise<unknown>>();
type ResponseContext = { generation: number; companyId?: string; authorization?: string | null };
const responseContexts = new WeakMap<Response, ResponseContext>();
let cacheGeneration = 0;
type ApiCacheInvalidationListener = (reason: 'data' | 'session') => void;
const apiCacheInvalidationListeners = new Set<ApiCacheInvalidationListener>();

export function getApiCacheGeneration() {
  return cacheGeneration;
}

export function subscribeApiCacheInvalidation(listener: ApiCacheInvalidationListener) {
  apiCacheInvalidationListeners.add(listener);
  return () => { apiCacheInvalidationListeners.delete(listener); };
}

// Семейства путей для точечного сброса: запись в одном семействе не трогает кэш остальных.
// extra: запись в семействе меняет и чужие данные (КП меняют очередь действий CRM и блок КП в заявке).
const CACHE_FAMILIES: { prefixes: string[]; extra?: string[] }[] = [
  { prefixes: ['/api/crm', '/api/clients'] },
  { prefixes: ['/api/commercial-offers'], extra: ['/api/crm', '/api/clients', '/api/requests'] },
  { prefixes: ['/api/requests'] },
  { prefixes: ['/api/supply'] },
];

function pathnameOf(path: string) {
  return path.split(/[?#]/, 1)[0];
}

function matchesPrefix(pathname: string, prefix: string) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function cacheKeyPathname(key: string) {
  return pathnameOf(key.slice(key.indexOf(':') + 1));
}

// path: путь выполненной записи. Без него (или для путей вне семейств) сбрасывается весь кэш.
export function invalidateApiCache(reason: 'data' | 'session' = 'session', path?: string) {
  cacheGeneration += 1;
  const pathname = path === undefined || reason === 'session' ? undefined : pathnameOf(path);
  const family = pathname === undefined
    ? undefined
    : CACHE_FAMILIES.find(({ prefixes }) => prefixes.some((prefix) => matchesPrefix(pathname, prefix)));
  if (!family) {
    getCache.clear();
    inflightGetRequests.clear();
  } else {
    const dropped = [...family.prefixes, ...(family.extra ?? [])];
    const inFamily = (key: string) => dropped.some((prefix) => matchesPrefix(cacheKeyPathname(key), prefix));
    for (const key of getCache.keys()) if (inFamily(key)) getCache.delete(key);
    for (const key of inflightGetRequests.keys()) if (inFamily(key)) inflightGetRequests.delete(key);
  }
  for (const listener of apiCacheInvalidationListeners) listener(reason);
}

// SIRNICE кэшируется как СМ ТЕХНО, кроме назначений и распределения клиентов: их свежесть важнее скорости.
const UNCACHED_PATH = /^\/api\/(auth|crm\/(queue|allocation|distribution))(\/|$)|^\/api\/crm\/clients\/[^/]+\/(allocation|distribution)(\/|$)/;

export function canCacheGet(path: string) {
  return typeof window !== "undefined" && !UNCACHED_PATH.test(pathnameOf(path));
}

function readGetCache<T>(url: string): T | undefined {
  const entry = getCache.get(url);
  if (!entry) {
    return undefined;
  }

  if (entry.expiresAt <= Date.now()) {
    getCache.delete(url);
    return undefined;
  }

  return entry.data as T;
}

function createHeaders(existing?: HeadersInit) {
  const headers = new Headers(existing);
  const token = loadAuthTokenFromStorage();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return headers;
}

type LocalItemPayload = {
  sku: string;
  name: string;
  printName: string;
  categoryName: string;
  groupName: string;
  price: number;
  priceWarehouseId?: number;
  quantity?: number;
  warehouses?: Array<{
    warehouseId?: number | null;
    warehouseName: string;
    quantity: number;
    price?: number;
    rack?: string;
    cell?: string;
  }>;
};

export type SendOrderPayload = {
  onecUsername?: string;
  onecPassword?: string;
  counterpartyId: number;
  contractId: number | null;
  organizationKey: string;
  orderDate: string;
  comment: string;
  draftLines: Array<{
    itemId: number;
    warehouseId: number;
    quantity: number;
    price: number;
  }>;
};

export type LoginPayload = {
  username: string;
  password: string;
};

export type LoginResponse = {
  token: string;
  user: AppUser;
};

export type AppUserPayload = {
  username: string;
  password: string;
  appPassword: string;
  fullName: string;
  role: AppUser["role"];
  onecUsername: string;
  onecPassword: string;
  managerCompanyAccess?: Record<string, boolean>;
};

export type AppUserUpdatePayload = {
  fullName: string;
  appPassword?: string;
  role?: AppUser["role"];
  isActive: boolean;
  onecUsername: string;
  onecPassword?: string;
  managerCompanyAccess?: Record<string, boolean>;
  managerCompanyUsername?: string;
};

export type CreateClientPayload = {
  legalType: "legal_entity" | "individual_entrepreneur";
  documentName: string;
  fullName: string;
  inn: string;
  kpp: string;
  isBuyer: boolean;
  isSupplier: boolean;
  isInactive: boolean;
  bankNameOrBik: string;
  bankName?: string;
  bankBik?: string;
  bankAccount: string;
  correspondentAccount?: string;
  contactPerson?: string;
  email?: string;
  emailNote?: string;
  phone?: string;
  phoneNote?: string;
  legalAddress?: string;
  actualAddress?: string;
  ogrn?: string;
  signerPosition?: string;
  signerName?: string;
  signerBasis?: string;
  notes?: string;
};

export type ClientSyncResult = {
  status: "local" | "synced" | "sync_error";
  message: string;
  onecRefKey?: string;
};

export type CreateClientResponse = {
  client: CrmClient;
  sync: ClientSyncResult;
};

export type CrmCreateClientPayload = {
  documentName: string;
  fullName?: string;
  inn?: string;
  kpp?: string;
  city?: string;
  website?: string;
  email?: string;
  phone?: string;
  telegram?: string;
  maxLink?: string;
  notes?: string;
  contactPerson?: string;
  legalType?: "legal_entity" | "individual_entrepreneur";
};

export type CrmClientsQuery = {
  ownerId?: number;
  tabId?: number;
  primaryOnly?: boolean;
};

type CrmImportPayload = {
  file: File;
  ownerId?: number;
  targetTabId?: number | null;
  newTabName?: string | null;
  includeExistingClients?: boolean;
};

export type ResolveCrmSyncConflictPayload = {
  choice: "local" | "remote";
  expectedUpdatedAt: string;
};

export type CreateCommercialOfferPayload = {
  clientSource: "onec" | "local" | "manual";
  clientId?: number | null;
  clientName: string;
  notes?: string;
  lines: CommercialOfferDraftLine[];
  /** КП из заявки: оба поля идут вместе, ключ стабилен на всё время формы. */
  requestId?: number;
  operationKey?: string;
  supplyAnswerId?: number;
  supplySnapshotKey?: string;
};

export type CreateDocumentPayload = {
  documentType: "contract" | "specification";
  number: string;
  documentDate: string;
  clientSource: "onec" | "local";
  clientId: number;
  commercialOfferId?: number | null;
  correspondentAccount?: string;
  signerPosition?: string;
  notes?: string;
};

async function parseJsonResponse<T>(response: Response, fallbackMessage: string): Promise<T> {
  if (!response.ok) {
    let message = fallbackMessage;
    let detail: unknown;

    try {
      const data = (await response.json()) as { detail?: string | { message?: string } };
      detail = data.detail;
      if (typeof data.detail === "string" && data.detail.trim()) {
        message = data.detail.trim();
      } else if (data.detail && typeof data.detail === "object" && typeof data.detail.message === "string") {
        message = data.detail.message;
      }
    } catch {
      // Keep fallback if the response body is not JSON.
    }

    const responseContext = responseContexts.get(response);
    const responseGeneration = responseContext?.generation ?? cacheGeneration;
    if (
      response.status === 401
      && responseGeneration === cacheGeneration
      && typeof window !== "undefined"
    ) {
      invalidateApiCache('session');
      window.dispatchEvent(new CustomEvent("sm-techno-auth-expired"));
    }

    if (
      response.status === 403
      && detail === "Компания недоступна."
      && responseContext?.companyId
      && responseGeneration === cacheGeneration
      && responseContext.authorization === `Bearer ${loadAuthTokenFromStorage()}`
      && typeof window !== "undefined"
    ) {
      window.dispatchEvent(new CustomEvent(COMPANY_ACCESS_LOST_EVENT, { detail: responseContext.companyId }));
    }

    throw new ApiRequestError(message, response.status, detail);
  }

  return (await response.json()) as T;
}

type GetRequestOptions = { bypassCache?: boolean; cacheResponse?: boolean };

async function requestJson<T>(path: string, { bypassCache = false, cacheResponse = false }: GetRequestOptions = {}): Promise<T> {
  const url = buildApiUrl(path);
  const cacheKey = `${companyHeaderFor(url) ?? ''}:${url}`;
  const requestGeneration = cacheGeneration;

  if (!bypassCache && canCacheGet(path)) {
    const cached = readGetCache<T>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const inflight = inflightGetRequests.get(cacheKey) as Promise<T> | undefined;
    if (inflight) {
      return inflight;
    }

    const request: Promise<T> = (async () => {
      const response = await fetchWithRetry(
        url,
        { cache: "no-store", headers: createHeaders() },
        { retryTransient: true },
      );
      const data = await parseJsonResponse<T>(response, `Ошибка API ${response.status}`);
      if (requestGeneration === cacheGeneration) {
        getCache.set(cacheKey, { expiresAt: Date.now() + GET_CACHE_TTL_MS, data });
      }
      return data;
    })().finally(() => {
      if (inflightGetRequests.get(cacheKey) === request) {
        inflightGetRequests.delete(cacheKey);
      }
    });

    inflightGetRequests.set(cacheKey, request);
    return request;
  }

  const response = await fetchWithRetry(
    url,
    { cache: "no-store", headers: createHeaders() },
    { retryTransient: true },
  );

  const data = await parseJsonResponse<T>(response, `Ошибка API ${response.status}`);
  if (cacheResponse && canCacheGet(path) && requestGeneration === cacheGeneration) {
    getCache.set(cacheKey, { expiresAt: Date.now() + GET_CACHE_TTL_MS, data });
  }
  return data;
}

export async function requestJsonWithInit<T>(
  path: string,
  init: RequestInit,
  fallbackMessage: string,
  options?: FetchRetryOptions,
): Promise<T> {
  const response = await fetchWithRetry(buildApiUrl(path), {
    cache: "no-store",
    ...init,
    headers: createHeaders(init.headers),
  }, options);

  const data = await parseJsonResponse<T>(response, fallbackMessage);

  return data;
}

export function buildApiUrl(path: string) {
  // The browser always calls the same origin: in local development the Next
  // proxy route (app/api/[...path]/route.ts, BACKEND_API_BASE_URL) forwards
  // /api/* to the backend, and in production the reverse proxy routes /api/*
  // to the backend container.
  return path;
}

export function fetchCompanyAccess() {
  return requestJson<CompanyAccess>("/api/companies", { bypassCache: true });
}

function buildClientPriceFilename() {
  const now = new Date();
  const day = String(now.getDate()).padStart(2, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const year = String(now.getFullYear());
  return `cmteh_stock_${day}.${month}.${year}.xlsx`;
}

function parseDownloadFilename(contentDisposition: string | null, fallbackFilename: string) {
  if (!contentDisposition) {
    return fallbackFilename;
  }

  const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }

  const plainMatch = contentDisposition.match(/filename="?([^";]+)"?/i);
  if (plainMatch?.[1]) {
    return plainMatch[1];
  }

  return fallbackFilename;
}

export async function downloadApiFile(
  path: string, fallbackMessage: string, fallbackFilename: string,
  init?: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS,
) {
  const response = await fetchWithRetry(buildApiUrl(path), {
    ...init,
    cache: "no-store",
    headers: createHeaders(init?.headers),
  }, { retryTransient: true, timeoutMs });

  if (!response.ok) {
    await parseJsonResponse<never>(response, fallbackMessage);
  }

  const blob = await response.blob();
  const filename = parseDownloadFilename(
    response.headers.get("Content-Disposition"),
    fallbackFilename,
  );
  const objectUrl = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(objectUrl);
}

export async function loginAppUser(payload: LoginPayload): Promise<LoginResponse> {
  return requestJsonWithInit<LoginResponse>(
    "/api/auth/login",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось выполнить вход.",
    { retryTransient: true },
  );
}

export async function fetchCurrentUser(): Promise<AppUser> {
  const response = await requestJson<{ user: AppUser }>("/api/auth/me");
  return response.user;
}

export async function logoutAppUser(): Promise<{ ok: boolean }> {
  return requestJsonWithInit<{ ok: boolean }>(
    "/api/auth/logout",
    {
      method: "POST",
    },
    "Не удалось завершить сессию.",
  );
}

export async function fetchMeta(): Promise<AppMeta> {
  return requestJson<AppMeta>("/api/meta");
}

export async function fetchStockCatalog(params: {
  search: string;
  category: string;
  warehouseId?: number | null;
  onlyInStock: boolean;
  page: number;
  pageSize: number;
  sortOrder?: StockSortOrder;
}): Promise<StockCatalogResponse> {
  const query = new URLSearchParams();

  if (params.search.trim()) query.set("search", params.search.trim());
  if (params.category.trim()) query.set("category", params.category.trim());
  if (params.warehouseId) query.set("warehouse_id", String(params.warehouseId));
  if (params.onlyInStock) query.set("only_in_stock", "true");

  query.set("page", String(params.page));
  query.set("page_size", String(params.pageSize));
  query.set("sort_order", params.sortOrder ?? "newest");

  return requestJson<StockCatalogResponse>(`/api/stock/catalog?${query.toString()}`);
}

export async function downloadClientPriceFile(params: {
  search: string;
  category: string;
  warehouseId?: number | null;
  onlyInStock: boolean;
}): Promise<void> {
  const query = new URLSearchParams();

  if (params.search.trim()) query.set("search", params.search.trim());
  if (params.category.trim()) query.set("category", params.category.trim());
  if (params.warehouseId) query.set("warehouse_id", String(params.warehouseId));
  if (params.onlyInStock) query.set("only_in_stock", "true");

  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  await downloadApiFile(
    `/api/price/client-export${suffix}`,
    "Не удалось выгрузить прайс для клиента.",
    buildClientPriceFilename(),
  );
}

export async function downloadPriceTemplateFile(): Promise<void> {
  await downloadApiFile(
    "/api/price/template",
    "Не удалось скачать шаблон прайса.",
    "stock_template.xlsx",
  );
}

export async function downloadStockSnapshotFile(): Promise<void> {
  await downloadApiFile(
    "/api/price/snapshot",
    "Не удалось выгрузить текущий срез.",
    "stock_snapshot.xlsx",
  );
}

export async function fetchStockItem(itemId: number): Promise<StockItem | null> {
  const result = await requestJson<{ item: StockItem | null }>(`/api/stock/items/${itemId}`);
  return result.item;
}

export async function addItemStock(
  itemId: number,
  payload: { warehouseId: number; quantity: number; comment?: string },
): Promise<StockItem> {
  const result = await requestJsonWithInit<{ item: StockItem }>(
    `/api/stock/items/${itemId}/add-stock`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось добавить остаток.",
  );
  return result.item;
}

export async function moveItemStock(
  itemId: number,
  payload: { fromWarehouseId: number; toWarehouseId: number; quantity: number; comment?: string },
): Promise<StockItem> {
  const result = await requestJsonWithInit<{ item: StockItem }>(
    `/api/stock/items/${itemId}/move-stock`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось переместить остаток.",
  );
  return result.item;
}

export async function writeoffItemStock(
  itemId: number,
  payload: { warehouseId: number; quantity: number; comment?: string },
): Promise<StockItem> {
  const result = await requestJsonWithInit<{ item: StockItem }>(
    `/api/stock/items/${itemId}/writeoff-stock`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось списать остаток.",
  );
  return result.item;
}

export async function fetchSystemSettings(): Promise<SystemSettings> {
  return requestJson<SystemSettings>("/api/settings/system");
}

export async function saveSystemSettings(payload: Partial<SystemSettings>): Promise<{ ok: boolean }> {
  return requestJsonWithInit<{ ok: boolean }>(
    "/api/settings/system",
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось сохранить настройки.",
  );
}

function accountHeaders(companyId?: string): Record<string, string> {
  return companyId ? { "X-Company-Id": companyId } : {};
}

export async function fetchUsers(companyId?: string): Promise<AppUser[]> {
  const result = companyId
    ? await requestJsonWithInit<{ items: AppUser[] }>("/api/users", {
        method: "GET", headers: accountHeaders(companyId),
      }, "Не удалось загрузить пользователей.")
    : await requestJson<{ items: AppUser[] }>("/api/users");
  return result.items;
}

export async function createAppUser(payload: AppUserPayload, companyId?: string): Promise<AppUser> {
  const result = await requestJsonWithInit<{ user: AppUser }>(
    "/api/users",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...accountHeaders(companyId),
      },
      body: JSON.stringify(payload),
    },
    "Не удалось создать пользователя.",
  );
  return result.user;
}

export async function updateAppUser(userId: number, payload: AppUserUpdatePayload, companyId?: string): Promise<AppUser> {
  const result = await requestJsonWithInit<{ user: AppUser }>(
    `/api/users/${userId}`,
    {
      method: "PATCH",
      headers: {
        ...accountHeaders(companyId),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось обновить пользователя.",
  );
  return result.user;
}

export async function deleteAppUser(userId: number, companyId?: string): Promise<{ ok: boolean }> {
  return requestJsonWithInit<{ ok: boolean }>(
    `/api/users/${userId}`,
    {
      method: "DELETE",
      headers: accountHeaders(companyId),
    },
    "Не удалось удалить пользователя.",
  );
}

export async function revealAppPassword(userId: number, companyId?: string): Promise<PasswordRevealResponse> {
  return requestJsonWithInit<PasswordRevealResponse>(
    `/api/users/${userId}/reveal-app-password`,
    { method: "POST", headers: accountHeaders(companyId) },
    "Не удалось показать пароль СМ ТЕХНО.",
  );
}

export async function revealOneCPassword(userId: number, companyId?: string): Promise<PasswordRevealResponse> {
  return requestJsonWithInit<PasswordRevealResponse>(
    `/api/users/${userId}/reveal-onec-password`,
    { method: "POST", headers: accountHeaders(companyId) },
    "Не удалось показать пароль 1С.",
  );
}

export async function testOneCAccess(payload?: {
  onecUsername?: string;
  onecPassword?: string;
}): Promise<{ counterparties: number; organizations: number }> {
  return requestJsonWithInit<{ counterparties: number; organizations: number }>(
    "/api/onec/test",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload ?? {}),
    },
    "Не удалось проверить доступ к 1С.",
  );
}

export async function syncReferences(payload?: {
  onecUsername?: string;
  onecPassword?: string;
}): Promise<{ counterparties: number; contracts: number; organizations: number }> {
  return requestJsonWithInit<{ counterparties: number; contracts: number; organizations: number }>(
    "/api/references/sync",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload ?? {}),
    },
    "Не удалось синхронизировать справочники.",
  );
}

export async function fetchCounterparties(): Promise<Counterparty[]> {
  const result = await requestJson<{ items: Counterparty[] }>("/api/references/counterparties");
  return result.items;
}

export async function fetchContracts(counterpartyId?: number | null): Promise<Contract[]> {
  const query = new URLSearchParams();
  if (counterpartyId) {
    query.set("counterparty_id", String(counterpartyId));
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  const result = await requestJson<{ items: Contract[] }>(`/api/references/contracts${suffix}`);
  return result.items;
}

export async function fetchOrganizations(): Promise<Organization[]> {
  const result = await requestJson<{ items: Organization[] }>("/api/references/organizations");
  return result.items;
}

export async function fetchClients(): Promise<CrmClient[]> {
  const result = await requestJson<{ items: CrmClient[] }>("/api/clients");
  return result.items;
}

export async function createClient(payload: CreateClientPayload): Promise<CreateClientResponse> {
  return requestJsonWithInit<CreateClientResponse>(
    "/api/clients",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось сохранить клиента.",
  );
}

function buildCrmQuery(params: Record<string, string | number | boolean | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      query.set(key, String(value));
    }
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return suffix;
}

export type CrmSyncStatus = {
  status: "synced" | "error" | "never";
  lastSyncAt: string;
};

export async function fetchCrmSyncStatus(): Promise<CrmSyncStatus> {
  return requestJson<CrmSyncStatus>("/api/crm/sync-status");
}

export async function fetchCrmTabs(ownerId?: number, options?: GetRequestOptions): Promise<CrmTab[]> {
  const result = await requestJson<{ items: CrmTab[] }>(
    `/api/crm/tabs${buildCrmQuery({ ownerId })}`,
    options,
  );
  return result.items;
}

export async function syncCrmWorkspace(): Promise<{ status: string; counterparties: number }> {
  return requestJsonWithInit<{ status: string; counterparties: number }>(
    "/api/crm/sync",
    { method: "POST" },
    "Не удалось обновить CRM из 1С.",
    { timeoutMs: CRM_SYNC_TIMEOUT_MS },
  );
}

export async function createCrmTab(name: string, ownerId?: number): Promise<CrmTab> {
  const result = await requestJsonWithInit<{ tab: CrmTab }>(
    `/api/crm/tabs${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    },
    "Не удалось создать личную вкладку.",
  );
  return result.tab;
}

export async function renameCrmTab(tabId: number, name: string, ownerId?: number): Promise<CrmTab> {
  const result = await requestJsonWithInit<{ tab: CrmTab }>(
    `/api/crm/tabs/${tabId}${buildCrmQuery({ ownerId })}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    },
    "Не удалось переименовать личную вкладку.",
  );
  return result.tab;
}

export async function deleteCrmTab(tabId: number, replacementTabId: number, ownerId?: number): Promise<{ ok: true }> {
  return requestJsonWithInit<{ ok: true }>(
    `/api/crm/tabs/${tabId}${buildCrmQuery({ replacementTabId, ownerId })}`,
    { method: "DELETE" },
    "Не удалось удалить личную вкладку.",
  );
}

export async function fetchCrmClients(query: CrmClientsQuery = {}, options?: GetRequestOptions): Promise<CrmWorkspaceClient[]> {
  const result = await requestJson<{ items: CrmWorkspaceClient[] }>(
    `/api/crm/clients${buildCrmQuery(query)}`,
    options,
  );
  return result.items;
}

export async function fetchCrmClient(clientId: number, ownerId: number): Promise<CrmWorkspaceClient> {
  const result = await requestJson<{ client: CrmWorkspaceClient }>(
    `/api/crm/clients/${clientId}${buildCrmQuery({ ownerId })}`,
  );
  return result.client;
}

export async function fetchPrimaryCrmClients(ownerId: number, options?: GetRequestOptions): Promise<CrmPrimaryListResponse> {
  return requestJson<CrmPrimaryListResponse>(
    `/api/crm/clients${buildCrmQuery({ ownerId, primaryOnly: true })}`,
    options,
  );
}

export async function downloadCrmExportFile(params: (
  | { scope: "view"; clientIds: readonly number[] }
  | { scope: "all" | "tab" }
) & { tabId?: number; ownerId?: number }): Promise<void> {
  const query = buildCrmQuery({
    scope: params.scope === "view" ? undefined : params.scope,
    tabId: params.tabId,
    ownerId: params.ownerId,
  });
  await downloadApiFile(
    `/api/crm/export${query}`,
    "Не удалось выгрузить CRM в Excel.",
    "crm_export.xlsx",
    params.scope === "view" ? {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientIds: params.clientIds }),
    } : undefined,
    60_000,
  );
}

async function postCrmImport<T>(
  path: "/api/crm/import/preview" | "/api/crm/import",
  payload: CrmImportPayload,
  fallbackMessage: string,
): Promise<T> {
  const body = new FormData();
  body.append("file", payload.file);
  if (payload.targetTabId !== undefined && payload.targetTabId !== null) {
    body.append("targetTabId", String(payload.targetTabId));
  }
  if (payload.newTabName !== undefined && payload.newTabName !== null) {
    body.append("newTabName", payload.newTabName);
  }
  body.append("includeExistingClients", String(payload.includeExistingClients ?? true));

  return requestJsonWithInit<T>(
    `${path}${buildCrmQuery({ ownerId: payload.ownerId })}`,
    { method: "POST", body },
    fallbackMessage,
  );
}

export async function previewCrmImport(payload: CrmImportPayload): Promise<CrmImportPreview> {
  return postCrmImport(
    "/api/crm/import/preview",
    payload,
    "Не удалось проверить CRM Excel файл.",
  );
}

export async function importCrmFile(payload: CrmImportPayload): Promise<CrmImportResult> {
  return postCrmImport(
    "/api/crm/import",
    payload,
    "Не удалось импортировать CRM Excel файл.",
  );
}

export async function importCrmQueueFile(payload: CrmImportPayload) {
  return postCrmImport<CrmImportPreview>("/api/crm/import", payload, "Не удалось загрузить клиентов.");
}

export async function fetchCrmContacts(clientId: number, ownerId?: number): Promise<CrmContact[]> {
  const result = await requestJson<{ items: CrmContact[] }>(
    `/api/crm/clients/${clientId}/contacts${buildCrmQuery({ ownerId })}`,
  );
  return result.items;
}

export async function createCrmContact(
  clientId: number,
  payload: { name: string; position: string; email: string; phone: string; isPrimary: boolean },
  ownerId?: number,
): Promise<CrmContact> {
  const result = await requestJsonWithInit<{ contact: CrmContact }>(
    `/api/crm/clients/${clientId}/contacts${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось добавить контакт.",
  );
  return result.contact;
}

export async function updateCrmContact(
  clientId: number,
  contactId: number,
  payload: { name: string; position: string; email: string; phone: string; isPrimary: boolean },
  ownerId?: number,
): Promise<CrmContact> {
  const result = await requestJsonWithInit<{ contact: CrmContact }>(
    `/api/crm/clients/${clientId}/contacts/${contactId}${buildCrmQuery({ ownerId })}`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    "Не удалось изменить контакт.",
  );
  return result.contact;
}

export async function deleteCrmContact(clientId: number, contactId: number, ownerId?: number): Promise<void> {
  await requestJsonWithInit<{ ok: boolean }>(
    `/api/crm/clients/${clientId}/contacts/${contactId}${buildCrmQuery({ ownerId })}`,
    { method: "DELETE" },
    "Не удалось удалить контакт.",
  );
}

export async function fetchCrmEvents(clientId: number, ownerId?: number): Promise<CrmEvent[]> {
  const result = await requestJson<{ items: CrmEvent[] }>(
    `/api/crm/clients/${clientId}/events${buildCrmQuery({ ownerId })}`,
  );
  return result.items;
}

export async function fetchCrmClientNote(clientId: number, ownerId?: number): Promise<CrmClientNote | null> {
  const result = await requestJson<{ note: CrmClientNote | null }>(
    `/api/crm/clients/${clientId}/note${buildCrmQuery({ ownerId })}`,
  );
  return result.note;
}

export async function saveCrmClientNote(clientId: number, body: string, ownerId?: number): Promise<CrmClientNote> {
  const result = await requestJsonWithInit<{ note: CrmClientNote }>(
    `/api/crm/clients/${clientId}/note${buildCrmQuery({ ownerId })}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    },
    "Не удалось сохранить заметку о клиенте.",
  );
  return result.note;
}

export async function fetchCrmAudit(clientId: number, ownerId?: number): Promise<CrmAuditAction[]> {
  const result = await requestJson<{ items: CrmAuditAction[] }>(
    `/api/crm/clients/${clientId}/audit${buildCrmQuery({ ownerId })}`,
  );
  return result.items;
}

export async function fetchCrmSyncConflicts(clientId: number, ownerId: number): Promise<CrmSyncConflict[]> {
  const result = await requestJson<{ items: CrmSyncConflict[] }>(
    `/api/crm/clients/${clientId}/sync-conflicts${buildCrmQuery({ ownerId })}`,
  );
  return result.items;
}

export async function resolveCrmSyncConflict(
  clientId: number,
  conflictId: number,
  payload: ResolveCrmSyncConflictPayload,
  ownerId: number,
): Promise<CrmWorkspaceClient> {
  const result = await requestJsonWithInit<{ client: CrmWorkspaceClient }>(
    `/api/crm/clients/${clientId}/sync-conflicts/${conflictId}/resolve${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось разрешить конфликт синхронизации.",
  );
  return result.client;
}

export async function createCrmEvent(
  clientId: number,
  payload: { kind: string; body: string },
  ownerId?: number,
): Promise<CrmEvent> {
  const result = await requestJsonWithInit<{ event: CrmEvent }>(
    `/api/crm/clients/${clientId}/events${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось добавить событие.",
  );
  return result.event;
}

export async function fetchCrmReminders(ownerId?: number): Promise<CrmReminder[]> {
  const result = await requestJson<{ items: CrmReminder[] }>(
    `/api/crm/reminders${buildCrmQuery({ ownerId })}`,
  );
  return result.items;
}

export async function createCrmReminder(
  clientId: number,
  payload: { dueAt: string },
  ownerId?: number,
): Promise<CrmReminder> {
  const result = await requestJsonWithInit<{ reminder: CrmReminder }>(
    `/api/crm/clients/${clientId}/reminders${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось добавить напоминание.",
  );
  return result.reminder;
}

export async function rescheduleCrmReminder(reminderId: number, payload: { dueAt: string; expectedUpdatedAt: string }, ownerId?: number): Promise<CrmReminder> {
  const result = await requestJsonWithInit<{ reminder: CrmReminder }>(`/api/crm/reminders/${reminderId}/reschedule${buildCrmQuery({ ownerId })}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, "Не удалось перенести напоминание.");
  return result.reminder;
}

export async function fetchCurrentUserDueCrmReminders(): Promise<CrmReminder[]> {
  const result = await requestJson<{ items: CrmReminder[] }>("/api/crm/reminders/due");
  return result.items;
}

async function transitionCrmReminder(
  reminderId: number,
  action: "complete" | "cancel",
  expectedUpdatedAt: string,
  ownerId?: number,
): Promise<CrmReminder> {
  const result = await requestJsonWithInit<{ reminder: CrmReminder }>(
    `/api/crm/reminders/${reminderId}/${action}${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedUpdatedAt }),
    },
    action === "complete" ? "Не удалось отметить напоминание выполненным." : "Не удалось отменить напоминание.",
  );
  return result.reminder;
}

export async function completeCrmReminder(reminderId: number, expectedUpdatedAt: string, ownerId?: number): Promise<CrmReminder> {
  return transitionCrmReminder(reminderId, "complete", expectedUpdatedAt, ownerId);
}

export async function cancelCrmReminder(reminderId: number, expectedUpdatedAt: string, ownerId?: number): Promise<CrmReminder> {
  return transitionCrmReminder(reminderId, "cancel", expectedUpdatedAt, ownerId);
}

export async function createCrmClient(
  payload: CrmCreateClientPayload,
  ownerId?: number,
): Promise<CrmWorkspaceClient> {
  const result = await requestJsonWithInit<{ client: CrmWorkspaceClient }>(
    `/api/crm/clients${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось добавить клиента в CRM.",
  );
  return result.client;
}

export async function updateCrmClient(
  clientId: number,
  payload: {
    documentName: string;
    fullName: string;
    inn: string;
    kpp: string;
    city: string;
    contactPerson: string;
    email: string;
    phone: string;
    telegram?: string;
    maxLink?: string;
    expectedVersion: number;
  },
  ownerId?: number,
): Promise<CrmWorkspaceClient> {
  const result = await requestJsonWithInit<{ client: CrmWorkspaceClient }>(
    `/api/crm/clients/${clientId}${buildCrmQuery({ ownerId })}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось сохранить реквизиты компании.",
  );
  return result.client;
}

export async function fetchCrmLinkCandidates(clientId: number, ownerId?: number): Promise<CrmLinkCandidate[]> {
  const result = await requestJson<{ items: CrmLinkCandidate[] }>(
    `/api/crm/clients/${clientId}/link-candidates${buildCrmQuery({ ownerId })}`,
  );
  return result.items;
}

export async function confirmCrmExistingLink(
  clientId: number,
  counterpartyId: number,
  expectedVersion: number,
  ownerId?: number,
): Promise<CrmWorkspaceClient> {
  const result = await requestJsonWithInit<{ client: CrmWorkspaceClient }>(
    `/api/crm/clients/${clientId}/link-existing${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ counterpartyId, expectedVersion }),
    },
    "Не удалось подтвердить связь с 1С.",
  );
  return result.client;
}

export async function moveCrmClient(
  clientId: number,
  tabId: number,
  ownerId?: number,
): Promise<CrmAssignment> {
  const result = await requestJsonWithInit<{ assignment: CrmAssignment }>(
    `/api/crm/clients/${clientId}/move${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tabId }),
    },
    "Не удалось переместить клиента.",
  );
  return result.assignment;
}

export async function removeCrmAssignment(
  clientId: number,
  ownerId?: number,
): Promise<{ ok: true }> {
  return requestJsonWithInit<{ ok: true }>(
    `/api/crm/clients/${clientId}/assignment${buildCrmQuery({ ownerId })}`,
    { method: "DELETE" },
    "Не удалось оставить клиента только в основной вкладке.",
  );
}

export async function saveCrmRowPreference(
  clientId: number,
  payload: { tabId: number; colorKey: string | null; expectedOrderVersion: number },
  ownerId?: number,
): Promise<CrmRowPreference> {
  const result = await requestJsonWithInit<{ preference: CrmRowPreference }>(
    `/api/crm/clients/${clientId}/row-preference${buildCrmQuery({ ownerId })}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось сохранить оформление строки.",
  );
  return result.preference;
}

export async function saveCrmPrimaryRowPreference(
  clientId: number,
  payload: { colorKey: string | null; expectedOrderVersion: number },
  ownerId: number,
): Promise<CrmPrimaryRowPreference> {
  const result = await requestJsonWithInit<{ preference: CrmPrimaryRowPreference }>(
    `/api/crm/clients/${clientId}/primary-row-preference${buildCrmQuery({ ownerId })}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось сохранить цвет строки.",
  );
  return result.preference;
}

export async function reorderPrimaryCrmClients(
  payload: {
    clientId: number;
    beforeClientId: number | null;
    afterClientId: number | null;
    expectedOrderVersion: number;
  },
  ownerId: number,
): Promise<{ clientIds: number[]; orderVersion: number }> {
  return requestJsonWithInit<{ clientIds: number[]; orderVersion: number }>(
    `/api/crm/primary/reorder${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось сохранить порядок клиентов.",
  );
}

export async function reorderCrmTabClients(
  tabId: number,
  payload: {
    clientId: number;
    beforeClientId: number | null;
    afterClientId: number | null;
    expectedOrderVersion: number;
  },
  ownerId: number,
): Promise<{ clientIds: number[]; orderVersion: number }> {
  return requestJsonWithInit<{ clientIds: number[]; orderVersion: number }>(
    `/api/crm/tabs/${tabId}/reorder${buildCrmQuery({ ownerId })}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось сохранить порядок клиентов.",
  );
}

export async function archiveLocalCrmClient(
  clientId: number,
  payload: { reason: string; expectedVersion: number },
  ownerId?: number,
): Promise<{ version: number }> {
  return requestJsonWithInit<{ ok: true; version: number }>(
    `/api/crm/clients/${clientId}/local-archive${buildCrmQuery({ ownerId })}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    "Не удалось архивировать локального клиента.",
  );
}

export async function archivePrimaryCrmClient(
  clientId: number,
  reason?: string,
): Promise<{ ok: true }> {
  return requestJsonWithInit<{ ok: true }>(
    `/api/crm/clients/${clientId}/primary-archive`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    },
    "Не удалось архивировать клиента из 1С.",
  );
}

export async function restorePrimaryCrmClient(clientId: number): Promise<{ ok: true }> {
  return requestJsonWithInit<{ ok: true }>(
    `/api/crm/clients/${clientId}/primary-restore`,
    { method: "POST" },
    "Не удалось восстановить клиента в CRM.",
  );
}

export async function fetchPrimaryCrmArchive(): Promise<CrmPrimaryArchiveResponse> {
  return requestJson<CrmPrimaryArchiveResponse>("/api/crm/primary-archive");
}

export async function restoreLocalCrmClient(
  clientId: number,
  payload: { expectedVersion: number },
  ownerId?: number,
): Promise<{ version: number }> {
  return requestJsonWithInit<{ ok: true; version: number }>(
    `/api/crm/clients/${clientId}/local-restore${buildCrmQuery({ ownerId })}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    "Не удалось восстановить локального клиента.",
  );
}

export async function sendClientToOneC(clientId: number): Promise<CreateClientResponse> {
  return requestJsonWithInit<CreateClientResponse>(
    `/api/clients/${clientId}/send-to-onec`,
    {
      method: "POST",
    },
    "Не удалось отправить клиента в 1С.",
  );
}

export async function fetchCommercialOffers(): Promise<CommercialOffer[]> {
  const result = await requestJson<{ items: CommercialOffer[] }>("/api/commercial-offers");
  return result.items;
}

export async function fetchCommercialOfferDetails(offerId: number): Promise<CommercialOfferDetails> {
  return requestJson<CommercialOfferDetails>(`/api/commercial-offers/${offerId}`);
}

export async function createCommercialOfferFromDraft(
  payload: CreateCommercialOfferPayload,
): Promise<CommercialOfferDetails> {
  return requestJsonWithInit<CommercialOfferDetails>(
    "/api/commercial-offers/from-draft",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось сформировать КП из черновика.",
  );
}

export async function createCommercialOfferFromExcel(payload: {
  clientSource: "onec" | "local" | "manual";
  clientId?: number | null;
  clientName: string;
  notes?: string;
  file: File;
}): Promise<CommercialOfferDetails> {
  const body = new FormData();
  body.append("clientSource", payload.clientSource);
  if (payload.clientId) {
    body.append("clientId", String(payload.clientId));
  }
  body.append("clientName", payload.clientName);
  body.append("notes", payload.notes ?? "");
  body.append("file", payload.file);

  const response = await fetchApi(buildApiUrl("/api/commercial-offers/from-excel"), {
    method: "POST",
    body,
    headers: createHeaders(),
  });

  const result = await parseJsonResponse<CommercialOfferDetails>(
    response,
    "Не удалось сформировать КП из Excel.",
  );
  invalidateApiCache('data');
  return result;
}

function offerActionHeaders(companyId?: string): Record<string, string> {
  return { "Content-Type": "application/json", ...(companyId ? { "X-Company-Id": companyId } : {}) };
}

export async function markCommercialOfferSent(
  offerId: number,
  payload: { sentTo: string; notes: string },
  companyId?: string,
): Promise<CommercialOfferDetails> {
  return requestJsonWithInit<CommercialOfferDetails>(
    `/api/commercial-offers/${offerId}/mark-sent`,
    {
      method: "POST",
      headers: offerActionHeaders(companyId),
      body: JSON.stringify(payload),
    },
    "Не удалось отметить КП отправленным.",
  );
}

/** Назначить или перенести перезвон по КП. dueAt — ISO с зоной; operationKey стабилен, пока шторка открыта. */
export async function scheduleOfferCallback(
  offerId: number,
  payload: { dueAt: string; assigneeId?: number | null; operationKey: string },
  companyId?: string,
): Promise<{ callback: OfferCallback }> {
  return requestJsonWithInit<{ callback: OfferCallback }>(
    `/api/commercial-offers/${offerId}/callback`,
    { method: "POST", headers: offerActionHeaders(companyId), body: JSON.stringify(payload) },
    "Не удалось назначить перезвон.",
  );
}

/** Только admin: сотрудники компании (admin/менеджер), которые видят КП и могут вести его перезвон. */
export async function fetchOfferCallbackAssignees(
  offerId: number,
  companyId?: string,
): Promise<{ assignees: OfferCallbackAssignee[] }> {
  return requestJsonWithInit<{ assignees: OfferCallbackAssignee[] }>(
    `/api/commercial-offers/${offerId}/callback-assignees`,
    { headers: companyId ? { "X-Company-Id": companyId } : {} },
    "Не удалось загрузить список исполнителей.",
  );
}

export async function completeOfferCallback(
  offerId: number,
  payload: { result: string; expectedUpdatedAt: string },
  companyId?: string,
): Promise<{ callback: OfferCallback }> {
  return requestJsonWithInit<{ callback: OfferCallback }>(
    `/api/commercial-offers/${offerId}/callback/complete`,
    { method: "POST", headers: offerActionHeaders(companyId), body: JSON.stringify(payload) },
    "Не удалось завершить перезвон.",
  );
}

export async function closeCommercialOffer(
  offerId: number,
  payload: { reason: CloseReason; note?: string },
  companyId?: string,
): Promise<{ offer: CommercialOffer }> {
  return requestJsonWithInit<{ offer: CommercialOffer }>(
    `/api/commercial-offers/${offerId}/close`,
    { method: "POST", headers: offerActionHeaders(companyId), body: JSON.stringify(payload) },
    "Не удалось закрыть КП.",
  );
}

export async function reopenCommercialOffer(offerId: number, companyId?: string): Promise<{ offer: CommercialOffer }> {
  return requestJsonWithInit<{ offer: CommercialOffer }>(
    `/api/commercial-offers/${offerId}/reopen`,
    { method: "POST", headers: offerActionHeaders(companyId) },
    "Не удалось вернуть КП в работу.",
  );
}

/** Согласие клиента и проверка перед счётом. GET отдаёт то же, что POST: {acceptance, check, payment}. */
export async function fetchOfferAcceptance(offerId: number, companyId?: string): Promise<OfferAcceptanceState> {
  return requestJsonWithInit<OfferAcceptanceState>(
    `/api/commercial-offers/${offerId}/acceptance`,
    { headers: companyId ? { "X-Company-Id": companyId } : {} },
    "Не удалось загрузить согласие по КП.",
  );
}

/** Записать согласие. operationKey стабилен, пока шторка открыта: повтор не создаёт второе согласие. */
export async function acceptCommercialOffer(
  offerId: number,
  payload: { operationKey: string; lines: { lineId: number; qty: number }[]; note?: string },
  companyId?: string,
): Promise<OfferAcceptanceState> {
  return requestJsonWithInit<OfferAcceptanceState>(
    `/api/commercial-offers/${offerId}/acceptance`,
    { method: "POST", headers: offerActionHeaders(companyId), body: JSON.stringify(payload) },
    "Не удалось записать согласие.",
  );
}

export async function revokeOfferAcceptance(
  offerId: number,
  acceptanceId: number,
  companyId?: string,
): Promise<OfferAcceptanceState> {
  return requestJsonWithInit<OfferAcceptanceState>(
    `/api/commercial-offers/${offerId}/acceptance/revoke`,
    { method: "POST", headers: offerActionHeaders(companyId), body: JSON.stringify({ acceptanceId }) },
    "Не удалось отменить согласие.",
  );
}

/** Воронка КП за период (даты МСК включительно). С metric и items — список записей, из которых сложено число. */
export async function fetchOfferFunnel(
  filters: {
    start?: string; end?: string; responsibleId?: number | null; metric?: FunnelMetricId; items?: boolean;
    reason?: CloseReason | null;
  } = {},
  companyId?: string,
  signal?: AbortSignal,
): Promise<OfferFunnel> {
  const query = new URLSearchParams();
  if (filters.start) query.set("start", filters.start);
  if (filters.end) query.set("end", filters.end);
  if (filters.responsibleId) query.set("responsible_id", String(filters.responsibleId));
  if (filters.metric) query.set("metric", filters.metric);
  if (filters.items) query.set("items", "1");
  if (filters.reason) query.set("reason", filters.reason);
  const suffix = query.size ? `?${query}` : "";
  return requestJsonWithInit<OfferFunnel>(
    `/api/crm/offer-funnel${suffix}`,
    { headers: companyId ? { "X-Company-Id": companyId } : {}, signal },
    "Не удалось загрузить воронку КП.",
  );
}

/** Очередь «Требует действия». Фильтры уходят параметрами запроса; компания — заголовком. */
export async function fetchActionQueue(
  companyId: string,
  filters: { bucket?: ActionBucket | null; responsibleId?: number | null; onlyStuck?: boolean } = {},
  signal?: AbortSignal,
): Promise<ActionQueue> {
  const query = new URLSearchParams();
  if (filters.bucket) query.set("bucket", filters.bucket);
  if (filters.responsibleId) query.set("responsible_id", String(filters.responsibleId));
  if (filters.onlyStuck) query.set("only_stuck", "1");
  const suffix = query.size ? `?${query}` : "";
  return requestJsonWithInit<ActionQueue>(
    `/api/crm/action-queue${suffix}`,
    { headers: { "X-Company-Id": companyId }, signal },
    "Не удалось загрузить очередь действий.",
  );
}

/** Сводка главной CRM: числа за сегодня и неделю, клиенты без звонка. Компания — заголовком. */
export async function fetchCrmHomeSummary(companyId: string, signal?: AbortSignal): Promise<CrmHomeSummary> {
  return requestJsonWithInit<CrmHomeSummary>(
    "/api/crm/home-summary",
    { headers: { "X-Company-Id": companyId }, signal },
    "Не удалось загрузить сводку CRM.",
  );
}

export async function deleteCommercialOffer(offerId: number): Promise<{ ok: boolean }> {
  return requestJsonWithInit<{ ok: boolean }>(
    `/api/commercial-offers/${offerId}`,
    {
      method: "DELETE",
    },
    "Не удалось удалить КП.",
  );
}

export async function downloadCommercialOfferFile(
  offerId: number,
  kind: "source" | "output",
): Promise<void> {
  await downloadApiFile(
    `/api/commercial-offers/${offerId}/download/${kind}`,
    "Не удалось скачать файл КП.",
    kind === "source" ? "source.xlsx" : "commercial_offer.xlsx",
  );
}

export async function fetchDocuments(): Promise<GeneratedDocument[]> {
  const result = await requestJson<{ items: GeneratedDocument[] }>("/api/documents");
  return result.items;
}

export async function fetchDocument(documentId: number): Promise<GeneratedDocument> {
  const result = await requestJson<{ document: GeneratedDocument }>(`/api/documents/${documentId}`);
  return result.document;
}

export async function createDocument(payload: CreateDocumentPayload): Promise<GeneratedDocument> {
  const result = await requestJsonWithInit<{ document: GeneratedDocument }>(
    "/api/documents",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось сформировать документ.",
  );
  return result.document;
}

export async function downloadDocumentFile(documentId: number): Promise<void> {
  await downloadApiFile(
    `/api/documents/${documentId}/download`,
    "Не удалось скачать документ.",
    "document.docx",
  );
}

export async function deleteDocument(documentId: number): Promise<{ ok: boolean }> {
  return requestJsonWithInit<{ ok: boolean }>(
    `/api/documents/${documentId}`,
    {
      method: "DELETE",
    },
    "Не удалось удалить документ.",
  );
}

export async function fetchWarehouses(): Promise<Warehouse[]> {
  const result = await requestJson<{ items: Warehouse[] }>("/api/warehouses");
  return result.items;
}

export async function createWarehouse(payload: {
  name: string;
  externalCode?: string;
}): Promise<Warehouse> {
  const result = await requestJsonWithInit<{ warehouse: Warehouse }>(
    "/api/warehouses",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось создать склад.",
  );
  return result.warehouse;
}

export async function renameWarehouse(warehouseId: number, payload: { name: string }): Promise<Warehouse> {
  const result = await requestJsonWithInit<{ warehouse: Warehouse }>(
    `/api/warehouses/${warehouseId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Не удалось переименовать склад.",
  );
  return result.warehouse;
}

export async function deleteWarehouse(warehouseId: number): Promise<{ ok: boolean }> {
  return requestJsonWithInit<{ ok: boolean }>(
    `/api/warehouses/${warehouseId}`,
    {
      method: "DELETE",
    },
    "Не удалось удалить склад.",
  );
}

export async function setWarehouseClientPrice(warehouseId: number, include: boolean): Promise<Warehouse> {
  const result = await requestJsonWithInit<{ warehouse: Warehouse }>(
    `/api/warehouses/${warehouseId}/client-price`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ includeInClientPrice: include }),
    },
    "Не удалось сохранить настройку склада.",
  );
  return result.warehouse;
}

export async function sendOrderToOneC(payload: SendOrderPayload): Promise<{
  orderId: number;
  order: OrderHistoryItem | null;
  onecDocument: {
    refKey: string;
    number: string;
    date: string;
  };
}> {
  return requestJsonWithInit(
    "/api/orders/send",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    "Не удалось отправить заказ в 1С.",
  );
}

export async function fetchOrders(): Promise<OrderHistoryItem[]> {
  const result = await requestJson<{ items: OrderHistoryItem[] }>("/api/orders");
  return result.items;
}

export async function fetchOrderDetails(orderId: number): Promise<OrderDetails> {
  return requestJson<OrderDetails>(`/api/orders/${orderId}`);
}

export async function writeoffOrder(orderId: number): Promise<OrderDetails> {
  return requestJsonWithInit<OrderDetails>(
    `/api/orders/${orderId}/writeoff`,
    {
      method: "POST",
    },
    "Не удалось списать заказ со склада.",
  );
}

export async function recoverOrderOnec(orderId: number): Promise<OrderDetails> {
  return requestJsonWithInit<OrderDetails>(
    `/api/orders/${orderId}/recover-onec`,
    { method: "POST" },
    "Не удалось сверить заказ с 1С.",
  );
}

export type PriceImportPreview = {
  planHash: string;
  created: number;
  updated: number;
  unchanged: number;
  locationUpdated: number;
  errors: string[];
  warnings?: string[];
};

export async function previewPriceImport(file: File): Promise<PriceImportPreview> {
  const body = new FormData(); body.append("file", file);
  return parseJsonResponse<PriceImportPreview>(await fetchApi(buildApiUrl("/api/price/import/preview"), { method: "POST", body, headers: createHeaders() }), "Не удалось проверить прайс.");
}

export async function importPriceFile(file: File, planHash: string): Promise<{
  created: number;
  updated: number;
  locationUpdated: number;
  locationSkipped: number;
}> {
  const body = new FormData();
  body.append("file", file);
  body.append("planHash", planHash);

  const response = await fetchApi(buildApiUrl("/api/price/import"), {
    method: "POST",
    body,
    headers: createHeaders(),
  });

  const result = await parseJsonResponse<{
    created: number;
    updated: number;
    locationUpdated: number;
    locationSkipped: number;
  }>(
    response,
    "Не удалось импортировать прайс.",
  );
  invalidateApiCache('data');
  return result;
}

export async function updateItemQuantity(itemId: number, quantity: number): Promise<StockItem | null> {
  const response = await fetchApi(buildApiUrl(`/api/stock/items/${itemId}/quantity`), {
    method: "POST",
    headers: createHeaders({
      "Content-Type": "application/json",
    }),
    body: JSON.stringify({ quantity }),
  });

  const result = await parseJsonResponse<{ item: StockItem | null }>(response, "Не удалось обновить остаток.");
  invalidateApiCache('data');
  return result.item;
}

export async function createLocalItem(payload: LocalItemPayload): Promise<StockItem | null> {
  const response = await fetchApi(buildApiUrl("/api/stock/items"), {
    method: "POST",
    headers: createHeaders({
      "Content-Type": "application/json",
    }),
    body: JSON.stringify(payload),
  });

  const result = await parseJsonResponse<{ item: StockItem | null }>(response, "Не удалось создать позицию.");
  invalidateApiCache('data');
  return result.item;
}

export async function updateLocalItem(itemId: number, payload: LocalItemPayload): Promise<StockItem | null> {
  const response = await fetchApi(buildApiUrl(`/api/stock/items/${itemId}`), {
    method: "PATCH",
    headers: createHeaders({
      "Content-Type": "application/json",
    }),
    body: JSON.stringify(payload),
  });

  const result = await parseJsonResponse<{ item: StockItem | null }>(
    response,
    "Не удалось сохранить изменения по позиции.",
  );
  invalidateApiCache('data');
  return result.item;
}

export async function deleteItem(itemId: number): Promise<{ deleted: number; hidden: number }> {
  const response = await fetchApi(buildApiUrl(`/api/stock/items/${itemId}`), {
    method: "DELETE",
    headers: createHeaders(),
  });

  const result = await parseJsonResponse<{ deleted: number; hidden: number }>(response, "Не удалось удалить товар.");
  invalidateApiCache('data');
  return result;
}

export async function clearCatalog(): Promise<{ deleted: number; hidden: number }> {
  const response = await fetchApi(buildApiUrl("/api/price/catalog"), {
    method: "DELETE",
    headers: createHeaders(),
  });

  const result = await parseJsonResponse<{ deleted: number; hidden: number }>(response, "Не удалось очистить каталог.");
  invalidateApiCache('data');
  return result;
}

export type { LocalItemPayload };

// Compensation reads deliberately bypass the general GET cache.
export function fetchManagerDashboard(month: string, managerId?: number, query = '', page = 1) {
  const params = new URLSearchParams({ month, query, page: String(page) });
  if (managerId !== undefined) params.set('managerId', String(managerId));
  return requestJson<import('./manager-types').ManagerDashboard>(`/api/manager/dashboard?${params}`, { bypassCache: true });
}
export function fetchCachedManagerDashboard(month: string, managerId?: number) {
  const params = new URLSearchParams({ month, query: '', page: '1' });
  if (managerId !== undefined) params.set('managerId', String(managerId));
  return requestJson<import('./manager-types').ManagerDashboard>(`/api/manager/dashboard?${params}`);
}
export function fetchManagers() {
  return requestJson<import('./manager-types').ManagerChoice[]>('/api/manager/managers', { bypassCache: true });
}
export function fetchCachedManagers() {
  return requestJson<import('./manager-types').ManagerChoice[]>('/api/manager/managers');
}
export function previewManagerChange(payload: import('./manager-types').ManagerChange) {
  return requestJsonWithInit<import('./manager-types').ManagerDashboard>('/api/manager/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'Не удалось рассчитать изменения.');
}
export function saveManagerChange(payload: import('./manager-types').ManagerChange) {
  return requestJsonWithInit<import('./manager-types').ManagerDashboard>('/api/manager/changes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'Не удалось сохранить изменения.');
}
export function fetchManagerHistory(managerId: number, month: string, page = 1) {
  return requestJson<import('./manager-types').ManagerHistory>(`/api/manager/history?${new URLSearchParams({managerId: String(managerId), month, page: String(page)})}`, { bypassCache: true });
}
export function fetchManagerSnapshots(managerId: number, month: string) {
  return requestJson<import('./manager-types').ManagerSnapshotSummary[]>(`/api/manager/snapshots?${new URLSearchParams({managerId: String(managerId), month})}`, { bypassCache: true });
}
export async function fetchManagerAvatar(managerId: number): Promise<Blob> {
  const response = await fetchWithRetry(buildApiUrl(`/api/manager/avatar/${managerId}`), { headers: createHeaders(), cache: 'no-store' });
  if (!response.ok) await parseJsonResponse(response, 'Не удалось загрузить фото.');
  return response.blob();
}
export function uploadManagerAvatar(managerId: number, version: number, file: File) {
  const body = new FormData(); body.set('file', file); body.set('version', String(version));
  return requestJsonWithInit<{ ok: boolean }>(`/api/manager/avatar/${managerId}`, { method: 'POST', body }, 'Не удалось сохранить фото.');
}

export function fetchManagerSnapshot(id: number, page = 1) {
  return requestJson<import('./manager-types').ManagerSnapshot>(`/api/manager/snapshots/${id}?page=${page}`, { bypassCache: true });
}

export async function fetchClientDocuments(clientId: number): Promise<import('@/lib/types').ClientDocumentsSummary> {
  return requestJson(`/api/crm/clients/${clientId}/documents`, {bypassCache: true});
}

async function uploadPrivateDocument(path: string, body: FormData): Promise<import('@/lib/types').ClientDocumentAsset> {
  const response = await fetchWithRetry(buildApiUrl(path), {method: 'POST', body, headers: createHeaders()}, {timeoutMs: 90_000});
  const result = await parseJsonResponse<import('@/lib/types').ClientDocumentAsset>(response, 'Не удалось загрузить файл.');
  invalidateApiCache('data');
  return result;
}

export function uploadClientDocumentAsset(clientId: number, payload: {file: File; role: import('@/lib/types').ClientDocumentAssetRole}) {
  const body = new FormData(); body.set('file', payload.file); body.set('role', payload.role);
  return uploadPrivateDocument(`/api/crm/clients/${clientId}/document-assets`, body);
}

export function importClientDocument(clientId: number, payload: {type: 'contract' | 'specification'; assetId: number; number: string; date: string; contractId?: number; expectedVersion?: number}) {
  return requestJsonWithInit<import('@/lib/types').ClientStoredDocument>(`/api/crm/clients/${clientId}/documents/import`, {
    method: 'POST', headers: createHeaders({'Content-Type':'application/json'}), body: JSON.stringify(payload),
  }, 'Не удалось сохранить документ.');
}

export function uploadClientDocumentVersion(clientId: number, documentId: number, payload: {file: File; role: 'final' | 'contract_version'; expectedVersion: number}) {
  const body = new FormData(); body.set('file', payload.file); body.set('role', payload.role); body.set('expectedVersion', String(payload.expectedVersion));
  return uploadPrivateDocument(`/api/crm/clients/${clientId}/documents/${documentId}/versions`, body);
}

export function downloadDocumentAsset(assetId: number) {
  return downloadApiFile(`/api/document-assets/${assetId}/download`, 'Не удалось скачать файл.', 'document');
}

export function deleteDocumentAsset(assetId: number) {
  return requestJsonWithInit<{ok: boolean}>(`/api/document-assets/${assetId}`, {method:'DELETE',headers:createHeaders()}, 'Не удалось удалить вложение.');
}

export function uploadDocumentAssistantIntake(file: File, kind: import('@/lib/types').DocumentAssistantKind) {
  const body = new FormData(); body.set('file',file); body.set('kind',kind);
  return uploadPrivateDocument('/api/document-assistant/intake',body);
}

export function startDocumentAssistantJob(payload: {kind: import('@/lib/types').DocumentAssistantKind; clientId?: number; assetIds: number[]}) {
  return requestJsonWithInit<import('@/lib/types').DocumentAssistantJob>('/api/document-assistant/jobs',{
    method:'POST',headers:createHeaders({'Content-Type':'application/json'}),body:JSON.stringify(payload),
  },'Не удалось запустить распознавание.');
}

export function fetchDocumentAssistantJob(jobId: string) {
  return requestJson<import('@/lib/types').DocumentAssistantJob>(`/api/document-assistant/jobs/${encodeURIComponent(jobId)}`,{bypassCache:true});
}

export function fetchDocumentAssistantJobs(clientId?: number) {
  return requestJson<{items: import('@/lib/types').DocumentAssistantJob[]}>(`/api/document-assistant/jobs${clientId===undefined ? '' : `?clientId=${clientId}`}`,{bypassCache:true});
}

export function confirmDocumentAssistantJob(jobId: string,payload: {version: number; operationKey: string; action: string; fields: import('@/lib/types').DocumentAssistantPayload}) {
  return requestJsonWithInit<{job: import('@/lib/types').DocumentAssistantJob;resultType: string;resultId: string | number;clientId: number | null;syncStatus?: string}>(`/api/document-assistant/jobs/${encodeURIComponent(jobId)}/confirm`,{
    method:'POST',headers:createHeaders({'Content-Type':'application/json'}),body:JSON.stringify(payload),
  },'Не удалось подтвердить результат.');
}

export function generateClientSpecification(clientId: number,payload: {invoiceJobId: string;operationKey: string;documentDate?: string}) {
  return requestJsonWithInit<import('@/lib/types').ClientStoredDocument>(`/api/crm/clients/${clientId}/specifications`,{
    method:'POST',headers:createHeaders({'Content-Type':'application/json'}),body:JSON.stringify(payload),
  },'Не удалось сформировать спецификацию.',{timeoutMs:420_000});
}

export function generateClientArticleOffer(clientId: number,payload: {articlesJobId: string;operationKey?: string;preview?: boolean}) {
  return requestJsonWithInit<import('@/lib/types').ArticleOfferResult>(`/api/crm/clients/${clientId}/article-offers`,{
    method:'POST',headers:createHeaders({'Content-Type':'application/json'}),body:JSON.stringify(payload),
  },'Не удалось сформировать коммерческое предложение.',{timeoutMs:420_000});
}

export function fetchAdminSales(period: import('./admin-dashboard-types').PeriodKind, date: string) {
  return requestJson<import('./admin-dashboard-types').SalesOverview>(`/api/admin/dashboard/sales?${new URLSearchParams({period, date})}`);
}
export function fetchCompanySales(params: { period: import('./admin-dashboard-types').PeriodKind; date: string; query?: string; page?: number; unassigned?: boolean }) {
  const search = new URLSearchParams({ period: params.period, date: params.date, page: String(params.page ?? 1) });
  if (params.query?.trim()) search.set('query', params.query.trim());
  if (params.unassigned) search.set('unassigned', 'true');
  return requestJson<import('./company-sales-types').CompanySalesPage>(`/api/admin/dashboard/sales/entries?${search}`);
}
export function fetchCompanySale(kind: import('./company-sales-types').CompanySaleKind, id: number) {
  return requestJson<import('./company-sales-types').CompanySaleDetail>(`/api/bank-statements/sales/${kind}/${id}`, { bypassCache: true });
}
export function previewCompanySaleManager(kind: import('./company-sales-types').CompanySaleKind, id: number, payload: { managerId: number; clientId?: number }) {
  return requestJsonWithInit<import('./company-sales-types').CompanySaleManagerPreview>(`/api/bank-statements/sales/${kind}/${id}/manager-preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'Не удалось рассчитать назначение.');
}
export function assignCompanySaleManager(kind: import('./company-sales-types').CompanySaleKind, id: number, payload: { managerId: number; clientId?: number; proposalToken: string; idempotencyKey: string }) {
  return requestJsonWithInit<import('./company-sales-types').CompanySaleDetail>(`/api/bank-statements/sales/${kind}/${id}/manager`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'Не удалось назначить менеджера.');
}
export function fetchAdminUsage(period: import('./admin-dashboard-types').PeriodKind, date: string) {
  return requestJson<import('./admin-dashboard-types').UsageOverview>(`/api/admin/dashboard/deepseek?${new URLSearchParams({period, date})}`);
}
export function fetchAdminBalance(forceRefresh = false) {
  return requestJson<import('./admin-dashboard-types').Balance>('/api/admin/dashboard/deepseek/balance', { bypassCache: forceRefresh, cacheResponse: forceRefresh });
}

// Bank statements use the same authenticated transport and never the document recognizer.
export function fetchBankAccounts() {
  return requestJson<import('./bank-types').BankAccounts>('/api/bank-statements/accounts', { bypassCache: true });
}
export function saveBankAccount(payload: { organizationId: number; ownerInn: string; account: string; bik: string; reason: string }) {
  return requestJsonWithInit<import('./bank-types').BankAccount>('/api/bank-statements/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'Не удалось подтвердить банковский счёт.');
}
export function fetchBankUploads() {
  return requestJson<{ items: import('./bank-types').BankUpload[] }>('/api/bank-statements/uploads', { bypassCache: true });
}
export function fetchBankUpload(id: number) {
  return requestJson<import('./bank-types').BankUploadDetail>(`/api/bank-statements/uploads/${id}`, { bypassCache: true });
}
export function refreshBankUpload(id: number) {
  return requestJsonWithInit<import('./bank-types').BankUploadDetail>(`/api/bank-statements/uploads/${id}/refresh`, { method: 'POST' }, 'Не удалось обновить результат выписки.');
}
export function uploadBankStatement(accountId: number | null, file: File) {
  const body = new FormData();
  if (accountId !== null) body.set('accountId', String(accountId));
  body.set('file', file);
  return requestJsonWithInit<import('./bank-types').BankUploadDetail>('/api/bank-statements/uploads', { method: 'POST', body }, 'Не удалось прочитать выписку.', { timeoutMs: 90_000 });
}
export function downloadBankStatement(id: number) {
  return downloadApiFile(`/api/bank-statements/uploads/${id}/file`, 'Не удалось скачать выписку.', 'bank-statement.xlsx');
}
export function changeBankDecision(id: number, payload: import('./bank-types').BankDecisionChange) {
  return requestJsonWithInit<import('./bank-types').BankOperation>(`/api/bank-statements/operations/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'Не удалось сохранить решение по оплате.');
}
export function previewBankPayments(items: import('./bank-types').BankSelection[]) {
  return requestJsonWithInit<import('./bank-types').BankPreview>('/api/bank-statements/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) }, 'Не удалось рассчитать результат.');
}
export function cancelBankCompanyPayment(id: number, payload: { version: number; reason: string }) {
  return requestJsonWithInit<import('./bank-types').BankOperation>(`/api/bank-statements/operations/${id}/company-cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'Не удалось отменить общую продажу.');
}
export function commitBankPayments(payload: import('./bank-types').BankCommitRequest) {
  return requestJsonWithInit<import('./bank-types').BankCommitResult>('/api/bank-statements/commit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'Не удалось подтвердить оплаты.', { timeoutMs: 90_000 });
}
export function searchBankClients(query: string) {
  return requestJson<{ items: import('./bank-types').BankClientChoice[] }>(`/api/bank-statements/clients/search?${new URLSearchParams({ query })}`, { bypassCache: true });
}
export function fetchBankClient(clientId: number) {
  return requestJson<import('./bank-types').BankClientSummary>(`/api/bank-statements/clients/${clientId}`, { bypassCache: true });
}
export function saveClientSalesManager(clientId: number, payload: { version: number; managerId: number | null; startDate: string; reason: string }) {
  return requestJsonWithInit<import('./bank-types').BankClientSummary>(`/api/bank-statements/clients/${clientId}/assignment`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'Не удалось изменить менеджера по продажам.');
}
