'use client';

/* eslint-disable react-hooks/set-state-in-effect */

import { Table } from '@/components/ui/table';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SVGProps,
} from 'react';
import { useRouter } from 'next/navigation';
import { Download, Warehouse as WarehouseIcon } from 'lucide-react';
import { useUiTheme } from '@/hooks/use-ui-theme';

import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { RequestPicksButton, useRequestPickActions } from '@/components/requests/request-picks-sheet';
import { StockValuationEntry } from '@/components/stock/stock-valuation-entry';
import {
  ResizableTableHeader,
  useResizableColumns,
  type ResizableColumnConfig,
} from '@/components/resizable-table';
import {
  downloadClientPriceFile,
  fetchMeta,
  fetchStockCatalog,
  fetchStockItem,
  fetchSystemSettings,
  fetchWarehouses,
} from '@/lib/api';
import { pickKey } from '@/lib/request-picks';
import {
  clearStockDraftLinesFromStorage,
  loadStockDraftLinesFromStorage,
  loadStockPageStateFromStorage,
  saveDraftLinesToStorage,
  saveStockDraftLinesToStorage,
  saveStockPageStateToStorage,
  type StockPageViewState,
} from '@/lib/storage';
import {
  createLatestRequestTracker,
  ensureStockItemDetail,
  mergeCatalogPage,
  sortCatalogForExactSku,
} from '@/lib/stock-mobile';
import type {
  AppMeta,
  DraftLine,
  StockItem,
  StockSortOrder,
  SystemSettings,
  Warehouse,
  WarehouseBalance,
} from '@/lib/types';
import {
  calculateAmountWithoutVat,
  calculateVatAmount,
  parseVatPercent,
} from '@/lib/vat';

const STOCK_TABLE_COLUMNS: ResizableColumnConfig[] = [
  { key: 'sku', width: 116, minWidth: 88, compactMinWidth: 76, maxWidth: 180 },
  {
    key: 'name',
    width: 264,
    minWidth: 178,
    compactMinWidth: 146,
    maxWidth: 440,
  },
  {
    key: 'warehouse',
    width: 156,
    minWidth: 110,
    compactMinWidth: 88,
    maxWidth: 240,
  },
  {
    key: 'category',
    width: 142,
    minWidth: 96,
    compactMinWidth: 82,
    maxWidth: 220,
  },
  { key: 'stock', width: 88, minWidth: 70, compactMinWidth: 60, maxWidth: 130 },
  { key: 'price', width: 96, minWidth: 78, compactMinWidth: 70, maxWidth: 150 },
  {
    key: 'amount',
    width: 110,
    minWidth: 88,
    compactMinWidth: 78,
    maxWidth: 170,
  },
];

const GLASSY_TABLE_COLUMNS = STOCK_TABLE_COLUMNS.map(column => {
  if (column.key === 'sku') return { ...column, minWidth: 112 };
  if (column.key === 'price' || column.key === 'amount') return { ...column, minWidth: 104 };
  return column;
});

const DEFAULT_STATE: StockPageViewState = {
  searchInput: '',
  category: '',
  onlyInStock: false,
  sortOrder: 'newest',
  activeWarehouseId: null,
  page: 1,
  pageSize: 20,
  selectedItemId: null,
  selectedCatalogRowKey: null,
  selectionCleared: false,
  selectedQuantityInput: '1',
};

const CLIENT_PRICE_LABEL =
  '\u041f\u0440\u0430\u0439\u0441 \u0434\u043b\u044f \u043a\u043b\u0438\u0435\u043d\u0442\u0430';
const CLIENT_PRICE_LOADING_LABEL =
  '\u0413\u043e\u0442\u043e\u0432\u0438\u043c \u0444\u0430\u0439\u043b...';
const CLIENT_PRICE_EXPORT_ERROR =
  '\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0432\u044b\u0433\u0440\u0443\u0437\u0438\u0442\u044c \u043f\u0440\u0430\u0439\u0441 \u0434\u043b\u044f \u043a\u043b\u0438\u0435\u043d\u0442\u0430.';

export function StockPage() {
  const { isAdmin, isObserver } = useAuth();
  const { canPick: canPickForRequest, add: addRequestPick, picks: requestPicks } = useRequestPickActions();
  const warehouseSelectId = useId();
  const router = useRouter();
  const glassy = useUiTheme() === 'glassy';
  const [meta, setMeta] = useState<AppMeta | null>(null);
  const [settings, setSettings] = useState<SystemSettings | null>(null);
  const [catalog, setCatalog] = useState<StockItem[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [total, setTotal] = useState(0);

  const [page, setPage] = useState(DEFAULT_STATE.page);
  const [pageSize, setPageSize] = useState(DEFAULT_STATE.pageSize);
  const [searchInput, setSearchInput] = useState(DEFAULT_STATE.searchInput);
  const [search, setSearch] = useState(DEFAULT_STATE.searchInput);
  const [category, setCategory] = useState(DEFAULT_STATE.category);
  const [onlyInStock, setOnlyInStock] = useState(DEFAULT_STATE.onlyInStock);
  const [sortOrder, setSortOrder] = useState<StockSortOrder>(
    DEFAULT_STATE.sortOrder,
  );
  const [activeWarehouseId, setActiveWarehouseId] = useState<number | null>(
    DEFAULT_STATE.activeWarehouseId,
  );
  const [selectedItemId, setSelectedItemId] = useState<number | null>(
    DEFAULT_STATE.selectedItemId,
  );
  const [selectedCatalogRowKey, setSelectedCatalogRowKey] = useState<
    string | null
  >(DEFAULT_STATE.selectedCatalogRowKey);
  const [selectionCleared, setSelectionCleared] = useState(
    DEFAULT_STATE.selectionCleared,
  );
  const [selectedItem, setSelectedItem] = useState<StockItem | null>(null);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<number | null>(
    null,
  );
  const [selectedQuantityInput, setSelectedQuantityInput] = useState(
    DEFAULT_STATE.selectedQuantityInput,
  );
  const [draftLines, setDraftLines] = useState<DraftLine[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isExportingClientPrice, setIsExportingClientPrice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commercialOfferNotice, setCommercialOfferNotice] = useState<
    string | null
  >(null);
  const [isHydrated, setIsHydrated] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [mobileDetailItem, setMobileDetailItem] = useState<StockItem | null>(
    null,
  );
  const [isMobileDetailLoading, setIsMobileDetailLoading] = useState(false);
  const [mobileDetailError, setMobileDetailError] = useState<string | null>(
    null,
  );
  const [mobileCatalogRows, setMobileCatalogRows] = useState<StockItem[]>([]);

  const { containerRef, getWidth, onResizeStart, tableWidth } =
    useResizableColumns(
      'sm-techno-stock-table-widths-v7',
      STOCK_TABLE_COLUMNS,
      { allowTightFit: !glassy, fitColumns: glassy ? GLASSY_TABLE_COLUMNS : undefined, persistOnResizeOnly: true },
    );

  // Выделение читается через refs, чтобы клик по строке не перезапускал
  // эффект загрузки каталога целиком.
  const selectedItemIdRef = useRef<number | null>(DEFAULT_STATE.selectedItemId);
  const selectedCatalogRowKeyRef = useRef<string | null>(
    DEFAULT_STATE.selectedCatalogRowKey,
  );
  const selectionClearedRef = useRef(DEFAULT_STATE.selectionCleared);
  const catalogRequestIdRef = useRef(0);
  const detailRequestIdRef = useRef(0);
  const mobileDetailRequestTrackerRef = useRef(createLatestRequestTracker());

  useEffect(() => {
    selectedItemIdRef.current = selectedItemId;
  }, [selectedItemId]);

  useEffect(() => {
    selectedCatalogRowKeyRef.current = selectedCatalogRowKey;
  }, [selectedCatalogRowKey]);

  useEffect(() => {
    selectionClearedRef.current = selectionCleared;
  }, [selectionCleared]);

  useEffect(() => {
    const savedDraft = isObserver ? null : loadStockDraftLinesFromStorage();
    if (savedDraft) {
      setDraftLines(sanitizeDraftLines(savedDraft));
    }

    const savedState = loadStockPageStateFromStorage();
    if (savedState) {
      if (typeof savedState.searchInput === 'string') {
        setSearchInput(savedState.searchInput);
        setSearch(savedState.searchInput);
      }
      if (typeof savedState.category === 'string') {
        setCategory(savedState.category);
      }
      if (typeof savedState.onlyInStock === 'boolean') {
        setOnlyInStock(savedState.onlyInStock);
      }
      if (
        savedState.sortOrder === 'newest' ||
        savedState.sortOrder === 'oldest'
      ) {
        setSortOrder(savedState.sortOrder);
      }
      if (
        savedState.activeWarehouseId === null ||
        typeof savedState.activeWarehouseId === 'number'
      ) {
        setActiveWarehouseId(savedState.activeWarehouseId ?? null);
      }
      if (typeof savedState.page === 'number' && savedState.page > 0) {
        setPage(savedState.page);
      }
      if (typeof savedState.pageSize === 'number' && savedState.pageSize > 0) {
        setPageSize(savedState.pageSize);
      }
      if (
        savedState.selectedItemId === null ||
        typeof savedState.selectedItemId === 'number'
      ) {
        setSelectedItemId(savedState.selectedItemId ?? null);
      }
      if (
        savedState.selectedCatalogRowKey === null ||
        typeof savedState.selectedCatalogRowKey === 'string'
      ) {
        setSelectedCatalogRowKey(savedState.selectedCatalogRowKey ?? null);
      }
      if (typeof savedState.selectionCleared === 'boolean') {
        setSelectionCleared(savedState.selectionCleared);
      }
      if (typeof savedState.selectedQuantityInput === 'string') {
        setSelectedQuantityInput(savedState.selectedQuantityInput);
      }
    }

    setIsHydrated(true);
  }, [isObserver]);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }

    if (!isObserver) saveStockDraftLinesToStorage(draftLines);
  }, [draftLines, isHydrated, isObserver]);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }

    saveStockPageStateToStorage({
      searchInput,
      category,
      onlyInStock,
      sortOrder,
      activeWarehouseId,
      page,
      pageSize,
      selectedItemId,
      selectedCatalogRowKey,
      selectionCleared,
      selectedQuantityInput,
    });
  }, [
    activeWarehouseId,
    category,
    isHydrated,
    onlyInStock,
    sortOrder,
    page,
    pageSize,
    searchInput,
    selectedItemId,
    selectedCatalogRowKey,
    selectedQuantityInput,
    selectionCleared,
  ]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 180);

    return () => window.clearTimeout(timeoutId);
  }, [searchInput]);

  useEffect(() => {
    void fetchMeta()
      .then(setMeta)
      .catch(() => {
        setError('Не удалось загрузить данные приложения.');
      });

    if (isAdmin || isObserver) {
      void fetchSystemSettings()
        .then(setSettings)
        .catch(() => {
          setSettings(null);
        });
    }

    void fetchWarehouses()
      .then(setWarehouses)
      .catch(() => {
        setWarehouses([]);
      });
  }, [isAdmin, isObserver]);

  useEffect(() => {
    if (activeWarehouseId === null) {
      return;
    }

    if (!warehouses.some((warehouse) => warehouse.id === activeWarehouseId)) {
      setActiveWarehouseId(null);
    }
  }, [activeWarehouseId, warehouses]);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }

    let cancelled = false;
    const catalogRequestId = ++catalogRequestIdRef.current;

    setIsLoading(true);
    setError(null);

    void fetchStockCatalog({
      search,
      category,
      warehouseId: activeWarehouseId,
      onlyInStock,
      page,
      pageSize,
      sortOrder,
    })
      .then(async (response) => {
        if (cancelled || catalogRequestId !== catalogRequestIdRef.current) {
          return;
        }

        setCatalog(response.items);
        setMobileCatalogRows((current) =>
          page === 1
            ? response.items
            : mergeCatalogPage(current, response.items, getCatalogRowKey),
        );
        setCategories(response.categories);
        setTotal(response.total);

        if (response.items.length === 0) {
          if (selectedItemIdRef.current !== null) {
            const persisted = await fetchStockItem(selectedItemIdRef.current);
            if (!cancelled && catalogRequestId === catalogRequestIdRef.current) {
              setSelectedItem(persisted);
              if (!persisted) {
                setSelectedItemId(null);
                setSelectedCatalogRowKey(null);
              }
            }
          } else {
            setSelectedItem(null);
          }
          return;
        }

        if (selectedItemIdRef.current === null) {
          if (selectionClearedRef.current) {
            setSelectedItem(null);
            return;
          }

          const firstItem = response.items[0];
          setSelectedItemId(firstItem.id);
          setSelectedCatalogRowKey(getCatalogRowKey(firstItem));
          setSelectedItem(firstItem);
          setSelectedWarehouseId(firstItem.rowWarehouseId ?? activeWarehouseId);
          return;
        }

        const matched =
          response.items.find(
            (item) =>
              getCatalogRowKey(item) === selectedCatalogRowKeyRef.current,
          ) ??
          response.items.find((item) => item.id === selectedItemIdRef.current);
        if (matched) {
          setSelectedItemId(matched.id);
          setSelectedCatalogRowKey(getCatalogRowKey(matched));
          setSelectedItem(matched);
          const detailRequestId = ++detailRequestIdRef.current;
          void fetchStockItem(matched.id)
            .then((detailedItem) => {
              if (
                !cancelled &&
                detailRequestId === detailRequestIdRef.current &&
                detailedItem
              ) {
                setSelectedItem(detailedItem);
              }
            })
            .catch(() => {
              // Keep the lightweight catalog row when details cannot be refreshed.
            });
          return;
        }

        const persisted = await fetchStockItem(selectedItemIdRef.current);
        if (!cancelled && catalogRequestId === catalogRequestIdRef.current) {
          setSelectedItem(persisted);
          if (!persisted) {
            setSelectedItemId(null);
            setSelectedCatalogRowKey(null);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('Не удалось загрузить список остатков.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeWarehouseId,
    category,
    isHydrated,
    onlyInStock,
    page,
    pageSize,
    retryKey,
    search,
    sortOrder,
  ]);

  const selectedWarehouseOptions = useMemo(
    () => getWarehouseOptions(selectedItem, activeWarehouseId),
    [activeWarehouseId, selectedItem],
  );

  useEffect(() => {
    if (!selectedItem) {
      setSelectedWarehouseId(null);
      return;
    }

    if (selectedWarehouseOptions.length === 0) {
      setSelectedWarehouseId(null);
      return;
    }

    if (
      selectedWarehouseId !== null &&
      selectedWarehouseOptions.some(
        (warehouse) => warehouse.warehouseId === selectedWarehouseId,
      )
    ) {
      return;
    }

    const draftMatch = draftLines.find(
      (line) =>
        line.itemId === selectedItem.id &&
        selectedWarehouseOptions.some(
          (warehouse) => warehouse.warehouseId === line.warehouseId,
        ),
    );

    if (draftMatch) {
      setSelectedWarehouseId(draftMatch.warehouseId);
      return;
    }

    const preferredWarehouse = pickPreferredWarehouse(
      selectedItem,
      activeWarehouseId,
    );
    setSelectedWarehouseId(
      preferredWarehouse?.warehouseId ??
        selectedWarehouseOptions[0]?.warehouseId ??
        null,
    );
  }, [
    activeWarehouseId,
    draftLines,
    selectedItem,
    selectedWarehouseId,
    selectedWarehouseOptions,
  ]);

  const selectedWarehouseBalance = useMemo(() => {
    if (!selectedItem || selectedWarehouseId === null) {
      return null;
    }

    return (
      selectedWarehouseOptions.find(
        (warehouse) => warehouse.warehouseId === selectedWarehouseId,
      ) ?? null
    );
  }, [selectedItem, selectedWarehouseId, selectedWarehouseOptions]);

  const selectedLineKey = useMemo(() => {
    if (!selectedItem || selectedWarehouseId === null) {
      return null;
    }

    return buildDraftLineKey(selectedItem.id, selectedWarehouseId);
  }, [selectedItem, selectedWarehouseId]);

  const selectedDraftLine = useMemo(() => {
    if (!selectedLineKey) {
      return null;
    }

    return draftLines.find((line) => line.lineId === selectedLineKey) ?? null;
  }, [draftLines, selectedLineKey]);

  useEffect(() => {
    if (!selectedItem) {
      setSelectedQuantityInput('1');
      return;
    }

    if (selectedDraftLine) {
      setSelectedQuantityInput(formatQuantityInput(selectedDraftLine.quantity));
      return;
    }

    // Каталог без складов (SIRNICE): остатка нет, но «В заявку» работает, поэтому количество по умолчанию 1.
    const nextQuantity =
      getAvailableUnits(selectedWarehouseBalance?.quantity ?? 0) > 0 ||
      selectedWarehouseOptions.length === 0
        ? 1
        : 0;
    setSelectedQuantityInput(formatQuantityInput(nextQuantity));
  }, [selectedDraftLine, selectedItem, selectedWarehouseBalance, selectedWarehouseOptions.length]);

  const vatPercent = useMemo(
    () => parseVatPercent(settings?.vat_percent),
    [settings?.vat_percent],
  );
  const pricesIncludeVat = settings
    ? settings.vat_included === '1' && settings.sum_includes_vat === '1'
    : true;

  const totals = useMemo(() => {
    const positions = draftLines.length;
    const quantity = draftLines.reduce((sum, line) => sum + line.quantity, 0);
    const grossAmount = draftLines.reduce(
      (sum, line) => sum + line.price * line.quantity,
      0,
    );
    const vatAmount = calculateVatAmount(grossAmount, vatPercent, {
      includedInPrice: pricesIncludeVat,
    });
    const amountWithoutVat = calculateAmountWithoutVat(
      grossAmount,
      vatPercent,
      {
        includedInPrice: pricesIncludeVat,
      },
    );

    return {
      positions,
      quantity,
      grossAmount,
      vatAmount,
      amountWithoutVat,
    };
  }, [draftLines, pricesIncludeVat, vatPercent]);

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const mobileCatalog = useMemo(
    () => sortCatalogForExactSku(mobileCatalogRows, search),
    [mobileCatalogRows, search],
  );

  useEffect(() => {
    if (page > pageCount) {
      setPage(pageCount);
    }
  }, [page, pageCount]);

  const catalogCount = meta?.catalogCount ?? total;
  const priceLoaded = Boolean(meta?.priceLoaded);
  const selectedAvailableQuantity = getAvailableUnits(
    selectedWarehouseBalance?.quantity ?? 0,
  );
  const selectedQuantityParsed = parseQuantityInput(selectedQuantityInput);
  const selectedQuantityIsValid =
    Number.isFinite(selectedQuantityParsed) && selectedQuantityParsed > 0;
  const selectedQuantityWithinStock =
    selectedQuantityIsValid &&
    selectedQuantityParsed <= selectedAvailableQuantity;
  // «В заявку»: остаток не ограничивает выбор (панель предупредит), у каталога без складов склад не нужен.
  const canAddSelectedToRequest =
    Boolean(selectedItem) &&
    selectedQuantityIsValid &&
    (Boolean(selectedWarehouseBalance) || selectedWarehouseOptions.length === 0);
  const canAddSelectedItem =
    Boolean(selectedItem) &&
    Boolean(selectedWarehouseBalance) &&
    selectedAvailableQuantity > 0 &&
    selectedQuantityWithinStock;

  const selectedWarehouseName =
    selectedWarehouseBalance?.warehouseName ??
    (activeWarehouseId !== null
      ? (warehouses.find((warehouse) => warehouse.id === activeWarehouseId)
          ?.name ?? 'Склад')
      : 'Выберите склад');

  const activeWarehouseName = useMemo(() => {
    if (activeWarehouseId === null) {
      return 'Все склады';
    }

    return (
      warehouses.find((warehouse) => warehouse.id === activeWarehouseId)
        ?.name ?? 'Выбранный склад'
    );
  }, [activeWarehouseId, warehouses]);

  const handleClientPriceExport = async () => {
    if (!priceLoaded || isExportingClientPrice) {
      return;
    }

    setError(null);
    setIsExportingClientPrice(true);
    try {
      await downloadClientPriceFile({
        search,
        category,
        warehouseId: activeWarehouseId,
        onlyInStock,
      });
    } catch (downloadError) {
      setError(
        downloadError instanceof Error
          ? downloadError.message
          : CLIENT_PRICE_EXPORT_ERROR,
      );
    } finally {
      setIsExportingClientPrice(false);
    }
  };

  const setAndPersistDraftLines = (
    updater: DraftLine[] | ((previous: DraftLine[]) => DraftLine[]),
  ) => {
    setDraftLines((previous) => {
      const next =
        typeof updater === 'function'
          ? (updater as (previous: DraftLine[]) => DraftLine[])(previous)
          : updater;
      saveStockDraftLinesToStorage(next);
      return next;
    });
  };

  const handleOpenInvoice = () => {
    saveDraftLinesToStorage(draftLines);
    clearStockDraftLinesFromStorage();
    setDraftLines([]);
    router.push('/work-with-invoice');
  };

  const selectItem = (item: StockItem) => {
    setSelectedItemId(item.id);
    setSelectedCatalogRowKey(getCatalogRowKey(item));
    setSelectedItem(item);
    setSelectedWarehouseId(item.rowWarehouseId ?? activeWarehouseId);
    setSelectionCleared(false);

    void fetchStockItem(item.id).then((detailedItem) => {
      if (detailedItem) {
        setSelectedItem(detailedItem);
      }
    });
  };

  const openMobileItem = (item: StockItem) => {
    setSelectedItemId(item.id);
    setSelectedCatalogRowKey(getCatalogRowKey(item));
    setSelectedItem(item);
    setSelectedWarehouseId(item.rowWarehouseId ?? activeWarehouseId);
    setSelectionCleared(false);
    setMobileDetailItem(item);
    setMobileDetailError(null);
    setIsMobileDetailLoading(true);
    const requestId = mobileDetailRequestTrackerRef.current.begin();

    void fetchStockItem(item.id)
      .then((detailedItem) => {
        const itemDetail = ensureStockItemDetail(detailedItem);
        if (mobileDetailRequestTrackerRef.current.isCurrent(requestId)) {
          setSelectedItem(itemDetail);
          setMobileDetailItem(itemDetail);
        }
      })
      .catch((detailError: unknown) => {
        if (mobileDetailRequestTrackerRef.current.isCurrent(requestId)) {
          setMobileDetailError(
            detailError instanceof Error
              ? detailError.message
              : 'Не удалось загрузить остатки по складам.',
          );
        }
      })
      .finally(() => {
        if (mobileDetailRequestTrackerRef.current.isCurrent(requestId)) {
          setIsMobileDetailLoading(false);
        }
      });
  };

  const clearSelection = () => {
    setSelectedItemId(null);
    setSelectedCatalogRowKey(null);
    setSelectedItem(null);
    setSelectedWarehouseId(null);
    setSelectedQuantityInput('1');
    setSelectionCleared(true);
  };

  const updateDraftLine = (
    item: StockItem,
    warehouse: WarehouseBalance,
    quantity: number | string,
  ) => {
    const safeQuantity = clampQuantity(quantity, warehouse.quantity);
    const lineId = buildDraftLineKey(item.id, warehouse.warehouseId);

    setAndPersistDraftLines((previous) => {
      if (safeQuantity <= 0) {
        return previous.filter((line) => line.lineId !== lineId);
      }

      const nextLine: DraftLine = {
        lineId,
        itemId: item.id,
        sku: item.sku,
        name: item.name,
        categoryName: item.categoryName,
        price: item.price,
        quantity: safeQuantity,
        available: item.quantity,
        warehouseId: warehouse.warehouseId,
        warehouseName: warehouse.warehouseName,
        rack: warehouse.rack,
        cell: warehouse.cell,
        locationLabel: warehouse.locationLabel,
        availableOnWarehouse: warehouse.quantity,
      };

      const existing = previous.find((line) => line.lineId === lineId);
      if (existing) {
        return previous.map((line) =>
          line.lineId === lineId ? nextLine : line,
        );
      }

      return [...previous, nextLine];
    });
  };

  const addSelectedItemToRequestPicks = () => {
    if (!selectedItem || !canPickForRequest || !canAddSelectedToRequest) {
      return;
    }

    const warehouse = selectedWarehouseBalance;
    addRequestPick({
      key: pickKey(selectedItem.id, warehouse?.warehouseId ?? null),
      source: warehouse ? 'stock' : 'catalog',
      itemId: selectedItem.id,
      warehouseId: warehouse?.warehouseId ?? null,
      warehouseName: warehouse?.warehouseName ?? '',
      article: selectedItem.sku,
      name: selectedItem.printName || selectedItem.name,
      brand: selectedItem.categoryName || selectedItem.groupName || '',
      qty: selectedQuantityParsed,
      priceVat: warehouse?.price ?? selectedItem.price,
      stockQty: warehouse ? warehouse.quantity : null,
    });
    setError(null);
    setCommercialOfferNotice(
      `Позиция "${selectedItem.printName || selectedItem.name}" добавлена в выбранные позиции для заявки.`,
    );
  };

  // Телефон: «В заявку» в карточке товара. Склад выбирается строкой, у каталога без складов — одна кнопка.
  const addMobileItemToRequestPicks = (
    item: StockItem,
    warehouse: StockItem['warehouses'][number] | null,
  ) => {
    addRequestPick({
      key: pickKey(item.id, warehouse?.warehouseId ?? null),
      source: warehouse ? 'stock' : 'catalog',
      itemId: item.id,
      warehouseId: warehouse?.warehouseId ?? null,
      warehouseName: warehouse?.warehouseName ?? '',
      article: item.sku,
      name: item.printName || item.name,
      brand: item.categoryName || item.groupName || '',
      qty: 1,
      priceVat: warehouse?.price ?? item.price,
      stockQty: warehouse ? warehouse.quantity : null,
    }, { onlyIfMissing: true });
  };

  const removeDraftLine = (lineId: string) => {
    setAndPersistDraftLines((previous) =>
      previous.filter((line) => line.lineId !== lineId),
    );
  };

  const selectedItemTotalInDraft = useMemo(() => {
    if (!selectedItem) {
      return 0;
    }

    return draftLines
      .filter((line) => line.itemId === selectedItem.id)
      .reduce((sum, line) => sum + line.quantity, 0);
  }, [draftLines, selectedItem]);

  const renderTableBody = () => {
    if (!priceLoaded) {
      return (
        <EmptyStateCard
          icon={<PackageIcon className="h-5 w-5 stroke-[1.8]" />}
          title="Прайс не загружен"
          description="Сначала загрузите локальный прайс. После этого здесь появятся позиции для быстрого поиска."
          actionLabel="Перейти к прайсу"
          onAction={() => router.push('/work-with-price')}
        />
      );
    }

    if (isLoading && catalog.length === 0) {
      return <TableSkeleton />;
    }

    if (!isLoading && catalog.length === 0) {
      return (
        <EmptyStateCard
          icon={<SearchIcon className="h-5 w-5 stroke-[1.8]" />}
          title="Ничего не найдено"
          description="Попробуйте изменить запрос, выбрать другую категорию или снять фильтр по наличию."
        />
      );
    }

    return (
      <Table unstyled
        className="min-w-full table-fixed border-separate border-spacing-0"
        style={{ width: tableWidth }}
      >
        <colgroup>
          {STOCK_TABLE_COLUMNS.map((column) => (
            <col key={column.key} style={{ width: getWidth(column.key) }} />
          ))}
        </colgroup>
        <thead>
          <tr className="bg-[#FAFBFD] text-left text-[10px] text-[var(--text-secondary)]">
            <ResizableTableHeader
              columnKey="sku"
              label="Артикул"
              onResizeStart={onResizeStart}
              className="px-3 py-2 font-semibold"
            />
            <ResizableTableHeader
              columnKey="name"
              label="Наименование"
              onResizeStart={onResizeStart}
              className="px-3 py-2 font-semibold"
            />
            <ResizableTableHeader
              columnKey="warehouse"
              label="Склад"
              onResizeStart={onResizeStart}
              className="px-3 py-2 font-semibold"
            />
            <ResizableTableHeader
              columnKey="category"
              label="Категория"
              onResizeStart={onResizeStart}
              className="px-3 py-2 font-semibold"
            />
            <ResizableTableHeader
              columnKey="stock"
              label="Остаток"
              onResizeStart={onResizeStart}
              className="px-3 py-2 font-semibold"
            />
            <ResizableTableHeader
              columnKey="price"
              label="Цена"
              onResizeStart={onResizeStart}
              className="px-3 py-2 font-semibold"
            />
            <ResizableTableHeader
              columnKey="amount"
              label="Сумма"
              onResizeStart={onResizeStart}
              className="px-3 py-2 font-semibold"
            />
          </tr>
        </thead>
        <tbody>
          {catalog.map((item) => {
            const rowKey = getCatalogRowKey(item);
            const isSelected = selectedCatalogRowKey === rowKey;
            const rowLocationLabel = item.rowLocationLabel?.trim() || '';
            const rowWarehouseId = item.rowWarehouseId;
            const rowLines =
              rowWarehouseId !== null
                ? draftLines.filter(
                    (line) =>
                      line.lineId ===
                      buildDraftLineKey(item.id, rowWarehouseId),
                  )
                : draftLines.filter((line) => line.itemId === item.id);
            const itemLineCount = rowLines.length;
            const itemDraftQuantity = rowLines.reduce(
              (sum, line) => sum + line.quantity,
              0,
            );
            const availableUnits = getCatalogRowAvailableUnits(item);
            const hasStock = availableUnits > 0;

            return (
              <tr
                key={rowKey}
                aria-selected={isSelected}
                data-in-draft={itemLineCount > 0 ? "" : undefined}
                onClick={() =>
                  isSelected ? clearSelection() : selectItem(item)
                }
                className={[
                  'cursor-pointer transition-colors duration-200',
                  isSelected
                    ? 'bg-[#FFF8D9] shadow-[inset_3px_0_0_#FFC400]'
                    : itemLineCount > 0
                      ? 'bg-[#F3FBF6] shadow-[inset_3px_0_0_#16A34A]'
                      : 'bg-white hover:bg-[#F8FBFF]',
                ].join(' ')}
              >
                <td
                  className={[
                    'border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] font-semibold tabular-nums',
                    item.isLinkedToOneC
                      ? 'text-[var(--stock-ok)]'
                      : 'text-[var(--text-primary)]',
                  ].join(' ')}
                >
                  <div className="flex items-center gap-2">
                    <SelectionMarker
                      selected={isSelected}
                      inDraft={itemLineCount > 0}
                    />
                    <span className="truncate" title={item.sku || undefined}>{item.sku || '-'}</span>
                  </div>
                </td>
                <td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] text-[var(--text-primary)]">
                  <div className="min-w-0">
                    <div className="app-table-item-name line-clamp-2 font-medium">
                      {item.name}
                    </div>
                    {itemLineCount > 0 ? (
                      <div className="mt-0.5 text-[10px] text-[var(--stock-ok)]">
                        Уже в счете: {itemDraftQuantity} шт.
                      </div>
                    ) : null}
                  </div>
                </td>
                <td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] text-[var(--text-secondary)]">
                  <span
                    className="block"
                    title={
                      rowLocationLabel
                        ? `${formatWarehouseLabel(item, activeWarehouseName, activeWarehouseId)} · ${rowLocationLabel}`
                        : item.warehouseSummary ||
                          formatWarehouseLabel(
                            item,
                            activeWarehouseName,
                            activeWarehouseId,
                          )
                    }
                  >
                    <span className="line-clamp-1">
                      {formatWarehouseLabel(
                        item,
                        activeWarehouseName,
                        activeWarehouseId,
                      )}
                    </span>
                    {rowLocationLabel ? (
                      <span className="mt-0.5 block truncate text-[9px] text-[var(--text-secondary)]">
                        {rowLocationLabel}
                      </span>
                    ) : null}
                  </span>
                </td>
                <td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] text-[var(--text-secondary)]">
                  {item.categoryName || '-'}
                </td>
                <td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] font-semibold tabular-nums">
                  <span
                    className={
                      hasStock
                        ? 'text-[var(--stock-ok)]'
                        : 'text-[var(--stock-empty)]'
                    }
                  >
                    {formatStockUnits(availableUnits)}
                  </span>
                </td>
                <td className="stock-currency border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] font-semibold tabular-nums text-[var(--text-primary)]">
                  {formatMoney(item.price)}
                </td>
                <td className="stock-currency border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] font-semibold tabular-nums text-[var(--text-primary)]">
                  {formatMoney(item.price * availableUnits)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    );
  };

  const renderMobileResults = () => {
    if (!priceLoaded) {
      return (
        <EmptyStateCard
          icon={<PackageIcon className="h-5 w-5 stroke-[1.8]" />}
          title="Прайс не загружен"
          description="Сначала загрузите локальный прайс. После этого здесь появятся позиции для быстрого поиска."
          actionLabel="Перейти к прайсу"
          onAction={() => router.push('/work-with-price')}
        />
      );
    }

    if (isLoading && catalog.length === 0) {
      return <MobileStockSkeleton />;
    }

    if (error && catalog.length === 0) {
      return (
        <EmptyStateCard
          icon={<PackageIcon className="h-5 w-5 stroke-[1.8]" />}
          title={error}
          description="Не удалось обновить остатки. Проверьте подключение и повторите запрос."
          actionLabel="Повторить"
          onAction={() => setRetryKey((current) => current + 1)}
        />
      );
    }

    if (!isLoading && catalog.length === 0) {
      return (
        <EmptyStateCard
          icon={<SearchIcon className="h-5 w-5 stroke-[1.8]" />}
          title="Ничего не найдено"
          description="Проверьте артикул или название."
        />
      );
    }

    return (
      <MobileStockResults catalog={mobileCatalog} onOpenItem={openMobileItem} selectedRowKey={selectedCatalogRowKey} />
    );
  };

  return (
    <AppShell>
      <div className="stock-workspace flex flex-col gap-2.5">
        <header className="stock-heading app-feature-heading flex flex-wrap items-start justify-between gap-2">
          <div className="max-w-[38rem]">
            <h1 className="text-[var(--text-primary)]">
              Остатки
            </h1>
            <p className="mt-1 hidden text-[11px] leading-[17px] text-[var(--text-secondary)] md:block">
              Быстрый поиск по прайсу и добавление позиций в счет клиента без
              лишних переходов.
            </p>
          </div>

          <div className="hidden min-h-[34px] w-full items-center gap-2 rounded-[14px] border border-[var(--border-color)] bg-white px-3 py-1.5 shadow-[0_10px_24px_rgba(7,22,46,0.06)] md:inline-flex md:w-auto md:min-w-[196px]">
            <span
              className={`h-2 w-2 rounded-full ${
                priceLoaded ? 'bg-[var(--stock-ok)]' : 'bg-[var(--stock-empty)]'
              }`}
            />
            <div className="min-w-0 flex-1 text-[11px] font-semibold text-[var(--text-primary)]">
              {priceLoaded ? 'Прайс загружен' : 'Прайс не загружен'}
            </div>
            <div className="h-4 w-px bg-[var(--border-color)]" />
            <div className="text-[11px] tabular-nums text-[var(--text-secondary)]">
              {catalogCount}{' '}
              {pluralizeWord(catalogCount, 'позиция', 'позиции', 'позиций')}
            </div>
          </div>
        </header>

        {!isObserver && (
          <div className="flex justify-end max-md:sticky max-md:top-2 max-md:z-20 max-md:self-end">
            <RequestPicksButton stockMobile />
          </div>
        )}
        {!isObserver && <StockValuationEntry />}

        <div className="stock-mobile md:hidden">
          <section className="stock-filters app-catalog-filters app-surface rounded-[18px] bg-white p-3 shadow-[0_10px_24px_rgba(7,22,46,0.06)]">
            <div className="relative">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]">
                <SearchIcon className="h-5 w-5 stroke-[2]" />
              </span>
              <input
                aria-label="Поиск по артикулу или названию"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Поиск по артикулу или названию"
                className="h-[52px] w-full rounded-[14px] border border-[var(--border-color)] bg-white pl-12 pr-12 text-[16px] text-[var(--text-primary)] outline-none transition-all duration-200 placeholder:text-[#94A3B8] focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_4px_rgba(255,196,0,0.12)]"
              />
              {searchInput ? (
                <button
                  type="button"
                  aria-label="Очистить поиск"
                  onClick={() => setSearchInput('')}
                  className="absolute right-2.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[22px] leading-none text-[var(--text-secondary)] transition hover:bg-[#F1F5F9]"
                >
                  ×
                </button>
              ) : null}
            </div>
            <div className="stock-filter-fields mt-3 grid grid-cols-[minmax(112px,1.25fr)_minmax(72px,0.75fr)_auto] items-center gap-2">
              {(glassy || category) && <select
                aria-label="Категория"
                value={category}
                onChange={(event) => {
                  setCategory(event.target.value);
                  setPage(1);
                }}
                className="stock-mobile-category col-span-full h-11 min-w-0 rounded-[12px] border border-[var(--border-color)] bg-white px-2 text-[12px] font-medium text-[var(--text-primary)]"
              >
                <option value="">Все категории</option>
                {category && !categories.includes(category) && <option value={category}>{category}</option>}
                {categories.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
              </select>}
              <select
                aria-label="Склад"
                value={activeWarehouseId ?? ''}
                onChange={(event) => {
                  setActiveWarehouseId(
                    event.target.value ? Number(event.target.value) : null,
                  );
                  setPage(1);
                }}
                className="h-11 min-w-0 rounded-[12px] border border-[var(--border-color)] bg-white px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none transition-all duration-200 focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_3px_rgba(255,196,0,0.12)]"
              >
                <option value="">Все склады</option>
                {warehouses.map((warehouse) => (
                  <option key={warehouse.id} value={warehouse.id}>
                    {warehouse.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Сортировка товаров"
                value={sortOrder}
                onChange={(event) => {
                  setSortOrder(event.target.value as StockSortOrder);
                  setPage(1);
                }}
                className="h-11 min-w-0 rounded-[12px] border border-[var(--border-color)] bg-white px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none transition-all duration-200 focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_3px_rgba(255,196,0,0.12)]"
              >
                <option value="newest">Новые</option>
                <option value="oldest">Старые</option>
              </select>

              <label className="flex h-11 shrink-0 items-center gap-1.5 rounded-[12px] border border-[var(--border-color)] bg-white px-2.5 text-[12px] font-medium whitespace-nowrap text-[var(--text-primary)] transition-all duration-200 focus-within:border-[var(--brand-yellow)] focus-within:shadow-[0_0_0_3px_rgba(255,196,0,0.12)]">
                <input
                  aria-label="Только в наличии"
                  type="checkbox"
                  checked={onlyInStock}
                  onChange={(event) => {
                    setOnlyInStock(event.target.checked);
                    setPage(1);
                  }}
                  className="h-4 w-4 rounded border-[var(--border-color)] accent-[var(--brand-yellow)]"
                />
                <span className="max-[359px]:hidden">В наличии</span>
              </label>
            </div>
            <div className="stock-mobile-export mt-3 border-t border-[var(--border-color)] pt-3">
              <button
                type="button"
                onClick={() => {
                  void handleClientPriceExport();
                }}
                disabled={!priceLoaded || isExportingClientPrice}
                aria-busy={isExportingClientPrice}
                aria-describedby="mobile-client-price-hint"
                className="app-glassy-action flex min-h-12 w-full items-center justify-center gap-2 rounded-[12px] border border-[var(--border-color)] bg-white px-4 py-3 text-[14px] font-semibold leading-5 text-[var(--brand-dark)] transition-colors hover:bg-[#FFF8D9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-dark)] active:bg-[#FFF3BD] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <DocumentIcon aria-hidden="true" className="app-classic-only h-5 w-5 shrink-0 stroke-[1.8]" />
                <Download aria-hidden="true" size={20} className="app-glassy-only shrink-0" />
                {isExportingClientPrice
                  ? CLIENT_PRICE_LOADING_LABEL
                  : CLIENT_PRICE_LABEL}
              </button>
              <p id="mobile-client-price-hint" className="mt-2 text-center text-[12px] leading-4 text-[var(--text-secondary)]">
                Excel с учётом выбранных фильтров
              </p>
            </div>
          </section>

          <section className="mt-3">{renderMobileResults()}</section>

          {priceLoaded && !isLoading && mobileCatalogRows.length < total ? (
            <button data-app-action="secondary"
              type="button"
              onClick={() => setPage((current) => current + 1)}
              className="mt-3 flex h-11 w-full items-center justify-center rounded-[14px] border border-[var(--border-color)] bg-white text-[14px] font-semibold text-[var(--brand-dark)] shadow-[0_8px_20px_rgba(7,22,46,0.06)]"
            >
              Показать ещё
            </button>
          ) : null}

          {error && catalog.length > 0 ? (
            <div className="mt-3 rounded-[14px] border border-[#F9D4D4] bg-[#FEF2F2] px-4 py-3 text-[13px] text-[var(--stock-empty)]">
              <p>{error}</p>
              <button
                type="button"
                onClick={() => setRetryKey((current) => current + 1)}
                className="mt-2 font-semibold underline underline-offset-2"
              >
                Повторить
              </button>
            </div>
          ) : null}
        </div>

        <div className="stock-desktop hidden gap-2.5 md:grid xl:grid-cols-[minmax(0,1fr)_280px] xl:items-start 2xl:grid-cols-[minmax(0,1fr)_312px]">
          <div className="stock-catalog min-w-0 space-y-2.5">
            <section className="stock-filters app-catalog-filters app-surface rounded-[16px] bg-white p-2.5 shadow-[0_10px_24px_rgba(7,22,46,0.06)]">
              <div className="stock-filter-fields grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(164px,210px)] lg:grid-cols-[minmax(180px,1fr)_minmax(136px,164px)_minmax(136px,164px)_minmax(136px,164px)_132px_188px]">
                <div className="relative">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]">
                    <SearchIcon className="h-3.5 w-3.5 stroke-[2]" />
                  </span>
                  <input
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    placeholder="Поиск по артикулу или названию"
                    className="h-[36px] w-full rounded-[12px] border border-[var(--border-color)] bg-white pl-[38px] pr-3.5 text-[11px] text-[var(--text-primary)] outline-none transition-all duration-200 placeholder:text-[#94A3B8] focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_3px_rgba(255,196,0,0.12)]"
                  />
                </div>

                <select
                  value={category}
                  onChange={(event) => {
                    setCategory(event.target.value);
                    setPage(1);
                  }}
                  className="h-[36px] rounded-[12px] border border-[var(--border-color)] bg-white px-3 text-[10.5px] font-medium text-[var(--text-primary)] outline-none transition-all duration-200 focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_3px_rgba(255,196,0,0.12)]"
                >
                  <option value="">Все категории</option>
                  {categories.map((entry) => (
                    <option key={entry} value={entry}>
                      {entry}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Склад"
                  value={activeWarehouseId ?? ''}
                  onChange={(event) => {
                    setActiveWarehouseId(
                      event.target.value ? Number(event.target.value) : null,
                    );
                    setPage(1);
                  }}
                  className="h-[36px] rounded-[12px] border border-[var(--border-color)] bg-white px-3 text-[10.5px] font-medium text-[var(--text-primary)] outline-none transition-all duration-200 focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_3px_rgba(255,196,0,0.12)]"
                >
                  <option value="">Все склады</option>
                  {warehouses.map((warehouse) => (
                    <option key={warehouse.id} value={warehouse.id}>
                      {warehouse.name}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Сортировка товаров"
                  value={sortOrder}
                  onChange={(event) => {
                    setSortOrder(event.target.value as StockSortOrder);
                    setPage(1);
                  }}
                  className="h-[36px] rounded-[12px] border border-[var(--border-color)] bg-white px-3 text-[10.5px] font-medium text-[var(--text-primary)] outline-none transition-all duration-200 focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_3px_rgba(255,196,0,0.12)]"
                >
                  <option value="newest">Сначала новые</option>
                  <option value="oldest">Сначала старые</option>
                </select>

                <label className="flex h-[36px] items-center gap-2 rounded-[12px] border border-[var(--border-color)] bg-white px-2.5 text-[10px] font-medium text-[var(--text-primary)] transition-all duration-200 focus-within:border-[var(--brand-yellow)] focus-within:shadow-[0_0_0_3px_rgba(255,196,0,0.12)]">
                  <input
                    type="checkbox"
                    checked={onlyInStock}
                    onChange={(event) => {
                      setOnlyInStock(event.target.checked);
                      setPage(1);
                    }}
                    className="h-3.5 w-3.5 rounded border-[var(--border-color)] accent-[var(--brand-yellow)]"
                  />
                  Только в наличии
                </label>

                <button
                  type="button"
                  onClick={() => {
                    void handleClientPriceExport();
                  }}
                  disabled={!priceLoaded || isExportingClientPrice}
                  className="app-action-button app-action-button--lg"
                >
                  <DocumentIcon className="app-classic-only h-3.5 w-3.5 stroke-[2]" />
                  <Download aria-hidden="true" size={16} className="app-glassy-only shrink-0" />
                  {isExportingClientPrice
                    ? CLIENT_PRICE_LOADING_LABEL
                    : CLIENT_PRICE_LABEL}
                </button>
              </div>
            </section>
            <section className="stock-table app-work-table app-surface rounded-[16px] bg-white p-2 shadow-[0_10px_24px_rgba(7,22,46,0.06)]">
              <div
                ref={containerRef}
                className="app-work-table-viewport max-h-[calc(100dvh-9rem)] overflow-auto rounded-[14px] border border-[var(--border-color)] bg-white"
              >
                {renderTableBody()}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-secondary)] min-[980px]:justify-between">
                <div>
                  Показано {catalog.length} из {total}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-app-action="secondary"
                    disabled={page <= 1}
                    onClick={() =>
                      setPage((current) => Math.max(1, current - 1))
                    }
                    className="flex h-7 w-7 items-center justify-center rounded-[10px] border border-[var(--border-color)] bg-white text-[var(--text-primary)] transition hover:bg-[#F8FAFD] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    ‹
                  </button>
                  <div className="flex h-7 min-w-[30px] items-center justify-center rounded-[10px] bg-[var(--brand-dark)] px-2 text-[10px] font-semibold text-white">
                    {page}
                  </div>
                  <button
                    type="button"
                    data-app-action="secondary"
                    disabled={page >= pageCount}
                    onClick={() =>
                      setPage((current) => Math.min(pageCount, current + 1))
                    }
                    className="flex h-7 w-7 items-center justify-center rounded-[10px] border border-[var(--border-color)] bg-white text-[var(--text-primary)] transition hover:bg-[#F8FAFD] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    ›
                  </button>
                </div>
                <label className="flex items-center gap-2">
                  <span>Строк на странице</span>
                  <select
                    value={pageSize}
                    onChange={(event) => {
                      const nextPageSize = Number.parseInt(
                        event.target.value,
                        10,
                      );
                      setPageSize(nextPageSize);
                      setPage(1);
                    }}
                    className="h-7 rounded-[10px] border border-[var(--border-color)] bg-white px-2 text-[10px] text-[var(--text-primary)] outline-none transition focus:border-[var(--brand-yellow)]"
                  >
                    {[10, 20, 30, 50].map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </section>

            {error ? (
              <div className="rounded-[14px] border border-[#F9D4D4] bg-[#FEF2F2] px-3 py-2 text-[11px] text-[var(--stock-empty)]">
                {error}
              </div>
            ) : null}
            {commercialOfferNotice ? (
              <div className="rounded-[14px] border border-[#BFE8D2] bg-[#F0FDF4] px-3 py-2 text-[11px] text-[#166534]">
                {commercialOfferNotice}
              </div>
            ) : null}
          </div>

          <aside className="stock-sidebar flex min-h-0 flex-col gap-2.5 xl:sticky xl:top-3 xl:max-h-[calc(100dvh-1.5rem)] xl:overflow-auto">
            <section className="stock-item app-catalog-item app-surface rounded-[16px] bg-white p-2.5 shadow-[0_10px_24px_rgba(7,22,46,0.06)]">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[9px] font-semibold text-[var(--text-secondary)]">
                    Выбранная позиция
                  </p>
                  <h2 className="mt-1 line-clamp-2 text-[13px] font-[650] leading-[1.15] text-[var(--text-primary)]">
                    {selectedItem
                      ? selectedItem.name
                      : 'Выберите товар из списка'}
                  </h2>
                  <p className="mt-1 text-[10px] text-[var(--text-secondary)]">
                    {selectedItem
                      ? `Артикул: ${selectedItem.sku || '-'} · Категория: ${selectedItem.categoryName || '-'}`
                      : 'Кликните по строке, чтобы открыть карточку товара.'}
                  </p>
                </div>
                {selectedItem ? (
                  <StatusBadge
                    tone={selectedItem.isLinkedToOneC ? 'success' : 'warning'}
                  >
                    {selectedItem.isLinkedToOneC ? 'Связана' : 'Локальная'}
                  </StatusBadge>
                ) : null}
              </div>

              {selectedItem ? (
                <>
                  <div className="stock-item-metrics mt-2 grid grid-cols-2 gap-1.5">
                    <MiniCard
                      title="В наличии"
                      value={formatStockUnits(selectedAvailableQuantity)}
                      tone={
                        selectedAvailableQuantity > 0 ? 'success' : 'danger'
                      }
                    />
                    <MiniCard
                      title="Цена"
                      value={formatMoney(selectedItem.price)}
                    />
                  </div>

                  {selectedWarehouseOptions.length > 0 ? (
                    <div className="mt-2">
                      <label
                        htmlFor={warehouseSelectId}
                        className="text-[9px] font-semibold uppercase tracking-[0.05em] text-[var(--text-secondary)]"
                      >
                        {isObserver ? 'Склад' : 'Склад для счета'}
                      </label>
                      <select
                        id={warehouseSelectId}
                        value={selectedWarehouseId ?? ''}
                        onChange={(event) => {
                          const nextValue = Number.parseInt(
                            event.target.value,
                            10,
                          );
                          setSelectedWarehouseId(
                            Number.isFinite(nextValue) ? nextValue : null,
                          );
                        }}
                        className="mt-1 h-[32px] w-full rounded-[10px] border border-[var(--border-color)] bg-white px-2.5 text-[11px] text-[var(--text-primary)] outline-none transition-all duration-200 focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_3px_rgba(255,196,0,0.12)]"
                      >
                        {selectedWarehouseOptions.map((warehouse) => (
                          <option
                            key={warehouse.warehouseId}
                            value={warehouse.warehouseId}
                          >
                            {warehouse.warehouseName}
                          </option>
                        ))}
                      </select>
                      {selectedWarehouseBalance?.locationLabel ? (
                        <p className="mt-1 truncate text-[10px] text-[var(--text-secondary)]">
                          {selectedWarehouseBalance.locationLabel}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {!isObserver && <div className="mt-2 rounded-[12px] bg-[var(--panel-muted)] p-2">
                    <p className="text-[9px] font-semibold uppercase tracking-[0.05em] text-[var(--text-secondary)]">
                      Количество
                    </p>
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <QuantityButton
                        label="Уменьшить"
                        onClick={() => {
                          const nextValue = Math.max(
                            selectedAvailableQuantity > 0 ? 1 : 0,
                            (Number.isFinite(selectedQuantityParsed)
                              ? selectedQuantityParsed
                              : 1) - 1,
                          );
                          setSelectedQuantityInput(
                            formatQuantityInput(nextValue),
                          );
                        }}
                        disabled={
                          !selectedItem || selectedAvailableQuantity <= 0
                        }
                      >
                        -
                      </QuantityButton>
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        value={selectedQuantityInput}
                        onChange={(event) => {
                          const nextValue = event.target.value;
                          if (!/^\d*$/.test(nextValue)) {
                            return;
                          }
                          setSelectedQuantityInput(nextValue);
                        }}
                        onBlur={(event) => {
                          setSelectedQuantityInput(
                            formatQuantityInput(
                              selectedWarehouseOptions.length === 0
                                ? Math.max(1, Number(event.target.value) || 1)
                                : clampQuantity(
                                    event.target.value,
                                    selectedWarehouseBalance?.quantity ?? 0,
                                  ),
                            ),
                          );
                        }}
                        className="h-[32px] min-w-0 flex-1 rounded-[10px] border border-transparent bg-white px-2 text-center text-[12px] font-semibold tabular-nums text-[var(--text-primary)] outline-none transition focus:border-[var(--brand-yellow)]"
                      />
                      <QuantityButton
                        label="Увеличить"
                        onClick={() => {
                          const nextValue = Math.min(
                            selectedAvailableQuantity,
                            (Number.isFinite(selectedQuantityParsed)
                              ? selectedQuantityParsed
                              : 0) + 1,
                          );
                          setSelectedQuantityInput(
                            formatQuantityInput(nextValue),
                          );
                        }}
                        disabled={
                          !selectedItem || selectedAvailableQuantity <= 0
                        }
                      >
                        +
                      </QuantityButton>
                    </div>

                    <button
                      type="button"
                      disabled={
                        !canAddSelectedItem || !selectedWarehouseBalance
                      }
                      onClick={() => {
                        if (!selectedItem || !selectedWarehouseBalance) {
                          return;
                        }
                        updateDraftLine(
                          selectedItem,
                          selectedWarehouseBalance,
                          selectedQuantityParsed,
                        );
                      }}
                      className="app-action-button app-action-button--md mt-2 w-full"
                    >
                      <CartIcon className="h-3.5 w-3.5 stroke-[2]" />
                      Добавить в счет
                    </button>

                    {canPickForRequest && (
                      <button
                        type="button"
                        disabled={!canAddSelectedToRequest}
                        onClick={addSelectedItemToRequestPicks}
                        data-app-action="secondary"
                        className="app-action-button app-action-button--md mt-1.5 w-full"
                      >
                        <DocumentIcon className="h-3.5 w-3.5 stroke-[2]" />
                        В заявку
                      </button>
                    )}

                    <div className="mt-1.5 grid grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] gap-1.5">
                      <button
                        type="button"
                        disabled={!selectedDraftLine}
                        onClick={() => {
                          if (selectedLineKey) {
                            removeDraftLine(selectedLineKey);
                          }
                        }}
                        className="app-action-button app-action-button--sm min-w-0"
                      >
                        Убрать из счета
                      </button>
                      <button
                        type="button"
                        onClick={clearSelection}
                        className="app-action-button app-action-button--sm min-w-0"
                      >
                        Снять выбор
                      </button>
                    </div>

                    {!selectedItem ? null : selectedAvailableQuantity <= 0 ? (
                      <p className="mt-1.5 text-[10px] text-[var(--stock-empty)]">
                        На складе {selectedWarehouseName.toLowerCase()} остаток
                        равен нулю.
                      </p>
                    ) : !selectedQuantityIsValid ? (
                      <p className="mt-1.5 text-[10px] text-[var(--stock-empty)]">
                        Введите целое количество больше нуля.
                      </p>
                    ) : !selectedQuantityWithinStock ? (
                      <p className="mt-1.5 text-[10px] text-[var(--stock-empty)]">
                        Доступно только{' '}
                        {formatStockUnits(selectedAvailableQuantity)} на
                        выбранном складе.
                      </p>
                    ) : selectedItemTotalInDraft > 0 ? (
                      <p className="mt-1.5 text-[10px] text-[var(--stock-ok)]">
                        Уже в счете: {selectedItemTotalInDraft} шт. Можно быстро
                        убрать позицию или изменить количество.
                      </p>
                    ) : (
                      <p className="mt-1.5 text-[10px] text-[var(--text-secondary)]">
                        Можно ввести любое целое количество в пределах остатка
                        выбранного склада.
                      </p>
                    )}
                  </div>}

                  <div className="stock-item-warehouses mt-2 rounded-[12px] border border-[var(--border-color)] bg-[#FCFDFE] p-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[9px] font-semibold uppercase tracking-[0.05em] text-[var(--text-secondary)]">
                        Остатки по складам
                      </p>
                      <span className="text-[10px] text-[var(--text-secondary)]">
                        Общий остаток:{' '}
                        <span className="font-semibold text-[var(--text-primary)]">
                          {formatStockUnits(selectedItem.quantity)}
                        </span>
                      </span>
                    </div>

                    <div className="mt-1.5 space-y-1">
                      {selectedItem.warehouses.length > 0 ? (
                        selectedItem.warehouses.map((warehouse) => {
                          const isCurrent =
                            selectedWarehouseId === warehouse.warehouseId;
                          return (
                            <button
                              key={warehouse.warehouseId}
                              type="button"
                              onClick={() =>
                                setSelectedWarehouseId(warehouse.warehouseId)
                              }
                              className={[
                                'flex w-full items-center justify-between gap-2 rounded-[9px] border px-2.5 py-1.5 text-left text-[10px] transition-all duration-200',
                                isCurrent
                                  ? 'border-[var(--brand-yellow)] bg-[#FFF8D9]'
                                  : 'border-[var(--border-color)] bg-white hover:bg-[#F8FAFD]',
                              ].join(' ')}
                            >
                                <span className="stock-item-warehouse-name min-w-0">
                                  <WarehouseIcon aria-hidden="true" className="app-glassy-only size-4 shrink-0" />
                                <span className="block truncate text-[var(--text-primary)]">
                                  {warehouse.warehouseName}
                                </span>
                                {warehouse.locationLabel ? (
                                  <span className="mt-0.5 block truncate text-[9px] text-[var(--text-secondary)]">
                                    {warehouse.locationLabel}
                                  </span>
                                ) : null}
                              </span>
                              <span className="font-semibold text-[var(--stock-ok)] tabular-nums">
                                {formatStockUnits(warehouse.quantity)}
                              </span>
                            </button>
                          );
                        })
                      ) : (
                        <div className="rounded-[9px] border border-dashed border-[var(--border-color)] bg-white px-2.5 py-2 text-[10px] text-[var(--text-secondary)]">
                          Остатки по складам пока не распределены.
                        </div>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <div className="mt-2 rounded-[12px] border border-dashed border-[var(--border-color)] bg-[#FBFCFE] px-3 py-3 text-[10px] leading-[15px] text-[var(--text-secondary)]">
                  {isObserver ? 'Выберите позицию в таблице слева, чтобы открыть карточку.' : 'Выберите позицию в таблице слева. Здесь можно быстро подобрать склад и добавить товар в счет.'}
                </div>
              )}
            </section>

            {!isObserver && <section className="rounded-[16px] bg-white p-2.5 shadow-[0_10px_24px_rgba(7,22,46,0.06)]">
              <div className="flex items-end justify-between gap-2">
                <p className="text-[13px] font-[650] leading-tight text-[var(--text-primary)]">
                  Позиции в счете ({totals.positions})
                </p>
                {totals.quantity > 0 ? (
                  <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    {totals.quantity} шт.
                  </span>
                ) : null}
              </div>

              <div className="mt-2 max-h-[220px] space-y-1.5 overflow-y-auto pr-0.5">
                {draftLines.length === 0 ? (
                  <div className="rounded-[12px] border border-dashed border-[var(--border-color)] bg-[#FBFCFE] px-2.5 py-3 text-[11px] leading-[17px] text-[var(--text-secondary)]">
                    Счет пока пуст. Добавьте позиции из таблицы слева.
                  </div>
                ) : (
                  draftLines.map((line) => (
                    <div
                      key={line.lineId}
                      className="rounded-[12px] border border-[var(--border-color)] bg-white px-2.5 py-2"
                    >
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="line-clamp-2 text-[11px] font-semibold leading-4 text-[var(--text-primary)]">
                            {line.name}
                          </p>
                          <p className="mt-0.5 text-[10px] text-[var(--text-secondary)]">
                            {line.sku || '-'} · {line.warehouseName}
                          </p>
                          {line.locationLabel ? (
                            <p className="mt-0.5 truncate text-[10px] text-[var(--text-secondary)]">
                              {line.locationLabel}
                            </p>
                          ) : null}
                        </div>
                        <button data-app-action="danger"
                          type="button"
                          aria-label={`Удалить ${line.name} из счета`}
                          onClick={() => removeDraftLine(line.lineId)}
                          className="text-[15px] leading-none text-[var(--text-secondary)] transition-colors duration-200 hover:text-[var(--stock-empty)]"
                        >
                          ×
                        </button>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[11px]">
                        <span className="tabular-nums text-[var(--text-secondary)]">
                          x {line.quantity}
                        </span>
                        <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                          {formatMoney(line.price * line.quantity)}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="mt-2 rounded-[14px] border border-[var(--border-color)] bg-[#FCFDFE] p-2.5">
                <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                  <span>Итого позиций</span>
                  <span className="tabular-nums">{totals.positions}</span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                  <span>Без НДС</span>
                  <span className="tabular-nums">
                    {formatMoney(totals.amountWithoutVat)}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                  <span>НДС {vatPercent}%</span>
                  <span className="tabular-nums">
                    {formatMoney(totals.vatAmount)}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between border-t border-[var(--border-color)] pt-2">
                  <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                    Итого
                  </span>
                  <span className="text-[18px] font-[650] leading-none tabular-nums tracking-[-0.03em] text-[var(--text-primary)]">
                    {formatMoney(totals.grossAmount)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleOpenInvoice}
                className="app-action-button app-action-button--lg mt-2 w-full"
              >
                <DocumentIcon className="h-3.5 w-3.5 stroke-[2]" />
                Перейти к счету
              </button>
            </section>}
          </aside>
        </div>
      </div>
      <MobileStockDetailSheet
        item={mobileDetailItem}
        onPick={canPickForRequest ? addMobileItemToRequestPicks : undefined}
        picks={requestPicks}
        isLoading={isMobileDetailLoading}
        error={mobileDetailError}
        onClose={() => {
          mobileDetailRequestTrackerRef.current.begin();
          setMobileDetailItem(null);
          setMobileDetailError(null);
        }}
        onRetry={() => {
          if (mobileDetailItem) {
            openMobileItem(mobileDetailItem);
          }
        }}
      />
    </AppShell>
  );
}

function sanitizeDraftLines(lines: DraftLine[]) {
  return lines
    .map((line) => {
      if (
        typeof line.itemId !== 'number' ||
        typeof line.warehouseId !== 'number' ||
        !Number.isFinite(line.itemId) ||
        !Number.isFinite(line.warehouseId)
      ) {
        return null;
      }

      const availableOnWarehouse = Number.isFinite(line.availableOnWarehouse)
        ? line.availableOnWarehouse
        : line.available;
      const safeQuantity = clampQuantity(line.quantity, availableOnWarehouse);
      if (safeQuantity <= 0) {
        return null;
      }

      return {
        ...line,
        lineId: line.lineId || buildDraftLineKey(line.itemId, line.warehouseId),
        quantity: safeQuantity,
        rack: line.rack ?? '',
        cell: line.cell ?? '',
        locationLabel: line.locationLabel ?? '',
        availableOnWarehouse,
      };
    })
    .filter((line): line is DraftLine => line !== null);
}

function buildDraftLineKey(itemId: number, warehouseId: number) {
  return `${itemId}:${warehouseId}`;
}

function getCatalogRowKey(item: StockItem) {
  return (
    item.catalogRowKey || `${item.id}:${item.rowWarehouseId ?? 'no-warehouse'}`
  );
}

function getCatalogRowAvailableUnits(item: StockItem) {
  return getAvailableUnits(item.rowQuantity || item.quantity);
}

function getWarehouseOptions(
  item: StockItem | null,
  activeWarehouseId: number | null,
) {
  if (!item) {
    return [];
  }

  if (activeWarehouseId !== null) {
    return item.warehouses.filter(
      (warehouse) => warehouse.warehouseId === activeWarehouseId,
    );
  }

  return item.warehouses;
}

function pickPreferredWarehouse(
  item: StockItem,
  activeWarehouseId: number | null,
) {
  const candidates = getWarehouseOptions(item, activeWarehouseId);
  if (candidates.length === 0) {
    return null;
  }

  return [...candidates].sort(
    (left, right) => right.quantity - left.quantity,
  )[0];
}

function getAvailableUnits(value: number) {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }

  return Math.max(0, Math.trunc(value));
}

function parseQuantityInput(value: string) {
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) {
    return Number.NaN;
  }

  return Number.parseInt(normalized, 10);
}

function clampQuantity(value: number | string, available: number) {
  const availableUnits = getAvailableUnits(available);
  if (availableUnits <= 0) {
    return 0;
  }

  const parsedValue =
    typeof value === 'string' ? parseQuantityInput(value) : Math.trunc(value);

  if (!Number.isFinite(parsedValue)) {
    return 1;
  }

  return Math.min(availableUnits, Math.max(1, parsedValue));
}

function formatQuantityInput(value: number) {
  if (!Number.isFinite(value) || value <= 0) {
    return '0';
  }

  return String(Math.trunc(value));
}

function formatWarehouseLabel(
  item: StockItem,
  activeWarehouseName: string,
  activeWarehouseId: number | null,
) {
  const rowWarehouseName = item.rowWarehouseName?.trim() || '';
  if (rowWarehouseName) {
    return rowWarehouseName;
  }

  if (activeWarehouseId !== null) {
    return activeWarehouseName;
  }

  const summary = item.warehouseSummary?.trim() || '';
  const primaryName = item.topWarehouseName?.trim() || 'Основной склад';
  if ((item.warehouseCount || 0) <= 1) {
    return summary || primaryName;
  }

  return `${primaryName} +${item.warehouseCount - 1}`;
}

function formatMoney(value: number) {
  const rubleSign = '\u20BD';
  return `${new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value)} ${rubleSign}`;
}

function formatStockUnits(value: number) {
  return `${new Intl.NumberFormat('ru-RU').format(getAvailableUnits(value))} шт.`;
}

function pluralizeWord(value: number, one: string, few: string, many: string) {
  const mod10 = value % 10;
  const mod100 = value % 100;

  if (mod10 === 1 && mod100 !== 11) {
    return one;
  }
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return few;
  }
  return many;
}

function StatusBadge({
  children,
  tone,
}: {
  children: ReactNode;
  tone: 'success' | 'warning';
}) {
  const toneClass =
    tone === 'success'
      ? 'border-[#D7F6E3] bg-[#EEFDF3] text-[var(--stock-ok)]'
      : 'border-[#FCE7B2] bg-[#FFF8D9] text-[#A16207]';

  return (
    <span
      className={[
        'inline-flex h-[24px] items-center rounded-full border px-2 text-[10px] font-semibold',
        toneClass,
      ].join(' ')}
    >
      {children}
    </span>
  );
}

function SelectionMarker({
  selected,
  inDraft,
}: {
  selected: boolean;
  inDraft: boolean;
}) {
  if (selected) {
    return (
      <span className="flex h-4 w-4 items-center justify-center rounded-[5px] bg-[var(--brand-yellow)] text-[var(--brand-dark)]">
        <CheckIcon className="h-3 w-3 stroke-[2.5]" />
      </span>
    );
  }

  if (inDraft) {
    return <span className="h-2.5 w-2.5 rounded-full bg-[var(--stock-ok)]" />;
  }

  return (
    <span className="app-classic-only h-4 w-4 rounded-full border border-[var(--border-color)] bg-white" />
  );
}

function MiniCard({
  title,
  value,
  tone = 'default',
}: {
  title: string;
  value: string;
  tone?: 'default' | 'success' | 'danger';
}) {
  const toneClass =
    tone === 'success'
      ? 'text-[var(--stock-ok)]'
      : tone === 'danger'
        ? 'text-[var(--stock-empty)]'
        : 'text-[var(--text-primary)]';

  return (
    <div className="rounded-[12px] border border-[var(--border-color)] bg-white p-2">
      <p className="text-[10px] font-medium text-[var(--text-secondary)]">
        {title}
      </p>
      <p
        className={`mt-1 text-[15px] font-[650] leading-none tabular-nums ${toneClass}`}
        data-tone={tone}
      >
        {value}
      </p>
    </div>
  );
}

function QuantityButton({
  children,
  label,
  onClick,
  disabled,
}: {
  children: string;
  label: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button data-app-action="secondary"
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="flex h-8 w-8 items-center justify-center rounded-[10px] border border-[var(--border-color)] bg-white text-[15px] text-[var(--brand-dark)] transition-all duration-200 hover:bg-[#F8FAFD] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}

function EmptyStateCard({
  icon,
  title,
  description,
  actionLabel,
  onAction,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="flex min-h-[180px] flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--border-color)] bg-[#FBFCFE] px-4 py-6 text-center">
      <div className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-white text-[var(--brand-dark)] shadow-[0_8px_18px_rgba(7,22,46,0.06)]">
        {icon}
      </div>
      <p className="mt-3 text-[16px] font-semibold tracking-[-0.03em] text-[var(--text-primary)]">
        {title}
      </p>
      <p className="mt-1.5 max-w-[30rem] text-[12px] leading-5 text-[var(--text-secondary)]">
        {description}
      </p>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          className="app-action-button app-action-button--lg mt-4"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}

function TableSkeleton() {
  return (
    <div className="overflow-hidden rounded-[14px] border border-[var(--border-color)] bg-white">
      <div className="grid grid-cols-[1fr_2fr_1.2fr_1fr_0.8fr_0.9fr_1fr_0.6fr] gap-3 border-b border-[var(--border-color)] bg-[#FAFBFD] px-4 py-2">
        {Array.from({ length: 8 }).map((_, index) => (
          <div
            key={index}
            className="h-3 w-16 animate-pulse rounded-full bg-[#E8EDF4]"
          />
        ))}
      </div>
      {Array.from({ length: 7 }).map((_, index) => (
        <div
          key={index}
          className="grid grid-cols-[1fr_2fr_1.2fr_1fr_0.8fr_0.9fr_1fr_0.6fr] items-center gap-3 border-t border-[var(--border-color)] px-4 py-2"
        >
          {Array.from({ length: 7 }).map((__, innerIndex) => (
            <div
              key={innerIndex}
              className="h-3 w-full animate-pulse rounded-full bg-[#EEF2F7]"
            />
          ))}
          <div className="ml-auto h-7 w-7 animate-pulse rounded-[10px] bg-[#EEF2F7]" />
        </div>
      ))}
    </div>
  );
}

export function MobileStockResults({
  catalog,
  onOpenItem,
  selectedRowKey,
}: {
  catalog: StockItem[];
  onOpenItem: (item: StockItem) => void;
  selectedRowKey?: string | null;
}) {
  return (
    <div className="stock-mobile-results app-surface space-y-3">
      {catalog.map((item) => {
        const quantity = getAvailableUnits(
          item.rowWarehouseId === null ? item.quantity : item.rowQuantity,
        );
        const warehouseName =
          item.rowWarehouseName?.trim() ||
          item.topWarehouseName ||
          'Склад не указан';
        const locationLabel = item.rowLocationLabel?.trim() || '';

        return (
          <button
            key={getCatalogRowKey(item)}
            type="button"
            aria-label={`${item.sku || 'Товар'}. ${item.name}`}
            data-selected={selectedRowKey === getCatalogRowKey(item) ? 'true' : undefined}
            onClick={() => onOpenItem(item)}
            className="stock-mobile-row w-full border border-[var(--border-color)] bg-white px-4 py-4 text-left shadow-[0_8px_20px_rgba(7,22,46,0.06)] transition active:scale-[0.99]"
          >
            <p className="stock-mobile-sku text-[15px] font-bold leading-none tabular-nums tracking-[-0.02em] text-[var(--brand-dark)]">
              {item.sku || '—'}
            </p>
            <p className="stock-mobile-name mt-2 line-clamp-2 text-[16px] font-semibold leading-5 text-[var(--text-primary)]">
              {item.name}
            </p>
            <div className="stock-mobile-meta mt-4 flex items-start justify-between gap-4">
              <div className="stock-mobile-location min-w-0">
                <p className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                  <WarehouseIcon aria-hidden="true" className="app-glassy-only size-4 shrink-0" />
                  {warehouseName}
                </p>
                {locationLabel ? (
                  <p className="mt-1 text-[13px] leading-5 text-[var(--text-secondary)]">
                    {locationLabel}
                  </p>
                ) : null}
              </div>
              <span
                className={[
                  'stock-mobile-quantity shrink-0 text-[15px] font-bold tabular-nums',
                  quantity > 0
                    ? 'text-[var(--stock-ok)]'
                    : 'text-[var(--stock-empty)]',
                ].join(' ')}
              >
                {quantity > 0 ? formatStockUnits(quantity) : 'Нет в наличии'}
              </span>
            </div>
            <p className="stock-mobile-price mt-4 text-[16px] font-bold tabular-nums tracking-[-0.02em] text-[var(--text-primary)]">
              {formatMoney(item.price)}
            </p>
          </button>
        );
      })}
    </div>
  );
}

function MobileStockSkeleton() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 4 }).map((_, index) => (
        <div
          key={index}
          className="rounded-[18px] border border-[var(--border-color)] bg-white px-4 py-4 shadow-[0_8px_20px_rgba(7,22,46,0.06)]"
        >
          <div className="h-4 w-24 animate-pulse rounded bg-[#E8EDF4]" />
          <div className="mt-3 h-5 w-3/4 animate-pulse rounded bg-[#EEF2F7]" />
          <div className="mt-5 flex justify-between gap-4">
            <div className="h-4 w-2/5 animate-pulse rounded bg-[#EEF2F7]" />
            <div className="h-4 w-14 animate-pulse rounded bg-[#E8EDF4]" />
          </div>
          <div className="mt-3 h-3 w-1/2 animate-pulse rounded bg-[#EEF2F7]" />
        </div>
      ))}
    </div>
  );
}

function MobileStockDetailSheet({
  item,
  onPick,
  picks,
  isLoading,
  error,
  onClose,
  onRetry,
}: {
  item: StockItem | null;
  onPick?: (item: StockItem, warehouse: StockItem['warehouses'][number] | null) => void;
  picks: ReadonlyArray<{ key: string; qty: number }>;
  isLoading: boolean;
  error: string | null;
  onClose: () => void;
  onRetry: () => void;
}) {
  if (!item) {
    return null;
  }

  const pickButton = (warehouse: StockItem['warehouses'][number] | null) => {
    if (!onPick) return null;
    const picked = picks.find((pick) => pick.key === pickKey(item.id, warehouse?.warehouseId ?? null));
    const source = warehouse?.warehouseName ?? 'каталог';
    return (
      <button
        type="button"
        aria-label={picked ? `Добавлено: ${source}, ${formatStockUnits(picked.qty)}` : `В заявку: ${source}`}
        disabled={Boolean(picked) || isLoading || error !== null}
        onClick={() => onPick(item, warehouse)}
        className="app-action-button app-action-button--md min-h-11 w-full"
      >
        {picked ? <>
          <CheckIcon className="h-4 w-4" aria-hidden="true" />
          Добавлено · {formatStockUnits(picked.qty)}
        </> : 'В заявку'}
      </button>
    );
  };

  return (
    <dialog
      open
      className="fixed inset-0 z-50 flex h-full w-full max-h-none max-w-none items-end bg-[#07162E]/45 p-0 md:hidden"
      aria-label="Остатки по складам"
    >
      <button
        type="button"
        aria-label="Закрыть карточку товара"
        onClick={onClose}
        className="absolute inset-0"
      />
      <section className="app-dense-surface relative max-h-[88dvh] w-full overflow-y-auto rounded-t-[26px] bg-white px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-18px_48px_rgba(7,22,46,0.2)]">
        <div className="mx-auto h-1.5 w-10 rounded-full bg-[#D9E1EC]" />
        <div className="mt-5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[15px] font-bold tabular-nums text-[var(--brand-dark)]">
              {item.sku || '—'}
            </p>
            <h2 className="mt-1 text-[19px] font-bold leading-6 tracking-[-0.03em] text-[var(--text-primary)]">
              {item.name}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Закрыть"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#F1F5F9] text-[24px] leading-none text-[var(--text-secondary)]"
          >
            ×
          </button>
        </div>
        <div className="mt-6 flex items-center justify-between gap-3">
          <h3 className="text-[15px] font-bold text-[var(--text-primary)]">
            Остатки по складам
          </h3>
          {isLoading ? (
            <span className="text-[12px] text-[var(--text-secondary)]">
              Обновляем…
            </span>
          ) : null}
        </div>
        {error ? (
          <div className="mt-3 rounded-[14px] border border-[#F9D4D4] bg-[#FEF2F2] px-3 py-3 text-[13px] text-[var(--stock-empty)]">
            <p>{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-2 font-semibold underline underline-offset-2"
            >
              Повторить
            </button>
          </div>
        ) : null}
        {onPick && (
          <output className="mt-1 block text-[13px] font-semibold text-[var(--text-secondary)]">
            Выбрано: {picks.length}
          </output>
        )}
        <div className="mt-3 divide-y divide-[var(--border-color)] rounded-[16px] border border-[var(--border-color)]">
          {item.warehouses.length > 0 ? (
            item.warehouses.map((warehouse) => {
              const location =
                warehouse.locationLabel?.trim() ||
                [warehouse.rack, warehouse.cell].filter(Boolean).join(' · ');
              const quantity = getAvailableUnits(warehouse.quantity);
              return (
                <div key={warehouse.warehouseId} className="px-4 py-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold text-[var(--text-primary)]">
                        {warehouse.warehouseName}
                      </p>
                      {location ? (
                        <p className="mt-1 text-[13px] leading-5 text-[var(--text-secondary)]">
                          {location}
                        </p>
                      ) : null}
                    </div>
                    <span
                      className={
                        quantity > 0
                          ? 'shrink-0 text-[15px] font-bold tabular-nums text-[var(--stock-ok)]'
                          : 'shrink-0 text-[15px] font-bold text-[var(--stock-empty)]'
                      }
                    >
                      {quantity > 0
                        ? formatStockUnits(quantity)
                        : 'Нет в наличии'}
                    </span>
                  </div>
                  {onPick && <div className="mt-3">{pickButton(warehouse)}</div>}
                </div>
              );
            })
          ) : (
            <div className="grid gap-3 px-4 py-5">
              <p className="text-[14px] text-[var(--text-secondary)]">
                Остатки по складам пока не распределены.
              </p>
              {pickButton(null)}
            </div>
          )}
        </div>
        <p className="mt-5 text-[15px] font-semibold text-[var(--text-primary)]">
          Общий остаток:{' '}
          <span className="tabular-nums">
            {formatStockUnits(item.quantity)}
          </span>
        </p>
      </section>
    </dialog>
  );
}

function SearchIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="m21 21-4.3-4.3M10.8 18a7.2 7.2 0 1 1 0-14.4 7.2 7.2 0 0 1 0 14.4Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PackageIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M12 3.5 4.5 7.3v9.4L12 20.5l7.5-3.8V7.3L12 3.5Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4.5 7.3 12 11l7.5-3.7M12 11v9.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CheckIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="m5 12 4.2 4.2L19 6.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CartIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M3.5 5h2l1.8 9.2a1 1 0 0 0 1 .8H18a1 1 0 0 0 1-.8L20.5 8H7.2M9 19.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2ZM17 19.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DocumentIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="M8 3.5h6l4 4V20a.5.5 0 0 1-.5.5h-9A2.5 2.5 0 0 1 6 18V6a2.5 2.5 0 0 1 2.5-2.5Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14 3.5V8h4"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M9 12h6M9 15.5h6" stroke="currentColor" strokeLinecap="round" />
    </svg>
  );
}
