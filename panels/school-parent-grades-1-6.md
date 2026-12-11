# Panel rodzicielski — szkoła, skala ocen 1–6

Placeholdery: `{{IMIE_DZIECKA}}`, `{{KLASA}}`, `{{TENANT}}`.

Zakres: frekwencja (pierwsza i domyślna), wiadomości, plan lekcji, oceny, zadania i sprawdziany. Pełny dostęp opiekuna: odpisywanie, usprawiedliwienia, kasowanie.

Akcje panelu (kontrakt): `getsnapshot`, `savesnapshot` (pełny: messages, timetable ze zmianami, attendance, grades z weight/teacher, homework), `savemessagebody`, `requestrefresh`, `requestmessagebody`, `markmessageread`, `markgradesseen`, `createreplydraft`, `createmessage`, `deletereplydraft`, `createexcuserequest`, `deleteexcuserequest`, `requestmessagedelete`, `listoutbox`, `listrefreshrequests`, `listmessagebodyrequests`, `listmessagedeleterequests`, `listpendingrefreshrequests`, `listpendingbodyrequests`, `listpendingreplies`, `listpendingexcuses`, `listpendingmessagedeletes`, `markrefreshrequeststatus`, `markbodyrequeststatus`, `markreplystatus`, `markexcusestatus`, `markmessagedeletestatus`.

Oceny w skali 1–6; symbole (np, x/X, +, nb, bp itd.) i wpisy o wadze 0 nie wchodzą do średniej. Wygląd i zachowanie: patrz README (kropeczki zadań, ⇅ zastępstw, badge średniej, dzień z kropeczką bez planu pokazuje sprawdzian).
