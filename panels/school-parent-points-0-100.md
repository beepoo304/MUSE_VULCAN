# Panel rodzicielski — szkoła, punkty 0–100

Placeholdery: `{{IMIE_DZIECKA}}`, `{{KLASA}}`, `{{TENANT}}`.

Zakres jak panel 1–6: frekwencja (pierwsza i domyślna), wiadomości, plan lekcji, oceny, zadania i sprawdziany. Pełny dostęp opiekuna.

Akcje panelu (kontrakt): `getsnapshot`, `savesnapshot` (klucz ucznia tylko po stronie serwera + snapshot{messages, plan, attendance, grades, tasks}), `savemessagebody`, `requestrefresh`, `requestmessagebody`, `markmessageread`, `queuereply`, `queuenewmessage`, `queueexcuse`, `queuedeletion`, `getoutbox`, `listrefreshrequests`, `listbodyrequests`, `listpendingreplies`, `listpendingexcuses`, `listpendingdeletions`, `markrefreshrequest`, `markbodyrequest`, `markreply`, `markexcuse`, `markdeletion`. Kolejki mogą wymagać klucza ucznia — trzymaj go wyłącznie po stronie serwera, nigdy w repo ani UI.

Oceny: punkty 0–100, średnia ważona w punktach; nie przeliczaj na skalę 1–6. Zero wchodzi do średniej (chyba że poprawa/waga 0), symbole nie wchodzą. Wygląd i zachowanie: patrz README.
