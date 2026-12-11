export type WarehouseBalance = {
  warehouseId: number;
  warehouseName: string;
  quantity: number;
  price?: number;
  rack: string;
  cell: string;
  locationLabel: string;
  updatedAt?: string;
};

export type Warehouse = {
  id: number;
  name: string;
  externalCode: string;
  isActive: boolean;
  includeInClientPrice?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type StockItem = {
  id: number;
  sku: string;
  name: string;
  printName: string;
  categoryName: string;
  groupName: string;
  createdAt: string;
  quantity: number;
  price: number;
  onecKey: string;
  unitKey: string;
  unitName: string;
  hasStock: boolean;
  isLinkedToOneC: boolean;
  warehouseCount: number;
  topWarehouseName: string;
  warehouseSummary: string;
  catalogRowKey: string;
  rowWarehouseId: number | null;
  rowWarehouseName: string;
  rowQuantity: number;
  rowRack: string;
  rowCell: string;
  rowLocationLabel: string;
  warehouses: WarehouseBalance[];
};

export type StockSortOrder = "newest" | "oldest";

export type StockCatalogResponse = {
  items: StockItem[];
  total: number;
  page: number;
  pageSize: number;
  categories: string[];
  groups: string[];
  summary: {
    catalog_count: number;
    filtered_count: number;
    filtered_quantity: number;
  };
};

export type AppMeta = {
  appTitle: string;
  priceLoaded: boolean;
  catalogCount: number;
};

export const appUserRoleLabels = {
  admin: "Администратор",
  user: "Менеджер",
  observer: "Наблюдатель",
  supplier: "Снабженец",
} as const;

export type AppUserRole = keyof typeof appUserRoleLabels;

export type AppUser = {
  id: number;
  username: string;
  role: AppUserRole;
  fullName: string;
  onecUsername: string;
  hasOnecPassword: boolean;
  hasRecoverableAppPassword: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

export type PasswordRevealResponse = {
  available: boolean;
  password: string | null;
};

export type DraftLine = {
  lineId: string;
  itemId: number;
  sku: string;
  name: string;
  categoryName: string;
  price: number;
  quantity: number;
  available: number;
  warehouseId: number;
  warehouseName: string;
  rack: string;
  cell: string;
  locationLabel: string;
  availableOnWarehouse: number;
};

export type CommercialOfferDraftLine = {
  lineId: string;
  itemId: number | null;
  article: string;
  name: string;
  brand: string;
  qty: number;
  priceVat: number;
  deliveryTime: string;
  note: string;
  warehouseId: number | null;
  warehouseName: string;
};

export type Counterparty = {
  id: number;
  onecKey: string;
  name: string;
  fullName: string;
  inn: string;
  kpp: string;
};

export type CrmClient = {
  source: "onec" | "local";
  id: number;
  counterpartyId: number | null;
  crmClientId: number | null;
  legalType: "legal_entity" | "individual_entrepreneur";
  name: string;
  documentName: string;
  fullName: string;
  inn: string;
  kpp: string;
  isBuyer: boolean;
  isSupplier: boolean;
  isInactive: boolean;
  bankNameOrBik: string;
  bankName: string;
  bankBik: string;
  bankAccount: string;
  correspondentAccount: string;
  contactPerson: string;
  email: string;
  emailNote: string;
  phone: string;
  phoneNote: string;
  legalAddress: string;
  actualAddress: string;
  ogrn: string;
  signerPosition: string;
  signerName: string;
  signerBasis: string;
  notes: string;
  syncStatus: "local" | "synced" | "sync_error";
  syncError: string;
  onecSyncedAt: string;
  isLinkedToOneC: boolean;
};

export type CrmExportScope = "view" | "all" | "tab";

export type CrmTab = {
  id: number;
  name: string;
  systemKind: "work" | "custom";
  sortOrder: number;
};

export type CrmAssignment = {
  id: number;
  tabId: number;
  tabName: string;
  archivedAt: string | null;
};

export type CrmWorkOwner = {
  userId: number;
  fullName: string;
};

export type CrmWorkspaceClient = {
  id: number;
  version: number;
  name: string;
  documentName: string;
  fullName: string;
  inn: string;
  kpp: string;
  city: string;
  region?: string;
  website: string;
  contactPerson: string;
  email: string;
  phone: string;
  telegram?: string;
  maxLink?: string;
  notes: string;
  linkedCounterpartyId: number | null;
  syncStatus: "local" | "synced" | "sync_error" | "pending" | "blocked_capability" | "blocked_credentials" | "conflict" | "archived";
  syncError: string;
  createdAt: string;
  updatedAt: string;
  assignment: CrmAssignment | null;
  workOwners: CrmWorkOwner[];
  contacts?: CrmContact[];
  rowPreference?: CrmRowPreference | null;
  primaryRowPreference?: CrmPrimaryRowPreference | null;
  /** Время последнего звонка (UTC) и его исход; исход есть только у компаний со структурным итогом. */
  lastContactAt?: string | null;
  lastContactOutcome?: string | null;
};

export type CrmSyncConflict = {
  id: number;
  fieldName: string;
  baseValue: string;
  localValue: string;
  remoteValue: string;
  sourceVersion: number;
  updatedAt: string;
};

export type CrmLinkCandidate = {
  id: number;
  onecKey: string;
  name: string;
  inn: string;
  kpp: string;
};

export type CrmRowPreference = {
  tabId: number;
  clientId: number;
  colorKey: string | null;
  position: number;
  orderVersion: number;
};

export type CrmPrimaryRowPreference = {
  clientId: number;
  colorKey: string | null;
  position: number;
  orderVersion: number;
};

export type CrmPrimaryListResponse = {
  ownerId: number;
  items: CrmWorkspaceClient[];
  orderVersion: number;
};

export type CrmPrimaryArchiveClient = CrmWorkspaceClient & {
  archivedAt: string;
  archivedByUserId: number | null;
  archivedByFullName: string;
  archiveReason: string;
};

export type CrmPrimaryArchiveResponse = {
  items: CrmPrimaryArchiveClient[];
  activeCount: number;
  archivedCount: number;
};

export type CrmImportRowError = {
  sheet: "Клиенты" | "Контакты";
  row: number;
  field?: string;
  code: string;
  message: string;
};

export type CrmImportPreview = {
  ownerId: number;
  target: { tabId: number | null; newTabName: string | null };
  clientsToCreate: number;
  clientsToUpdate: number;
  unchangedClients: number;
  clientsToAssign: number;
  contactsToCreate: number;
  contactsToUpdate: number;
  duplicateConflicts: number;
  columns?: { sheet: string; source: string; recognized: boolean }[];
  skippedOneCLinked: number;
  skippedArchived: number;
  errors: CrmImportRowError[];
};

export type CrmImportResult = CrmImportPreview & {
  targetTab: { id: number; name: string; systemKind: "work" | "custom" };
};

export type CrmContact = {
  id: number;
  name: string;
  position: string;
  email: string;
  phone: string;
  isPrimary: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CrmEvent = {
  id: number;
  kind: string;
  body: string;
  authorUserId: number | null;
  /** Имя автора звонка; у записей, только что созданных на клиенте, пока нет. */
  authorName?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CrmClientNote = {
  id: number;
  body: string;
  updatedByUserId: number | null;
  createdAt: string;
  updatedAt: string;
};

export type CrmAuditAction = {
  id: number;
  actorUserId: number;
  ownerUserId: number;
  clientId: number;
  action: string;
  reason: string;
  createdAt: string;
};

export type CrmReminder = {
  id: number;
  clientId: number;
  dueAt: string;
  status: string;
  createdAt: string;
  completedAt: string;
  cancelledAt: string;
  updatedAt: string;
  clientLabel?: string;
  history?: Array<{ oldDueAt: string; newDueAt: string; createdAt: string }>;
};

export type Contract = {
  id: number;
  onecKey: string;
  counterpartyKey: string;
  organizationKey: string;
  name: string;
  contractNumber: string;
};

export type Organization = {
  id: number;
  onecKey: string;
  name: string;
  inn: string;
  kpp: string;
};

export type CommercialOffer = {
  id: number;
  number: string;
  clientSource: "onec" | "local";
  counterpartyId: number | null;
  crmClientId: number | null;
  clientName: string;
  offerDate: string;
  status: string;
  sentAt: string;
  sentTo: string;
  sourceFilename: string;
  notes: string;
  lineCount: number;
  totalAmount: number;
  createdByName: string;
  createdByUsername: string;
  createdAt: string;
  updatedAt: string;
  hasSourceFile: boolean;
  /** Заявка, из которой создано КП; у старых КП и КП из Excel — null. */
  requestId: number | null;
  requestNumber: string | null;
  /** Поля действий по КП (сервер: offer_actions). Нет у ответов старого сервера. */
  stage?: OfferStage;
  firstSentAt?: string | null;
  closure?: OfferClosure | null;
  callback?: OfferCallback | null;
  /** Последний выполненный перезвон по КП (дата завершения, исполнитель, результат). */
  lastCallback?: OfferCallback | null;
  acceptedAt?: string | null;
  canWrite?: boolean;
};

export type OfferStage = "draft" | "sent" | "accepted" | "closed";
export type CloseReason = "price" | "deadline" | "no_part" | "no_answer" | "not_fit" | "won";
export type ActionBucket = "answer_no_offer" | "offer_not_sent" | "contact_due" | "accepted_no_invoice";

/** Активный или завершённый перезвон по КП. dueAt — UTC с Z, updatedAt — наивная UTC-строка. */
export type OfferCallback = {
  id: number;
  offerId: number | null;
  dueAt: string;
  assigneeId: number;
  assigneeName: string;
  status: "active" | "completed" | "cancelled";
  result: string;
  /** Наивная UTC; есть только у выполненного перезвона. */
  completedAt?: string | null;
  updatedAt: string;
  history: { oldDueAt: string; newDueAt: string; createdAt: string }[];
};

/** Кому admin может назначить перезвон по КП (GET /api/commercial-offers/{id}/callback-assignees). */
export type OfferCallbackAssignee = { user_id: number; name: string };

/** Согласие клиента по КП (снимок выбранных строк). acceptedAt — наивная UTC-строка. */
export type OfferAcceptance = {
  id: number;
  acceptedAt: string;
  actorName: string;
  note: string;
  lineCount: number;
  offerLineCount: number;
  lines: {
    offerLineId: number; rowNo: number; article: string; name: string; qtyOffered: number; qtyAccepted: number;
    priceVat: number | null; warehouseId: number | null; warehouseName: string;
  }[];
  totalAccepted: number;
};

export type InvoiceCheckFlag = "price_changed" | "warehouse_missing" | "qty_short" | "no_data";

/** Проверка перед счётом: только чтение остатков, резервов и ответа снабжения. */
export type InvoiceCheck = {
  generatedAt: string;
  lines: {
    offerLineId: number; name: string; qtyAccepted: number; agreedPriceVat: number | null;
    warehouseId: number | null; warehouseName: string;
    currentPriceVat: number | null; warehouseQty: number | null; appReservedQty: number | null; totalStockQty: number | null;
    confirmed: "supply_answer" | "needs_check"; supplyDeliveryTime: string;
    source: string; sourceUpdatedAt: string | null; flags: InvoiceCheckFlag[];
  }[];
};

export type PaymentState = "unverified" | "expected" | "partial" | "reconciled";

export type PaymentStatus = {
  state: PaymentState;
  source: string | null;
  reason: string;
  expectedAmount: number | null;
  paidAmount: number | null;
  unmatchedReceipts: { amount: number; date: string; purpose: string }[];
};

/** Ответ /api/commercial-offers/{id}/acceptance (и accept, revoke). check приходит только при активном согласии. */
export type OfferAcceptanceState = {
  acceptance: OfferAcceptance | null;
  check: InvoiceCheck | null;
  payment: PaymentStatus;
};

export type FunnelMetricId =
  | "supply_response" | "answer_to_send" | "sent_chains" | "accepted" | "paid_conversion" | "no_next_step"
  | "loss_reasons" | "no_contact_share";

/** Метрика воронки КП. Ответ /api/crm/offer-funnel — snake_case. */
export type FunnelMetric = {
  id: FunnelMetricId;
  label: string;
  value: number | null;
  unit: "hours" | "count" | "rub" | "percent";
  median_hours?: number | null;
  avg_hours?: number | null;
  count: number;
  denominator: number | null;
  sum: number | null;
  state: "ok" | "unverified" | "no_data";
  period_basis: string;
  source: string;
  breakdown?: { key: string; label: string; count: number; sum: number }[];
};

export type FunnelItem = {
  kind: "request" | "offer" | "chain";
  request_id: number | null;
  request_number: string | null;
  offer_id: number | null;
  offer_number: string | null;
  client_name: string;
  responsible_name: string;
  at: string;
  value_hours: number | null;
  amount: number | null;
  reason: CloseReason | null;
};

export type OfferFunnel = {
  company_name: string;
  start: string;
  end: string;
  metrics: FunnelMetric[];
  coverage: {
    requests_since: string | null; request_offer_links_since: string | null; sent_offers: number;
    legacy_first_sent: number; note: string;
  };
  items?: FunnelItem[];
};

export type OfferClosure = { reason: CloseReason; note: string; closedAt: string; closedByName: string };

/** Карточка очереди «Требует действия». Ответ /api/crm/action-queue — snake_case. */
export type ActionItem = {
  key: string;
  bucket: ActionBucket;
  request: { id: number; number: string } | null;
  offer: {
    id: number; number: string; total_amount: number; stage: "draft" | "sent" | "accepted"; first_sent_at: string | null;
  } | null;
  client: { id: number | null; name: string; source: "local" | "onec" | "manual" };
  responsible: { user_id: number | null; name: string };
  due_at: string | null;
  overdue: boolean;
  urgent: boolean;
  since: string;
  callback: OfferCallback | null;
  primary_action: "create_offer" | "mark_sent" | "schedule_callback" | "callback" | "check_invoice";
  can_write: boolean;
};

/** Строка сводки «менеджер × просрочки» очереди. Приходит только администратору и наблюдателю. */
export type ResponsibleSummary = {
  user_id: number;
  name: string;
  overdue_callbacks: number;
  sent_without_contact: number;
  answers_without_offer: number;
  offers_in_work: number;
};

export type ActionQueue = {
  items: ActionItem[];
  counts: Record<ActionBucket, number> & { contact_due_urgent: number };
  stuck_count: number;
  responsibles: { user_id: number; name: string }[];
  can_filter_responsible: boolean;
  by_responsible?: ResponsibleSummary[];
  generated_at: string;
};

/** Сводка главной CRM: ответ /api/crm/home-summary. Даты недели — московские, YYYY-MM-DD, от старой к сегодняшней. */
export type CrmHomeSummary = {
  scope: "mine" | "company";
  generated_at: string;
  today: {
    calls: number; reminders_done: number; offers_sent: number; done: number; reminders_due: number; reminders_overdue: number;
  };
  week: { calls: number; calls_by_day: { date: string; count: number }[] };
  clients: { total: number; stale_30d: number; never_contacted: number };
};

export type GeneratedDocument = {
  id: number;
  documentType: "contract" | "specification";
  number: string;
  clientSource: "onec" | "local";
  counterpartyId: number | null;
  crmClientId: number | null;
  commercialOfferId: number | null;
  clientName: string;
  documentDate: string;
  status: string;
  notes: string;
  missingFields: string[];
  createdByName: string;
  createdByUsername: string;
  createdAt: string;
  updatedAt: string;
};

export type CommercialOfferLine = {
  id: number;
  offerId: number;
  rowNo: number;
  itemId: number | null;
  article: string;
  name: string;
  brand: string;
  qty: number;
  priceVat: number;
  amountVat: number;
  deliveryTime: string;
  note: string;
  warehouseId: number | null;
  warehouseName: string;
};

export type CommercialOfferDetails = {
  offer: CommercialOffer;
  lines: CommercialOfferLine[];
  emailDeliveries?: { id: number; recipient: string; actorName: string; sentAt: string }[];
};

export type ArticleOfferResolution = {
  sourceRow: number;
  article: string;
  status: 'matched' | 'not_found' | 'ambiguous' | 'zero_stock' | 'duplicate' | 'not_evaluated';
  variants: {warehouseId: number | null; warehouseName: string; physicalStock: number; price: number; offerQty: number}[];
};

export type ArticleOfferResult = {
  offer: CommercialOffer | null;
  lines: CommercialOfferLine[];
  articleResolution: ArticleOfferResolution[];
  draftLines?: (Omit<CommercialOfferDraftLine, "lineId" | "deliveryTime" | "note"> & {
    deliveryTime?: string;
    note?: string;
  })[];
  replayed: boolean;
};

export type OrderHistoryItem = {
  id: number;
  localNumber: string;
  orderDate: string;
  status: string;
  onecNumber: string;
  onecDate: string;
  totalAmount: number;
  errorMessage: string;
  counterpartyName: string;
  crmClientId: number | null;
  createdByName: string;
  createdByUsername: string;
  warehouseSummary: string;
};

export type OrderDetailLine = {
  id: number;
  itemId: number;
  quantity: number;
  price: number;
  amount: number;
  onecKey: string;
  sku: string;
  name: string;
  printName: string;
  categoryName: string;
  groupName: string;
  unitKey: string;
  unitName: string;
  warehouseId: number | null;
  warehouseName: string;
  rack: string;
  cell: string;
  locationLabel: string;
  availableQuantity: number;
};

export type OrderDetails = {
  order: OrderHistoryItem & {
    counterpartyId: number;
    contractId: number | null;
    organizationKey: string;
    organizationName: string;
    counterpartyOnecKey: string;
    counterpartyFullName: string;
    contractOnecKey: string;
    contractName: string;
    comment: string;
    onecRefKey: string;
    createdAt: string;
    updatedAt: string;
  };
  lines: OrderDetailLine[];
};

export type SystemSettings = {
  base_url: string;
  username: string;
  password: string;
  default_organization_key: string;
  sale_operation: string;
  currency_key: string;
  order_type_key: string;
  order_type_type: string;
  price_type_key: string;
  order_state_key: string;
  order_state_type: string;
  sale_unit_key: string;
  reserve_unit_key: string;
  business_operation_key: string;
  vat_rate_key: string;
  vat_percent: string;
  vat_included: string;
  sum_includes_vat: string;
  unit_type: string;
};

export type ClientDocumentAssetRole = 'requisites' | 'source_invoice' | 'attachment' | 'generated' | 'final' | 'archive' | 'contract_version';
export type ClientDocumentAsset = {
  id: number; clientId: number | null; documentId: number | null; role: ClientDocumentAssetRole;
  originalFilename: string; mediaType: string; byteSize: number; sha256: string;
  createdByUserId: number; createdByName: string; createdAt: string; version: number;
};
export type ClientStoredDocument = {
  id: number; clientId: number; documentType: 'contract' | 'specification'; number: string; documentDate: string;
  clientName: string; status: string; origin: 'legacy' | 'generated' | 'imported'; version: number;
  contractId: number | null; contractVersionId: number | null; invoiceAssetId: number | null; specSequence: number | null;
  createdAt: string; updatedAt: string; createdByUserId: number | null; createdByName: string; assets: ClientDocumentAsset[];
  missingFields?: string[];
  /** Summary contract only: false when it has no versions and its original file is not readable. */
  fileAvailable?: boolean;
};
export type ClientDocumentsSummary = {
  clientId: number; documentDisplayName: string; contract: ClientStoredDocument | null;
  documents: ClientStoredDocument[]; attachments: ClientDocumentAsset[]; stateVersion: number; nextSpecNumber: number;
};

export type DocumentAssistantKind = 'requisites' | 'contract' | 'invoice' | 'articles';
export type DocumentAssistantPayload = Record<string, unknown>;
export type DocumentAssistantJob = {
  id: string; kind: DocumentAssistantKind; clientId: number | null; assetIds: number[];
  status: 'queued' | 'running' | 'review' | 'failed' | 'confirmed'; version: number;
  result: {kind: DocumentAssistantKind; payload: DocumentAssistantPayload;
    extracted_payload?: DocumentAssistantPayload;
    provenance: {assetId: number; method: string; reviewed: boolean; reviewedByUserId?: number}[];
    missing_fields: string[]; warnings: string[];
    /** Contract only: the preamble and the signature name the position differently; the first is the default. */
    signer_position_options?: string[];
  } | null;
  missingFields: string[]; warnings: string[]; error: {code: string; message: string} | null;
  createdAt: string; updatedAt: string;
};
