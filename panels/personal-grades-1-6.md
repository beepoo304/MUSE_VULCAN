# Panel osobisty dziecka — read-only, skala 1–6

Placeholdery: `{{IMIE_DZIECKA}}`, `{{KLASA}}`, `{{TENANT}}`.

Tylko odczyt: frekwencja (pierwsza i domyślna), wiadomości, plan lekcji, oceny, zadania i sprawdziany. Bez odpisywania, usprawiedliwień i kasowania. Dziecko widzi wyłącznie własne dane.

Akcje panelu (kontrakt): `getsnapshot` + `savesnapshot` (zapisuje tylko monitoring). Układ identyczny z panelem osobistym punktowym; różnią się tylko dane i skala ocen (1–6). Wygląd i zachowanie: patrz README.
