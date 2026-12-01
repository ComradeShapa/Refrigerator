export const keys = {
  products: "fridge.products.v2",
  lists: "fridge.shopping-lists.v2",
  items: "fridge.shopping-items.v2",
  settings: "fridge.settings.v2",
  journal: "fridge.shopping-completion.v1",
};
export const now = "2026-11-19T12:00:00.000Z";
export const list = {
  id: "trip",
  householdId: "default",
  status: "draft",
  createdAt: now,
  completedAt: null,
};
export const item = {
  id: "i",
  listId: "trip",
  productId: null,
  name: "Хлеб",
  unit: "шт",
  plannedQuantity: 2,
  actualQuantity: null,
  status: "pending",
  createdAt: now,
  updatedAt: now,
};
export const product = {
  id: "milk",
  householdId: "default",
  name: "Молоко",
  unit: "л",
  stock: 10,
  dailyRate: null,
  category: null,
  createdAt: now,
  updatedAt: now,
  lastAutoDeductAt: null,
};
export function memory(initial = {}) {
  const values = new Map(
    Object.entries(initial).map(([key, v]) => [keys[key], JSON.stringify(v)])
  );
  const writes = [];
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem(key, value) {
      writes.push(key);
      values.set(key, value);
    },
    removeItem(key) {
      writes.push(key);
      values.delete(key);
    },
  };
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: storage,
  });
  return {
    values,
    writes,
    storage,
    read: (key) => JSON.parse(values.get(keys[key]) ?? "null"),
  };
}
