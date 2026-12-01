import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as store from "../src/lib/storage.ts";
import { addManualShoppingItem } from "../src/lib/shopping-items.ts";
import {
  changeDraftQuantity,
  startShoppingTrip,
} from "../src/lib/shopping-draft.ts";
import { changeActiveItem } from "../src/lib/shopping-active.ts";
import {
  completeShoppingTrip,
  loadCompletionPreview,
} from "../src/lib/shopping-completion-storage.ts";
import { applyDeductions } from "../src/lib/auto-deduction.ts";
import { keys, now, product, list, item, memory } from "./storage-fixture.mjs";

globalThis.window = {};
const fixed = JSON.parse(
  readFileSync(
    new URL("./fixtures/completion-5b.json", import.meta.url),
    "utf8"
  )
);
for (const [key, load, save, good, bad] of [
  [
    "products",
    store.loadProducts,
    store.saveProducts,
    product,
    { ...product, id: "bad", stock: "0" },
  ],
  [
    "lists",
    store.loadShoppingLists,
    store.saveShoppingLists,
    list,
    { ...list, id: "bad", status: "?" },
  ],
  [
    "items",
    store.loadShoppingItems,
    store.saveShoppingItems,
    item,
    { ...item, id: "bad", listId: "foreign", status: "?" },
  ],
  [
    "settings",
    store.loadSettings,
    store.saveSettings,
    { dayEndTime: "23:00", timezone: null },
    { dayEndTime: "25:00" },
  ],
]) {
  test(key + " — повреждение и ошибки чтения блокируют запись", async () => {
    for (const raw of [
      "null",
      "{",
      JSON.stringify(key === "settings" ? bad : [good, bad]),
    ]) {
      const f = memory();
      f.values.set(keys[key], raw);
      await assert.rejects(load());
      await assert.rejects(save(key === "settings" ? good : []));
      assert.equal(f.values.get(keys[key]), raw);
      assert.deepEqual(f.writes, []);
    }
    const f = memory();
    const read = f.storage.getItem;
    f.storage.getItem = (k) => {
      if (k === keys[key]) throw Error("denied");
      return read(k);
    };
    await assert.rejects(load());
    await assert.rejects(save(key === "settings" ? good : []));
    assert.deepEqual(f.writes, []);
  });
}
test("первый запуск, пустой каталог, legacy и неизвестные поля", async () => {
  const f = memory();
  assert.equal((await store.loadProducts()).length, 15);
  await store.saveProducts([]);
  assert.deepEqual(await store.loadProducts(), []);
  const legacy = {
    ...item,
    id: "other",
    status: "bought",
    actualQuantity: undefined,
    extra: { revision: 2 },
  };
  f.values.set(keys.items, JSON.stringify([legacy, { ...item, extra: 3 }]));
  const rows = await store.loadShoppingItems();
  assert.equal(rows[0].status, "pending");
  await store.saveShoppingItems(
    [rows[0], { ...rows[1], plannedQuantity: 4 }],
    rows
  );
  assert.deepEqual(f.read("items")[0], JSON.parse(JSON.stringify(legacy)));
  assert.equal(f.read("items")[1].extra, 3);
});
test("повреждённая дата списания или время окончания дня исключают списание", async () => {
  for (const badDate of [null, "?", "0", "2026-02-31T12:00:00Z"]) {
    const f = memory({
      settings: { dayEndTime: badDate ? "00:00" : "?", timezone: null },
      products: [{ ...product, dailyRate: 1, lastAutoDeductAt: badDate }],
    });
    let ran = false;
    await assert.rejects(async () => {
      const settings = await store.loadSettings();
      await store.updateProducts((products) => {
        ran = true;
        const r = applyDeductions({
          products,
          dayEndTime: settings.dayEndTime,
          now: new Date(now),
        });
        return {
          products: r.updatedProducts,
          changed: r.hasChanges,
          result: r,
        };
      });
    });
    assert.equal(ran, false);
    assert.deepEqual(f.writes, []);
  }
});
for (const outcome of ["saved", "unchanged", "unknown"])
  test("увеличение после исключения: " + outcome, async () => {
    const f = memory({ items: [item] });
    const rows = await store.loadShoppingItems();
    const next = addManualShoppingItem(
      rows,
      list.id,
      { name: item.name, unit: item.unit, quantity: 1, increaseItem: item },
      "unused",
      now
    );
    let deny = false;
    const read = f.storage.getItem;
    f.storage.getItem = (k) => {
      if (deny && k === keys.items) throw Error("denied");
      return read(k);
    };
    f.storage.setItem = (k, v) => {
      f.writes.push(k);
      if (outcome !== "unchanged") f.values.set(k, v);
      deny = outcome === "unknown";
      throw Error("quota");
    };
    if (outcome === "saved") await store.saveShoppingItems(next, rows);
    else await assert.rejects(store.saveShoppingItems(next, rows));
    if (outcome === "unknown") {
      await assert.rejects(store.saveShoppingItems(next));
      assert.throws(() => store.verifyLastWrite());
      deny = false;
      const after = f.values.get(keys.items);
      f.values.set(keys.items, "[]");
      assert.throws(() => store.verifyLastWrite());
      f.values.set(keys.items, after);
      assert.equal(store.verifyLastWrite(), "saved");
    }
    assert.equal(
      f.read("items")[0].plannedQuantity,
      outcome === "unchanged" ? 2 : 3
    );
    assert.equal(f.writes.length, 1);
  });
test("журнал из версии 5б: отказ контрольного чтения после записей, перезапуск, повтор", () => {
  const f = memory();
  for (const name of ["products", "lists", "items"])
    f.values.set(keys[name], fixed.before[name]);
  f.values.set(keys.journal, JSON.stringify(fixed));
  const read = f.storage.getItem;
  f.storage.getItem = (k) => {
    if (f.writes.length === 3 && k === keys.lists) throw Error("readback");
    return read(k);
  };
  assert.throws(() => store.recoverShoppingCompletion(), /readback/);
  assert.ok(f.values.has(keys.journal));
  f.storage.getItem = read;
  assert.equal(store.recoverShoppingCompletion(), true);
  assert.equal(store.recoverShoppingCompletion(), false);
  for (const name of ["products", "lists", "items"])
    assert.equal(f.values.get(keys[name]), fixed.after[name]);
  assert.equal(f.writes.length, 4);
});
test("неподтверждённое появление журнала не означает завершение", () => {
  const f = memory({
    lists: [{ ...list, status: "active" }],
    items: [{ ...item, status: "unavailable" }],
    products: [],
  });
  const preview = loadCompletionPreview(list);
  f.storage.setItem = () => {};
  assert.throws(() => completeShoppingTrip(preview, [], now, () => "unused"));
  assert.equal(f.read("lists")[0].status, "active");
});
for (const kind of ["manual", "catalog", "mixed"])
  test("полный цикл — " + kind, async () => {
    const f = memory({ products: [product] });
    await store.saveShoppingLists([list]);
    let items = [];
    if (kind !== "catalog")
      items = addManualShoppingItem(
        items,
        list.id,
        { name: "Хлеб", unit: "шт", quantity: 2 },
        "bread",
        now
      );
    if (kind !== "manual")
      items.push({
        ...item,
        id: "cat",
        name: null,
        unit: "л",
        productId: product.id,
      });
    items = changeDraftQuantity([list], items, list, items[0].id, 3, now);
    await store.saveShoppingItems(items);
    const lists = startShoppingTrip([list], items, list);
    await store.saveShoppingLists(lists);
    for (const [index, row] of items.entries())
      items = changeActiveItem(
        lists,
        items,
        list,
        row,
        index === 1
          ? { status: "unavailable" }
          : { status: "bought", quantity: 1 },
        now
      );
    await store.saveShoppingItems(items);
    const preview = loadCompletionPreview(list);
    let id = 0;
    completeShoppingTrip(preview, [preview.shortages[0].itemId], now, () =>
      String(++id)
    );
    const saved = new Map(f.values);
    globalThis.window = { localStorage: { ...f.storage } };
    const result = store.loadCompletionSnapshot();
    assert.equal(result.lists[0].status, "completed");
    assert.deepEqual(
      result.items.filter((x) => x.listId === list.id),
      items
    );
    assert.equal(result.lists[1].status, "draft");
    const transfers = result.items.filter(
      (x) => x.listId === result.lists[1].id
    );
    assert.equal(transfers.length, 1);
    assert.equal(transfers[0].plannedQuantity, 2);
    assert.equal(
      result.products.find((x) => x.id === "milk").stock,
      kind === "catalog" ? 11 : 10
    );
    if (kind !== "catalog")
      assert.equal(result.products.find((x) => x.name === "Хлеб").stock, 1);
    assert.throws(() => completeShoppingTrip(preview, [], now, () => "again"));
    assert.deepEqual(f.values, saved);
  });

test("после обновления вкладки сохранённые сведения разрешают только сверку", async () => {
  const f = memory({ items: [item] });
  const before = f.values.get(keys.items);
  const after = JSON.stringify([{ ...item, plannedQuantity: 3 }]);
  const marker = new Map([
    [
      "fridge.unconfirmed-write.v1",
      JSON.stringify({ key: keys.items, before, after }),
    ],
  ]);
  window.sessionStorage = {
    getItem: (k) => marker.get(k) ?? null,
    removeItem: (k) => marker.delete(k),
  };
  try {
    await assert.rejects(store.saveShoppingItems([]), store.UnconfirmedWrite);
    f.values.set(keys.items, "[]");
    assert.throws(() => store.verifyLastWrite(), store.UnconfirmedWrite);
    assert.equal(marker.size, 1);
    f.values.set(keys.items, before);
    assert.equal(store.verifyLastWrite(), "unchanged");
    assert.equal(marker.size, 0);
    assert.deepEqual(f.writes, []);
  } finally {
    delete window.sessionStorage;
  }
});
test("отключённое хранилище не подменяется настройками и пустыми списками", async () => {
  const original = globalThis.window;
  try {
    globalThis.window = {
      get localStorage() {
        throw Error("denied");
      },
    };
    for (const load of [
      store.loadSettings,
      store.loadShoppingLists,
      store.loadShoppingItems,
      store.loadProducts,
    ])
      await assert.rejects(load());
  } finally {
    globalThis.window = original;
  }
});

test("отказ сохранения сведений о попытке останавливает изменение основного ключа", async () => {
  const f = memory({ items: [item] });
  window.sessionStorage = {
    getItem: () => null,
    setItem() {
      throw Error("quota");
    },
  };
  try {
    await assert.rejects(store.saveShoppingItems([]), /quota/);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.read("items"), [item]);
  } finally {
    delete window.sessionStorage;
  }
});
