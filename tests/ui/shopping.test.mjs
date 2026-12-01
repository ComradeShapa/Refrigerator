import "./dom.mjs";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { render, cleanup, screen, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ShoppingListView } from "../../src/components/shopping-list-view.tsx";
import { ProductStockList } from "../../src/components/product-stock-list.tsx";
import { StorageWriteCheck } from "../../src/components/storage-write-check.tsx";
import { Toaster } from "sonner";
import { list, item, product, keys, memory } from "../storage-fixture.mjs";
afterEach(cleanup);
const button = (name, root = screen) => root.getByRole("button", { name });
function open(component = ShoppingListView) {
  return render(h(StorageWriteCheck, null, h(component), h(Toaster)));
}
const user = () => userEvent.setup({ document });
async function manual(u) {
  await u.click(await screen.findByRole("button", { name: "Добавить пункт" }));
  await u.click(button(/Вручную/));
  await u.type(screen.getByLabelText("Название"), "Хлеб");
}
function failWrites(f, key, after = false) {
  const write = f.storage.setItem;
  f.storage.setItem = (k, v) => {
    if (k === keys[key]) {
      if (after) write(k, v);
      throw Error("quota");
    }
    write(k, v);
  };
  return () => {
    f.storage.setItem = write;
  };
}
test("ручной ввод, отказ, подтверждение и отмена увеличения, запись до исключения", async () => {
  const f = memory({ lists: [list], products: [] }),
    u = user();
  open();
  await manual(u);
  const restore = failWrites(f, "items");
  await u.click(button("Добавить"));
  assert.equal(screen.getByLabelText("Название").value, "Хлеб");
  assert.equal(f.read("items"), null);
  restore();
  await u.click(button("Добавить"));
  const quantity = f.read("items")[0].plannedQuantity;
  await manual(u);
  await u.click(button("Добавить"));
  await u.click(button("Отмена", within(screen.getByRole("alertdialog"))));
  assert.equal(f.read("items")[0].plannedQuantity, quantity);
  await u.click(button("Добавить"));
  failWrites(f, "items", true);
  await u.click(button("Увеличить"));
  assert.equal(f.read("items")[0].plannedQuantity, 2 * quantity);
  assert.equal(screen.queryByRole("dialog"), null);
});
test("количество черновика и удаление: отмена, ошибка и подтверждение", async () => {
  const f = memory({ lists: [list], items: [item], products: [] }),
    u = user();
  open();
  const edit = await screen.findByRole("button", {
    name: /Изменить количество:/,
  });
  await u.click(edit);
  await u.clear(screen.getByLabelText("Количество"));
  await u.type(screen.getByLabelText("Количество"), "7");
  await u.keyboard("{Escape}");
  assert.equal(f.read("items")[0].plannedQuantity, 2);
  await u.click(button(/Изменить количество:/));
  const input = screen.getByLabelText("Количество");
  await u.clear(input);
  await u.type(input, "4");
  let restore = failWrites(f, "items");
  await u.click(button("Сохранить"));
  assert.equal(input.value, "4");
  assert.equal(f.read("items")[0].plannedQuantity, 2);
  restore();
  await u.click(button("Сохранить"));
  assert.equal(f.read("items")[0].plannedQuantity, 4);
  await u.click(button(/Удалить пункт:/));
  await u.click(button("Отмена"));
  assert.equal(f.read("items").length, 1);
  await u.click(button(/Удалить пункт:/));
  restore = failWrites(f, "items");
  await u.click(button("Удалить"));
  assert.ok(screen.getByRole("alertdialog"));
  assert.equal(f.read("items").length, 1);
  restore();
  await u.click(button("Удалить"));
  assert.deepEqual(f.read("items"), []);
});
test("повторные нажатия, статусы, ошибка факта и возврат фокуса", async () => {
  const f = memory({
      lists: [list],
      items: [item, { ...item, id: "second", name: "Рис" }],
      products: [],
    }),
    u = user();
  open();
  const start = await screen.findByRole("button", { name: "Начать поход" });
  await act(async () => {
    start.click();
    start.click();
  });
  assert.equal(f.writes.filter((k) => k === keys.lists).length, 1);
  const card = within(screen.getByText("Хлеб").closest("li"));
  await u.click(button("Нет в магазине", card));
  assert.equal(document.activeElement, button(/Куплено:/, card));
  await u.click(button(/Вернуть/, card));
  assert.equal(document.activeElement, button(/Куплено:/, card));
  await u.keyboard("{Enter}");
  const input = card.getByLabelText(/Фактически куплено/);
  await u.clear(input);
  await u.type(input, "1.5");
  assert.equal(button(/Куплено: Рис/).disabled, true);
  const restore = failWrites(f, "items");
  await u.keyboard("{Enter}");
  assert.equal(input.value, "1.5");
  assert.equal(f.read("items")[0].status, "pending");
  restore();
  const confirm = button("Подтвердить", card);
  const writes = f.writes.length;
  await act(async () => {
    confirm.click();
    confirm.click();
    button(/Куплено: Рис/).click();
  });
  assert.equal(f.writes.length, writes + 1);
  assert.equal(f.read("items")[0].actualQuantity, 1.5);
  assert.equal(document.activeElement, button(/Изменить фактическое/, card));
  await u.keyboard("{Enter}");
  await u.clear(card.getByLabelText(/Фактически куплено/));
  await u.type(card.getByLabelText(/Фактически куплено/), "3{Enter}");
  assert.equal(f.read("items")[0].actualQuantity, 3);
});
test("выбор переноса, отмена, отказ и безопасное восстановление", async () => {
  const f = memory({
      lists: [{ ...list, status: "active" }],
      items: [
        { ...item, status: "bought", actualQuantity: 1 },
        { ...item, id: "i2", name: "Рис", status: "unavailable" },
      ],
      products: [],
    }),
    u = user();
  open();
  const finish = await screen.findByRole("button", { name: "Завершить поход" });
  await u.click(finish);
  await u.keyboard("{Escape}");
  assert.equal(f.writes.length, 0);
  await u.click(finish);
  let dialog = within(screen.getByRole("alertdialog"));
  await u.click(dialog.getAllByRole("checkbox")[1]);
  const restore = failWrites(f, "journal");
  await u.click(button("Завершить поход", dialog));
  assert.equal(dialog.getAllByRole("checkbox")[1].checked, false);
  assert.equal(dialog.getAllByRole("checkbox")[0].checked, true);
  restore();
  const recover = failWrites(f, "lists");
  await u.click(button("Завершить поход", dialog));
  assert.ok(screen.getByText("Нужно восстановить завершение похода"));
  assert.equal(screen.queryByText("Поход завершён"), null);
  recover();
  await u.click(button("Повторить сохранение"));
  assert.equal(f.read("products")[0].stock, 1);
  assert.equal(f.read("items").length, 3);
  assert.equal(f.read("journal"), null);
});
test("противоречивый журнал: блокировка без предложения повторить", async () => {
  const f = memory({ journal: { version: 0 } });
  open();
  await screen.findByRole("alert");
  assert.match(screen.getByRole("alert").textContent, /заблокировано/i);
  assert.equal(screen.queryByRole("button", { name: /Повторить/ }), null);
  assert.deepEqual(f.writes, []);
});
test("неоднозначное увеличение: проверка результата вместо повторного действия", async () => {
  const f = memory({ lists: [list], products: [], items: [item] }),
    u = user();
  open();
  await manual(u);
  await u.click(button("Добавить"));
  const name = screen.getByLabelText("Название");
  const read = f.storage.getItem,
    write = f.storage.setItem;
  let deny = false;
  f.storage.setItem = (k, v) => {
    write(k, v);
    if (k === keys.items) {
      deny = true;
      throw Error("interrupted");
    }
  };
  f.storage.getItem = (k) => {
    if (deny && k === keys.items) throw Error("offline");
    return read(k);
  };
  await u.click(button("Увеличить"));
  const preservedWhileBlocked = name.isConnected && name.value === "Хлеб";
  await u.click(button("Проверить результат"));
  assert.equal(f.writes.length, 1);
  deny = false;
  await u.click(button("Проверить результат"));
  await screen.findByRole("button", { name: "Добавить пункт" });
  assert.equal(preservedWhileBlocked, true);
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(name.isConnected, false);
  assert.equal(f.read("items")[0].plannedQuantity, 3);
  assert.equal(f.writes.length, 1);
});

test("неоднозначная запись не произошла: форма сохраняет ввод до явного повтора", async () => {
  const f = memory({ lists: [list], products: [], items: [] });
  const u = user();
  open();
  await manual(u);
  const name = screen.getByLabelText("Название");
  const quantity = screen.getByLabelText("Количество");
  const submit = button("Добавить");
  await u.clear(quantity);
  await u.type(quantity, "4");
  const read = f.storage.getItem;
  const write = f.storage.setItem;
  let deny = false;
  let attempts = 0;
  f.storage.setItem = (key, value) => {
    if (key !== keys.items) return write(key, value);
    attempts++;
    deny = true;
    throw Error("interrupted");
  };
  f.storage.getItem = (key) => {
    if (deny && key === keys.items) throw Error("offline");
    return read(key);
  };

  await u.click(submit);
  await u.click(button("Проверить результат"));
  assert.ok(screen.getByText(/Результат по-прежнему неизвестен/));
  await assert.rejects(u.click(submit), /pointer-events/);
  await u.keyboard("{Escape}");
  await u.tab();
  const keptFocus = document.activeElement === button("Проверить результат");
  assert.equal(screen.queryByRole("button", { name: "Добавить" }), null);
  assert.equal(attempts, 1);
  assert.deepEqual(f.read("items"), []);

  deny = false;
  f.storage.setItem = write;
  await u.click(button("Проверить результат"));
  assert.ok(
    screen.queryByLabelText("Название") === name,
    "Открытая форма должна сохранить поле"
  );
  assert.ok(keptFocus, "Tab должен оставаться в диалоге проверки");
  assert.equal(name.value, "Хлеб");
  assert.equal(quantity.value, "4");
  assert.deepEqual(f.writes, []);
  await u.click(button("Добавить"));
  assert.equal(f.writes.length, 1);
  assert.equal(f.read("items")[0].plannedQuantity, 4);
});

test("после перезагрузки метка блокирует экран до сверки", async (t) => {
  const f = memory({ lists: [list], products: [], items: [item] });
  const key = "fridge.unconfirmed-write.v1";
  window.sessionStorage.setItem(
    key,
    JSON.stringify({
      key: keys.items,
      before: JSON.stringify([item]),
      after: JSON.stringify([{ ...item, plannedQuantity: 4 }]),
    })
  );
  t.after(() => window.sessionStorage.removeItem(key));
  const u = user();
  open();
  assert.equal(screen.queryByRole("button", { name: "Добавить пункт" }), null);
  await u.click(button("Проверить результат"));
  await screen.findByRole("button", { name: "Добавить пункт" });
  assert.equal(window.sessionStorage.getItem(key), null);
  assert.deepEqual(f.read("items"), [item]);
  assert.deepEqual(f.writes, []);
});

test("быстрый редактор остатка после конфликта сохраняет только по Enter", async () => {
  const f = memory({ products: [product] });
  const u = user();
  open(ProductStockList);
  const edit = await screen.findByRole("button", { name: /Изменить остаток:/ });
  await u.click(edit);
  const stock = screen.getByRole("textbox", { name: /Остаток,/ });
  const adjustStock = (value) => {
    f.values.set(keys.products, JSON.stringify([{ ...product, stock: value }]));
  };
  adjustStock(9);
  await u.clear(stock);
  await u.type(stock, "12{Enter}");
  assert.match(screen.getByRole("alert").textContent, /Остаток — 9/);
  await u.clear(stock);
  await u.type(stock, "11");
  await u.tab();
  assert.ok(document.activeElement !== stock);
  assert.equal(f.read("products")[0].stock, 9);
  assert.deepEqual(f.writes, []);

  adjustStock(8);
  await u.click(stock);
  await u.keyboard("{Enter}");
  assert.match(screen.getByRole("alert").textContent, /Остаток — 8/);
  assert.equal(f.read("products")[0].stock, 8);
  await u.click(stock);
  await u.keyboard("{Enter}");
  assert.equal(f.read("products")[0].stock, 11);

  await u.click(button(/Изменить остаток:/));
  const freshStock = screen.getByRole("textbox", { name: /Остаток,/ });
  await u.clear(freshStock);
  await u.type(freshStock, "13");
  await u.tab();
  assert.equal(f.read("products")[0].stock, 13);
});

test("правка продукта после изменения остатков: слияние и подтверждение конфликта", async () => {
  const f = memory({ products: [{ ...product, stock: 10.12345 }] }),
    u = user();
  open(ProductStockList);
  await u.click(await screen.findByRole("button", { name: "Редактировать" }));
  const changedAt = "2026-11-20T12:00:00.000Z";
  function deduct(stock) {
    f.values.set(
      keys.products,
      JSON.stringify([
        {
          ...f.read("products")[0],
          stock,
          lastAutoDeductAt: changedAt,
          updatedAt: changedAt,
        },
      ])
    );
  }
  deduct(9);
  const name = screen.getByLabelText("Название");
  await u.clear(name);
  await u.type(name, "Кефир");
  await u.click(button("Сохранить"));
  assert.equal(f.read("products")[0].stock, 9);
  assert.equal(f.read("products")[0].lastAutoDeductAt, changedAt);
  await u.click(button("Редактировать"));
  const stock = screen.getByLabelText(/^Остаток/);
  await u.clear(stock);
  await u.type(stock, "12");
  deduct(8);
  await u.click(button("Сохранить"));
  assert.match(screen.getByRole("alert").textContent, /Остаток — 8/);
  assert.equal(stock.value, "12");
  assert.equal(f.read("products")[0].stock, 8);
  deduct(7);
  await u.click(button("Подтвердить замену"));
  assert.match(screen.getByRole("alert").textContent, /Остаток — 7/);
  await u.click(button("Подтвердить замену"));
  assert.equal(f.read("products")[0].stock, 12);
  assert.equal(f.read("products")[0].lastAutoDeductAt, changedAt);
});

test("автосписание: отказ записи не показывает подтверждение, следующий запуск учитывает день один раз", async (t) => {
  const today = new Date(2026, 9, 13, 12);
  t.mock.timers.enable({ apis: ["Date"], now: today.getTime() });
  const yesterday = new Date(2026, 9, 12, 12).toISOString();
  const f = memory({
    products: [{ ...product, dailyRate: 1, lastAutoDeductAt: yesterday }],
  });
  const restore = failWrites(f, "products");
  open(ProductStockList);
  await screen.findByText("Не удалось подтвердить обновление остатков");
  assert.equal(f.read("products")[0].stock, 10);
  assert.equal(f.read("products")[0].lastAutoDeductAt, yesterday);
  assert.equal(screen.queryByText(/Обновлены остатки за/), null);
  restore();
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await screen.findByText(/Обновлены остатки за/);
  assert.equal(f.read("products")[0].stock, 9);
  assert.equal(f.read("products")[0].lastAutoDeductAt, today.toISOString());
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  assert.equal(f.writes.length, 1);
});
test("ошибка списка при первом открытии не запускает заполнение каталога", async () => {
  const f = memory({ items: [{ ...item, status: "bad" }] });
  open();
  await screen.findByText(/Сохранённые данные повреждены/);
  assert.deepEqual(f.writes, []);
});
