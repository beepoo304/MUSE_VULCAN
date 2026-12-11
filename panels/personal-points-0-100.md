# Panel osobisty dziecka — read-only, punkty 0–100

Placeholdery: `{{IMIE_DZIECKA}}`, `{{KLASA}}`, `{{TENANT}}`.

Tylko odczyt: frekwencja (pierwsza i domyślna), wiadomości, plan lekcji, oceny, zadania i sprawdziany. Bez odpisywania, usprawiedliwień i kasowania. Dziecko widzi wyłącznie własne dane.

Akcje panelu (kontrakt): `getsnapshot` + `savesnapshot` (zapisuje tylko monitoring). Układ identyczny z panelem osobistym 1–6; oceny punktowe 0–100 ze średnią ważoną w punktach. Wygląd i zachowanie: patrz README.
