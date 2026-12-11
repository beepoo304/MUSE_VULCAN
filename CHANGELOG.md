# Historia zmian

Wszystkie wpisy po polsku. Data: 2026-12-11, o ile nie zaznaczono inaczej.

## 2026-12-11 — wersja początkowa paneli eduVulcan

- Utworzono panele rodzicielskie: Bartek (przedszkole, wejście/wyjście i wiadomości), Ela i Zośka (wiadomości, plan, frekwencja, oceny, zadania i sprawdziany).
- Utworzono panele osobiste tylko do odczytu: Ela osobisty i Zofia osobisty, bez odpisywania, usprawiedliwień i kasowania.
- Ustalono jeden login opiekuna dla wszystkich dzieci; login wyłącznie w Secure Vault, nigdy hasło w czacie ani repo.
- Monitoring w tle niezależny od telefonu: Bartek co 5 min, wiadomości co ok. 15 min, oceny/zadania/plan co ok. 30 min, kolejki paneli co 5 min.
- Frekwencja dziewczynek: dwa sprawdzenia co 5 min od początku każdej lekcji, osobno według planu każdej, potem cisza do następnej lekcji.
- Powiadomienia tylko o zmianach, krótko tekstem, bez głosówek, bez okresowych podsumowań i bez powielania.

## 2026-12-11 — wiadomości

- Odświeżanie na żądanie w skrzynce odbiorczej: lista i treści wszystkich wiadomości pobierane naraz.
- Otwarcie wiadomości pokazuje treść od razu i oznacza ją jako przeczytaną także w eduVulcan.
- Odpowiedź zwykłym przyciskiem „Wyślij”, bez dodatkowego potwierdzania; status „Wysłana” dopiero po weryfikacji w wysłanych eduVulcan.
- Dodano kasowanie wiadomości i Kosz ze statusem usunięcia oraz podglądem treści.
- Usunięto czerwony baner liczby nieprzeczytanych spod nagłówka; zostaje tylko badge przy zakładce Wiadomości.

## 2026-12-11 — frekwencja, plan i oceny

- Frekwencja jako pierwsza i domyślna zakładka; cały dzień lekcji, nieodbyte/niewpisane na szaro, małe ikony statusów.
- Statystyki frekwencji przebudowano na czytelne wiersze: każda liczba z własnym opisem i kolorową kropką.
- Średnia przedmiotu na planie lekcji jako kolorowy badge bez napisu „śr.”, wyrównany w pionie we wszystkich wierszach.
- Badge zadań na planie: sprawdzian koralowy, kartkówka żółta, zadanie miętowe.
- Kropeczki pod datą w kalendarzu planu za sprawdzian/kartkówkę/zadanie, także w kolejnych tygodniach.
- Dotknięcie dnia z kropeczką pokazuje sprawdzian/kartkówkę/zadanie nawet bez planu na ten dzień.
- Zastępstwa i zmiany w planie oznaczane fioletowym pionowym znacznikiem ⇅ pod datą; przy lekcji stara wartość przekreślona, nowa ze strzałką.
- „Nowa ocena” tylko z bieżącego tygodnia. Szczegóły ocen identyczne u obu dziewczynek: za co, waga, data, nauczyciel.
- Zośka: punkty 0–100 i średnia ważona w punktach, bez przeliczania na 1–6. Ela: skala 1–6.
- Do średniej tylko wpisy liczbowe o wadze >0 niezastąpione poprawą; symbole np/nb/bp/+/B/C/x/Z/A poza średnią; zero punktowe wchodzi, o ile nie zastąpi go poprawa.

## 2026-12-11 — standaryzacja i repozytoria

- Panele Eli, Zośki i panele osobiste wyrównano do jednego standardu: układ, kolejność zakładek, czcionki, badge, statystyki.
- Mniejsze teksty w całej aplikacji, wzorzec schludności panelu Bartka.
- Przygotowano prywatne repo rodzinne `MUSE_VULCAN` oraz publiczne repo szablonów bez danych osobowych.
- Dodano szczegółowe README po polsku i niniejszą historię zmian do obu repozytoriów.
- Odświeżanie na żądanie działa od razu po kliknięciu (zadanie agenta z akcji panelu), nie co 5 min; monitoring co 5 min tylko jako zabezpieczenie kolejek.

## 2026-12-11 — priorytet odświeżania na żądanie

- Przyczyna opóźnień: jedna wspólna przeglądarka — żądanie odświeżenia czekało w kolejce za rutynowym zadaniem monitoringu.
- Monitoring zaczyna przebieg od kolejek na żądanie; przy oczekującym żądaniu obsługuje tylko je i pomija rutynę.
- Rutyna tylko dla sprawdzeń po terminie, jedno krótkie zadanie przeglądarki, ponowne sprawdzenie kolejek przed kolejnym krokiem.
- Zadania na żądanie oznaczone PRIORYTET; panel pokazuje „W kolejce” vs „Pobieram z eduVulcan…”.

## 2026-12-11 — odświeżanie przyrostowe
- Wszystkie profile: tylko nowe/zmienione dane.
- Wiadomości z treścią nieotwierane ponownie.
- Średnie z eduVulcan, nie liczone.

## 2026-12-11 — wiadomości: treść tylko na żądanie

- We wszystkich panelach odświeżanie pobiera tylko nagłówki/listę wiadomości, bez treści; zastępuje to wcześniejszy zapis o pobieraniu treści wszystkich wiadomości przy odświeżeniu.
- Treść wiadomości pobiera się dopiero na żądanie, ikonką odśwież w widoku pojedynczej wiadomości.
