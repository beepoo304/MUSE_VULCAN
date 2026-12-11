# Panel rodzicielski — przedszkole

Placeholdery: `{{IMIE_DZIECKA}}`, `{{GRUPA}}`, `{{TENANT}}`.

Zakres: wejście/wyjście + wiadomości. Karta „Dzisiaj" (wejście/wyjście), zakładki Wejście/Wyjście, Wiadomości (Odebrane/Kosz), nadawcza.

Akcje panelu (kontrakt): `getsnapshot`, `savesnapshot` (częściowy: attendance/messages osobno), `savemessagebody`, `requestrefresh`, `requestmessagebody`, `markmessageread`, `createreplydraft`, `deletereplydraft`, `deletemessage`, `listoutbox`, `listtrash`, `listpendingrefreshrequests`, `listpendingbodyrequests`, `listpendingreplies`, `listpendingmessagedeletions`, `markrefreshstatus`, `markreplystatus`, `markmessagedeletionstatus`.

Zasady: odświeżenie w skrzynce = lista + treści wszystkich wiadomości naraz; otwarcie pokazuje treść i oznacza przeczytaną; „Wyślij" od razu, status po weryfikacji w wysłanych; kasowanie do Kosza. Monitoring wejścia/wyjścia co 5 min w godzinach placówki (lub według konfiguratora).
