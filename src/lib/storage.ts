import {
  sameCompletionData,
  validateCompletionOperation,
} from "@/lib/shopping-completion";
import type {
  CompletionOperation,
  CompletionSnapshot,
} from "@/lib/shopping-completion";
import { SEED_CATALOG } from "@/lib/catalog";
import {
  DEFAULT_HOUSEHOLD_ID,
  DEFAULT_SETTINGS,
  type AppSettings,
  type Product,
  type ShoppingItem,
  type ShoppingItemStatus,
  type ShoppingList,
  type ShoppingListStatus,
  type Unit,
} from "@/lib/types";

/**
 * Асинхронное хранилище приложения. Экраны работают только с этим модулем,
 * поэтому localStorage позже можно заменить на backend без правок интерфейса.
 *
 * Создание начального каталога разрешено только при отсутствии ключа.
 */

// Ключи v2: форма данных изменилась (householdId, статусы, новая Settings),
// старые записи v1 намеренно не мигрируют.
const KEYS = {
  products: "fridge.products.v2",
  shoppingLists: "fridge.shopping-lists.v2",
  shoppingItems: "fridge.shopping-items.v2",
  settings: "fridge.settings.v2",
} as const;

function getLocalStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    // Например, доступ к localStorage запрещён настройками браузера.
    return null;
  }
}

export class StorageIntegrityError extends Error {
  constructor(
    message = "Сохранённые данные повреждены. Изменения заблокированы."
  ) {
    super(message);
  }
}

export class UnconfirmedWrite extends Error {
  constructor() {
    super("Результат записи неизвестен. Сначала проверьте сохранённые данные.");
  }
}

type Attempt = { key: string; before: string | null; after: string };
let uncertain: Attempt | null = null;

const listeners = new Set<() => void>();
export function subscribeToUnconfirmedWrite(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
// Сверка после обновления вкладки не повторяет запись.
const ATTEMPT_KEY = "fridge.unconfirmed-write.v1";
function pendingAttempt(): Attempt | null {
  if (uncertain || typeof window === "undefined") return uncertain;
  const raw = window.sessionStorage?.getItem(ATTEMPT_KEY);
  if (raw == null) return null;
  const entry = readValue(raw);
  if (
    !isRecord(entry) ||
    !Object.values<string>(KEYS).includes(String(entry.key)) ||
    (entry.before !== null && typeof entry.before !== "string") ||
    typeof entry.after !== "string"
  )
    throw new StorageIntegrityError();
  return { key: String(entry.key), before: entry.before, after: entry.after };
}
export function getUnconfirmedWriteStatus(): "current" | "stored" | null {
  if (uncertain) return "current";
  try {
    return pendingAttempt() ? "stored" : null;
  } catch {
    return "stored";
  }
}

export function hasUnconfirmedWrite() {
  return getUnconfirmedWriteStatus() !== null;
}
function rememberAttempt(attempt: Attempt) {
  uncertain = attempt;
  for (const listener of listeners) listener();
}

export function verifyLastWrite(): "saved" | "unchanged" | null {
  const attempt = pendingAttempt();
  if (!attempt) {
    for (const listener of listeners) listener();
    return null;
  }
  const raw = requireStorage().getItem(attempt.key);
  const outcome =
    raw === attempt.after
      ? "saved"
      : raw === attempt.before
        ? "unchanged"
        : null;
  if (!outcome) throw new UnconfirmedWrite();
  clearAttemptMarker();
  uncertain = null;
  for (const listener of listeners) listener();
  return outcome;
}

function clearAttemptMarker() {
  if (window.sessionStorage?.getItem(ATTEMPT_KEY) != null) {
    window.sessionStorage.removeItem(ATTEMPT_KEY);
    if (window.sessionStorage.getItem(ATTEMPT_KEY) !== null)
      throw new UnconfirmedWrite();
  }
}

function readValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new StorageIntegrityError();
  }
}

function confirmedWrite(key: string, before: string | null, after: string) {
  const storage = requireStorage();
  if (storage.getItem(key) !== before)
    throw new Error("Данные изменились. Обновите экран.");
  if (before === after) return;
  const attempt = { key, before, after };
  const session = window.sessionStorage;
  if (session) {
    // Проверяем метку до записи, чтобы сведения сохранились даже при перезагрузке.
    const marker = JSON.stringify(attempt);
    try {
      session.setItem(ATTEMPT_KEY, marker);
      if (session.getItem(ATTEMPT_KEY) !== marker) throw new UnconfirmedWrite();
    } catch (error) {
      if (hasUnconfirmedWrite()) rememberAttempt(attempt);
      throw error;
    }
  }
  let failure: unknown;
  try {
    storage.setItem(key, after);
  } catch (error) {
    failure = error;
  }
  let observed: string | null | undefined;
  try {
    observed = storage.getItem(key);
  } catch {
    // До отдельной проверки нельзя повторять даже операцию с одним ключом.
  }
  if (observed === after || observed === before) {
    try {
      clearAttemptMarker();
    } catch {
      rememberAttempt(attempt);
      throw new UnconfirmedWrite();
    }
    if (observed === after) return;
    throw failure ?? new Error("Запись не сохранена");
  }
  rememberAttempt(attempt);
  throw new UnconfirmedWrite();
}

const UNITS: readonly string[] = ["шт", "г", "кг", "мл", "л"];

function isUnit(value: unknown): value is Unit {
  return typeof value === "string" && UNITS.includes(value);
}

const LIST_STATUSES: readonly string[] = ["draft", "active", "completed"];

function isShoppingListStatus(value: unknown): value is ShoppingListStatus {
  return typeof value === "string" && LIST_STATUSES.includes(value);
}

const ITEM_STATUSES: readonly string[] = ["pending", "bought", "unavailable"];

function isShoppingItemStatus(value: unknown): value is ShoppingItemStatus {
  return typeof value === "string" && ITEM_STATUSES.includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)))
    return null;
  // Date.parse также принимает "0" и переносит 31 февраля в март.
  const iso =
    /^((?:\d{4}|[+-]\d{6})-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/i.exec(
      value
    );
  if (!iso) return null;
  const day = new Date(iso[1] + "T00:00:00Z");
  return Number.isFinite(day.getTime()) &&
    day.toISOString().split("T")[0] === iso[1]
    ? value
    : null;
}

function parseNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseHouseholdId(value: unknown): string {
  return typeof value === "string" && value !== ""
    ? value
    : DEFAULT_HOUSEHOLD_ID;
}

function parseOptionalText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function parseProduct(value: unknown): Product | null {
  if (!isRecord(value)) return null;
  const createdAt = parseTimestamp(value.createdAt);
  const updatedAt = parseTimestamp(value.updatedAt);
  if (
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    !isUnit(value.unit) ||
    !createdAt ||
    !updatedAt
  ) {
    return null;
  }
  return {
    id: value.id,
    householdId: parseHouseholdId(value.householdId),
    name: value.name,
    unit: value.unit,
    stock: parseNumber(value.stock) ?? 0,
    dailyRate: parseNumber(value.dailyRate),
    category: parseOptionalText(value.category),
    createdAt,
    updatedAt,
    lastAutoDeductAt: parseTimestamp(value.lastAutoDeductAt),
  };
}

function parseShoppingList(value: unknown): ShoppingList | null {
  if (!isRecord(value)) return null;
  const createdAt = parseTimestamp(value.createdAt);
  if (
    typeof value.id !== "string" ||
    !isShoppingListStatus(value.status) ||
    !createdAt
  ) {
    return null;
  }
  return {
    id: value.id,
    householdId: parseHouseholdId(value.householdId),
    status: value.status,
    createdAt,
    completedAt: parseTimestamp(value.completedAt),
  };
}

function parseShoppingItem(value: unknown): ShoppingItem | null {
  if (!isRecord(value)) return null;
  const createdAt = parseTimestamp(value.createdAt);
  const updatedAt = parseTimestamp(value.updatedAt);
  if (
    typeof value.id !== "string" ||
    typeof value.listId !== "string" ||
    !isUnit(value.unit) ||
    !isShoppingItemStatus(value.status) ||
    !createdAt ||
    !updatedAt
  ) {
    return null;
  }
  const actual = parseNumber(value.actualQuantity);
  const actualQuantity =
    value.status === "bought" && actual !== null && actual > 0 ? actual : null;
  // Не выдумываем факт покупки: старый/повреждённый bought требует подтверждения.
  const status =
    value.status === "bought" && actualQuantity === null
      ? "pending"
      : value.status;
  return {
    id: value.id,
    listId: value.listId,
    productId: parseOptionalText(value.productId),
    name: parseOptionalText(value.name),
    unit: value.unit,
    plannedQuantity: parseNumber(value.plannedQuantity),
    status,
    actualQuantity,
    createdAt,
    updatedAt,
  };
}

/** Формат времени HH:mm (00:00–23:59): единая валидация для storage и UI. */
export const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function settingsValue(raw: string | null): AppSettings {
  if (raw === null) return { ...DEFAULT_SETTINGS };
  const entry = readValue(raw);
  if (
    !isRecord(entry) ||
    typeof entry.dayEndTime !== "string" ||
    !TIME_PATTERN.test(entry.dayEndTime) ||
    !optionalString(entry.timezone)
  )
    throw new StorageIntegrityError();
  return {
    ...entry,
    dayEndTime: entry.dayEndTime,
    timezone: parseOptionalText(entry.timezone),
  };
}

function optionalString(value: unknown) {
  return value == null || typeof value === "string";
}

type Row = Product | ShoppingList | ShoppingItem;
type Parser<T extends Row> = (value: unknown) => T | null;

function rows<T extends Row>(
  key: string,
  raw: string | null,
  parse: Parser<T>
) {
  const entries = raw === null ? [] : readValue(raw);
  if (!Array.isArray(entries)) throw new StorageIntegrityError();
  const ids = new Set<string>();
  return entries.map((entry: unknown) => {
    const row = parse(entry);
    if (!row || !isRecord(entry) || !row.id.trim() || ids.has(row.id))
      throw new StorageIntegrityError();
    ids.add(row.id);
    if (
      key !== KEYS.shoppingItems &&
      entry.householdId !== undefined &&
      (typeof entry.householdId !== "string" || !entry.householdId.trim())
    )
      throw new StorageIntegrityError();
    if (
      key === KEYS.products &&
      (parseNumber(entry.stock) === null ||
        Number(entry.stock) < 0 ||
        !String(entry.name).trim() ||
        !optionalString(entry.category) ||
        (entry.dailyRate != null &&
          (parseNumber(entry.dailyRate) === null ||
            Number(entry.dailyRate) < 0)) ||
        (entry.lastAutoDeductAt != null &&
          !parseTimestamp(entry.lastAutoDeductAt)))
    )
      throw new StorageIntegrityError();
    if (
      key === KEYS.shoppingLists &&
      (entry.status === "completed"
        ? !parseTimestamp(entry.completedAt)
        : entry.completedAt != null)
    )
      throw new StorageIntegrityError();
    if (
      key === KEYS.shoppingItems &&
      (!String(entry.listId).trim() ||
        !optionalString(entry.productId) ||
        !optionalString(entry.name) ||
        (!parseOptionalText(entry.productId) &&
          !parseOptionalText(entry.name)?.trim()) ||
        (entry.plannedQuantity != null &&
          parseNumber(entry.plannedQuantity) === null))
    )
      throw new StorageIntegrityError();
    return { original: entry, value: { ...entry, ...row } };
  });
}

function readRows<T extends Row>(key: string, parse: Parser<T>) {
  recoverShoppingCompletion();
  return rows(key, requireStorage().getItem(key), parse).map(
    (entry) => entry.value
  );
}

function saveRows<T extends Row>(
  key: string,
  parse: Parser<T>,
  next: T[],
  expected?: T[]
) {
  recoverShoppingCompletion();
  const before = requireStorage().getItem(key);
  const current = rows(key, before, parse);
  if (
    expected &&
    !sameCompletionData(
      current.map((row) => row.value),
      expected
    )
  )
    throw new Error("Данные изменились. Обновите экран.");
  const byId = new Map(current.map((row) => [row.value.id, row]));
  const result = next.map((row) => {
    const previous = byId.get(row.id);
    if (!previous) return row;
    const merged = { ...previous.original };
    const normalized: Record<string, unknown> = previous.value;
    for (const [field, value] of Object.entries(row)) {
      if (!sameCompletionData(normalized[field], value)) merged[field] = value;
    }
    if (
      "actualQuantity" in row &&
      "status" in row &&
      (!sameCompletionData(normalized.status, row.status) ||
        !sameCompletionData(normalized.actualQuantity, row.actualQuantity))
    ) {
      merged.status = row.status;
      merged.actualQuantity = row.actualQuantity;
    }
    return merged;
  });
  const after = JSON.stringify(result);
  rows(key, after, parse);
  confirmedWrite(key, before, after);
}

function readProducts(): Product[] {
  recoverShoppingCompletion();
  const before = requireStorage().getItem(KEYS.products);
  if (before !== null)
    return rows(KEYS.products, before, parseProduct).map((row) => row.value);
  const now = new Date().toISOString();
  const products: Product[] = SEED_CATALOG.map((item) => ({
    id: item.id,
    householdId: DEFAULT_HOUSEHOLD_ID,
    name: item.name,
    unit: item.unit,
    stock: 0,
    dailyRate: null,
    category: item.category,
    createdAt: now,
    updatedAt: now,
    lastAutoDeductAt: null,
  }));
  confirmedWrite(KEYS.products, null, JSON.stringify(products));
  return products;
}

export async function loadProducts(): Promise<Product[]> {
  return readProducts();
}

/** Один синхронный read/modify/write после восстановления; автосписание не пишет устаревший снимок. */
export async function updateProducts<T>(
  update: (products: Product[]) => {
    products: Product[];
    result: T;
    changed: boolean;
  }
): Promise<T> {
  recoverShoppingCompletion();
  const current = readProducts();
  const updated = update(current);
  if (updated.changed)
    saveRows(KEYS.products, parseProduct, updated.products, current);
  return updated.result;
}

export async function saveProducts(products: Product[]): Promise<void> {
  saveRows(KEYS.products, parseProduct, products);
}

export async function loadShoppingLists(): Promise<ShoppingList[]> {
  return readRows(KEYS.shoppingLists, parseShoppingList);
}

export async function saveShoppingLists(
  lists: ShoppingList[],
  expected?: ShoppingList[]
): Promise<void> {
  saveRows(KEYS.shoppingLists, parseShoppingList, lists, expected);
}

export async function loadShoppingItems(): Promise<ShoppingItem[]> {
  return readRows(KEYS.shoppingItems, parseShoppingItem);
}

export async function saveShoppingItems(
  items: ShoppingItem[],
  expected?: ShoppingItem[]
): Promise<void> {
  saveRows(KEYS.shoppingItems, parseShoppingItem, items, expected);
}

/**
 * Текущий черновик — последний по createdAt среди списков со статусом draft,
 * либо null. Входной массив не мутируется: фильтр возвращает копию.
 */
export async function loadDraftShoppingList(): Promise<ShoppingList | null> {
  const drafts = (await loadShoppingLists()).filter(
    (list) => list.status === "draft"
  );
  drafts.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return drafts[0] ?? null;
}

/** Активный список (status === "active"), либо null, если поход не начат. */
export async function loadActiveShoppingList(): Promise<ShoppingList | null> {
  const lists = await loadShoppingLists();
  return lists.find((list) => list.status === "active") ?? null;
}

export async function loadSettings(): Promise<AppSettings> {
  recoverShoppingCompletion();
  return settingsValue(requireStorage().getItem(KEYS.settings));
}

export async function saveSettings(
  settings: AppSettings,
  expected?: AppSettings
): Promise<void> {
  recoverShoppingCompletion();
  const before = requireStorage().getItem(KEYS.settings);
  const current = settingsValue(before);
  if (expected && !sameCompletionData(current, expected))
    throw new Error("Настройки изменились");
  const after = JSON.stringify({ ...current, ...settings });
  settingsValue(after);
  confirmedWrite(KEYS.settings, before, after);
}

/**
 * Полный сброс: удаляет все ключи приложения в localStorage (включая legacy v1),
 * заново сеет каталог продуктов и возвращает настройки к значениям по умолчанию.
 * Бросает исключение, если localStorage недоступен или запись не удалась.
 */
export async function resetAllData(): Promise<void> {
  recoverShoppingCompletion();
  const storage = getLocalStorage();
  if (!storage) throw new Error("localStorage недоступен");
  // Сначала собираем ключи: удаление во время перебора сдвигает индексы.
  const appKeys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null && key.startsWith("fridge.")) {
      appKeys.push(key);
    }
  }
  for (const key of appKeys) {
    storage.removeItem(key);
  }
  // После очистки loadProducts сам пересоздаёт и сохраняет каталог,
  // saveSettings записывает настройки по умолчанию.
  await loadProducts();
  await saveSettings({ ...DEFAULT_SETTINGS });
}

const COMPLETION_KEY = "fridge.shopping-completion.v1";
type DataKey = "products" | "lists" | "items";
const DATA_KEYS: Record<DataKey, string> = {
  products: KEYS.products,
  lists: KEYS.shoppingLists,
  items: KEYS.shoppingItems,
};
const DATA_NAMES: DataKey[] = ["products", "lists", "items"];
type CompletionJournal = {
  version: 2;
  operation: CompletionOperation;
  before: Record<DataKey, string | null>;
  after: Record<DataKey, string>;
};

function requireStorage(): Storage {
  const storage = getLocalStorage();
  if (!storage) throw new Error("Не удалось открыть хранилище");
  return storage;
}
function strictSnapshot(
  raw: Record<DataKey, string | null>
): CompletionSnapshot {
  return {
    products: rows(KEYS.products, raw.products, parseProduct).map(
      (row) => row.value
    ),
    lists: rows(KEYS.shoppingLists, raw.lists, parseShoppingList).map(
      (row) => row.value
    ),
    items: rows(KEYS.shoppingItems, raw.items, parseShoppingItem).map(
      (row) => row.value
    ),
  };
}
function readData(storage: Storage): Record<DataKey, string | null> {
  return {
    products: storage.getItem(KEYS.products),
    lists: storage.getItem(KEYS.shoppingLists),
    items: storage.getItem(KEYS.shoppingItems),
  };
}

/**
 * Roll-forward по after-images. Никаких await между journal/данными/удалением.
 * Все обычные обращения проходят этот барьер ДО чтения/записи.
 * Если очистка не удалась, барьер остаётся закрыт: более новых записей ещё нет.
 * Проверка before/after дополнительно запрещает затирать посторонние изменения.
 * Гарантия: одна вкладка, включая перезапуск. Межвкладочной блокировки нет.
 */
export function recoverShoppingCompletion(): boolean {
  if (pendingAttempt()) throw new UnconfirmedWrite();
  const storage = requireStorage();
  const raw = storage.getItem(COMPLETION_KEY);
  if (raw === null) return false;
  const journal = validateCompletionJournal(() => JSON.parse(raw) as unknown);
  const current = readData(storage);
  for (const key of DATA_NAMES) {
    if (
      current[key] !== journal.before[key] &&
      current[key] !== journal.after[key]
    )
      throw new StorageIntegrityError(
        "Данные изменились вне операции. Автоматическое восстановление заблокировано"
      );
  }
  // Присваивание уже рассчитанных значений идемпотентно, в том числе при сбое
  // сразу после записи любого ключа, до фиксации какого-либо отдельного флага.
  for (const key of DATA_NAMES) {
    if (current[key] !== journal.after[key])
      storage.setItem(DATA_KEYS[key], journal.after[key]);
  }
  const applied = readData(storage);
  if (DATA_NAMES.some((key) => applied[key] !== journal.after[key]))
    throw new Error(
      "Не удалось подтвердить сохранение похода. Журнал сохранён для безопасного повтора"
    );
  storage.removeItem(COMPLETION_KEY);
  if (storage.getItem(COMPLETION_KEY) !== null)
    throw new Error("Не удалось подтвердить очистку журнала");
  return true;
}

export function hasPendingShoppingCompletion(): boolean {
  return requireStorage().getItem(COMPLETION_KEY) !== null;
}
export function loadCompletionSnapshot(): CompletionSnapshot {
  recoverShoppingCompletion();
  return strictSnapshot(readData(requireStorage()));
}
export function commitShoppingCompletion(
  build: (snapshot: CompletionSnapshot) => CompletionOperation
): void {
  recoverShoppingCompletion();
  const storage = requireStorage();
  const beforeRaw = readData(storage);
  const before = strictSnapshot(beforeRaw);
  const operation = build(before);
  const after = completionImages(beforeRaw, before, operation.after);
  const journal: CompletionJournal = {
    version: 2,
    operation,
    before: beforeRaw,
    after,
  };
  validateCompletionJournal(() => journal);
  // Первая запись: если она не удалась, основные ключи ещё не тронуты.
  storage.setItem(COMPLETION_KEY, JSON.stringify(journal));
  if (!recoverShoppingCompletion())
    throw new Error("Не удалось подтвердить завершение похода");
}

/** Точные raw images: неизменённые legacy/чужие записи остаются исходными. */
function completionImages(
  beforeRaw: Record<DataKey, string | null>,
  before: CompletionSnapshot,
  result: CompletionSnapshot
): Record<DataKey, string> {
  const after = {} as Record<DataKey, string>;
  for (const key of DATA_NAMES) {
    const rawEntries =
      beforeRaw[key] === null ? [] : JSON.parse(beforeRaw[key]!);
    // Не переписываем нормализованные/legacy записи, которых операция не касалась.
    const rawById = new Map(
      rawEntries.map((entry: { id: string }) => [entry.id, entry])
    );
    const beforeById = new Map(before[key].map((entry) => [entry.id, entry]));
    after[key] = JSON.stringify(
      result[key].map((entry) =>
        sameCompletionData(entry, beforeById.get(entry.id))
          ? rawById.get(entry.id)
          : entry
      )
    );
  }
  return after;
}

/** Полностью проверяется до сравнения текущих данных и до первой записи/очистки. */
function validateCompletionJournal(read: () => unknown): CompletionJournal {
  try {
    const value = read();
    if (
      !isRecord(value) ||
      value.version !== 2 ||
      !isRecord(value.operation) ||
      !isRecord(value.before) ||
      !isRecord(value.after)
    )
      throw new Error("format");
    const journal = value as CompletionJournal;
    for (const key of DATA_NAMES) {
      if (
        (journal.before[key] !== null &&
          typeof journal.before[key] !== "string") ||
        typeof journal.after[key] !== "string"
      )
        throw new Error("images");
    }
    const before = strictSnapshot(journal.before);
    if (!sameCompletionData(before, journal.operation.before))
      throw new Error("before");
    validateCompletionOperation(journal.operation);
    const expected = completionImages(
      journal.before,
      before,
      journal.operation.after
    );
    for (const key of DATA_NAMES) {
      // Сравниваем исходные JSON-значения, а не нормализованный parseSnapshot(after):
      // иначе отсутствующие или противоречивые поля могли бы скрыться нормализацией.
      if (
        !sameCompletionData(
          JSON.parse(journal.after[key]),
          JSON.parse(expected[key])
        )
      )
        throw new Error("after");
    }
    return journal;
  } catch {
    // Старые журналы без replay-метаданных также остаются заблокированными.
    throw new StorageIntegrityError(
      "Не удалось проверить данные завершения похода. Восстановление заблокировано; журнал и сохранённые данные оставлены без изменений"
    );
  }
}
