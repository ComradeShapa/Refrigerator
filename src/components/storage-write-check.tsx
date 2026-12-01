"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  hasUnconfirmedWrite,
  subscribeToUnconfirmedWrite,
  verifyLastWrite,
} from "@/lib/storage";

export function StorageWriteCheck({ children }: { children: ReactNode }) {
  const blocked = useSyncExternalStore(
    subscribeToUnconfirmedWrite,
    hasUnconfirmedWrite,
    () => false
  );
  const [message, setMessage] = useState("");
  if (!blocked) return children;
  return (
    <section role="alert" className="mx-auto max-w-md space-y-3 p-4">
      <p>
        Не удалось подтвердить запись. Перед продолжением проверьте её
        результат.
      </p>
      {message && <p>{message}</p>}
      <Button
        onClick={() => {
          try {
            const outcome = verifyLastWrite();
            setMessage("");
            if (outcome)
              toast(
                outcome === "saved"
                  ? "Запись подтверждена"
                  : "Изменение не сохранено"
              );
          } catch {
            setMessage(
              "Результат по-прежнему неизвестен. Исходная операция заблокирована."
            );
          }
        }}
      >
        Проверить результат
      </Button>
    </section>
  );
}
