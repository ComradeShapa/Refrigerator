"use client";

import {
  Fragment,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  getUnconfirmedWriteStatus,
  subscribeToUnconfirmedWrite,
  verifyLastWrite,
} from "@/lib/storage";

export function StorageWriteCheck({ children }: { children: ReactNode }) {
  const status = useSyncExternalStore(
    subscribeToUnconfirmedWrite,
    getUnconfirmedWriteStatus,
    () => null
  );
  const [message, setMessage] = useState("");
  const [revision, setRevision] = useState(0);
  const verifyButton = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  const verify = () => {
    try {
      const outcome = verifyLastWrite();
      setMessage("");
      if (outcome === "saved") {
        // Перечитываем данные и закрываем форму уже выполненной операции.
        setRevision((value) => value + 1);
        toast("Запись подтверждена");
      } else if (outcome === "unchanged") {
        toast("Изменение не сохранено");
      }
    } catch {
      setMessage(
        "Результат по-прежнему неизвестен. Исходная операция заблокирована."
      );
    }
  };

  return (
    <>
      {status !== "stored" && <Fragment key={revision}>{children}</Fragment>}
      <AlertDialog open={status !== null}>
        <AlertDialogContent
          className="z-[60] w-[calc(100%-2rem)] rounded-lg"
          onEscapeKeyDown={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const active = document.activeElement;
            previousFocus.current =
              active instanceof HTMLElement ? active : null;
            verifyButton.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (previousFocus.current?.isConnected)
              previousFocus.current.focus();
          }}
        >
          <AlertDialogTitle>Не удалось подтвердить запись</AlertDialogTitle>
          <AlertDialogDescription>
            Перед продолжением проверьте результат записи.
          </AlertDialogDescription>
          {message && <p role="alert">{message}</p>}
          <Button ref={verifyButton} onClick={verify}>
            Проверить результат
          </Button>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
