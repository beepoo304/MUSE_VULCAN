# Historia zmian

Wszystkie wpisy po polsku. Data: 2026-12-11, o ile nie zaznaczono inaczej.
## 2026-12-12 — wyczerpująca instrukcja instalacji u Anny

- Dodano `docs/INSTALACJA-2026-12-12.md`: instalacja krok po kroku, bez decyzji dla agenta, z fazami, procentami, obowiązkowymi kluczami uczniów, średnimi pobieranymi z eduVulcan i listą weryfikacji na żywo (w tym badge średnich w planie) przed zgłoszeniem gotowości.
- README linkuje do instrukcji na górze.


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

## 2026-12-11 — ujednolicony status odświeżania
- Wzorzec Zośka: Ela, Zośka i panele osobiste identyczne.
- „Pobrano: data godzina” i „ostatnia aktualizacja” w każdym panelu.
- Status w jednej kolumnie, bez rozjeżdżania na dwie kolumny.

## 2026-12-11 — wiadomości: tylko nagłówki

- Wszystkie profile: odświeżanie pobiera tylko nagłówki/listę, bez treści.
- Treść tylko po kliknięciu ikonki odśwież w widoku wiadomości; otwarcie nic nie pobiera.
- Bartek: data i godzina przy każdej wiadomości.

## 2026-12-11 — status 1:1, szybkie pobieranie

- Panele szkolne ujednolicone 1:1: „↻ Odśwież”, „Pobrano: data godzina”, status max 2 linie, bez akapitów.
- Szybka ścieżka cel <30 s: API w zalogowanej sesji zamiast klikania UI, równolegle, pomijanie sekcji świeżych <30 min, jeden zapis migawki.

## 2026-12-11 — kod paneli w prywatnym repo

- Dodano cały kod źródłowy 5 paneli do `code/` (klient, serwer, migracje, DATA-PLAN).
- Bez `app.db`, buildów, `node_modules`, haseł i kluczy uczniów (placeholder `{{KLUCZ_UCZNIA}}`).
- Tylko prywatne repo; publiczne bez zmian w tym kroku.

## 2026-12-11 — kolejka, pomiary, zapis częściowy, badge średnich

- Naprawiono kolejkę odświeżania we wszystkich profilach w kodzie: single-flight dedupe, stany w kolejce/w trakcie/wykonane/częściowe/błąd ze znacznikami czasu.
- Dodano pomiary etapów kolejka/pobieranie/zapis/łącznie liczone w kodzie, zapisywane w bazie i pokazywane w jednolinijkowym statusie.
- Dodano `savePartialSnapshot`: scalanie pobranych sekcji bez kasowania reszty; limit pobierania 90 s kończy się zapisem częściowym zamiast wiszenia.
- Pierwszeństwo na żądanie: natychmiastowy start PRIORYTET + monitoring ustępuje (najpierw kolejki, rutyna pomijana przy żądaniu, jedno krótkie zadanie rutynowe).
- Badge średniej: stała szerokość i nowrap, wartość w jednej linii bez łamania.
- Zaktualizowano kod 5 paneli w `code/` (bez haseł, kluczy uczniów, baz i node_modules).

## 2026-12-11 — linia czasów zawijana, brak mrugania i powrotu na Frekwencję

- Ela, Zośka, Ela osobisty, Zofia osobisty: linia czasów odświeżania (kolejka/pobieranie/zapis/łącznie) zawijana i nieucięta, czytelna na telefonie.
- Brak mrugania: `placeholderData: keepPreviousData` — poprzednie dane zostają podczas odpytywania/odświeżania.
- Bieżąca zakładka zapamiętywana — brak powrotu na Frekwencję po odświeżeniu/przeładowaniu widoku.
- Zaktualizowano kod tych 4 paneli w `code/` (bez haseł, kluczy uczniów, baz, node_modules i buildów). Tylko prywatne repo.

## 2026-12-11 — mruganie co kilka chwil podczas odświeżania (wszystkie panele)

- Bartek, Ela, Zośka, Ela osobisty, Zofia osobisty: linia statusu odświeżania ma stałą, zawsze zarezerwowaną wysokość (slot na dwie linie), więc zmiany faz (kolejka/pobieranie/zapis/wykonano) nie przesuwają treści przy odpytywaniu co 5 s.
- Poprzednie dane zostają na ekranie podczas refetch (`placeholderData: keepPreviousData`); ekran ładowania/błędu tylko przy braku danych; zakładka zapamiętywana, brak remountu zależnego od `fetchedAt`.
- Bez zmian logiki pobierania. Tylko prywatne repo.

## 2026-12-11 — pełna synchronizacja kodu 5 paneli

- Zsynchronizowano aktualny kod wszystkich 5 paneli do `code/` (klient, serwer, migracje, DATA-PLAN), w tym poprawkę mrugania.
- Bez haseł, kluczy uczniów (placeholder `{{KLUCZ_UCZNIA}}`), baz `app.db`, buildów i `node_modules`.
- Gotowe do odtworzenia 1:1 na telefonie Eli (panel `Ela osobisty`, tylko odczyt).

## 2026-12-11 — deduplikacja powiadomień

- Naprawiono duplikaty powiadomień w wątku „Powiadomienia eduVulcan”: rejestr `notifiedKeys` ze stabilnymi kluczami zmian w jedynym pliku stanu monitoringu, zapis klucza przed zgłoszeniem, jeden kanał wysyłki (raport końcowy zadania, bez dodatkowej wysyłki przez agenta).
- Starsza migawka panelu nie oznacza już „nowej” zmiany; decyduje brak klucza w rejestrze.

## 2026-12-12 — instalacja u Anny krok po kroku

- Dodano do README sekcję „Instalacja u Anny — krok po kroku, bez własnych decyzji”: tylko 3 panele rodzicielskie, kod kopiowany 1:1 z `code/`, jedyne zmiany to placeholdery klucza ucznia i ścieżki zależności.
- Obowiązkowa weryfikacja badge'ów średnich w planie Eli i Zośki przed zgłoszeniem gotowości; brak badge'ów = brak średnich w migawce, pobrać z eduVulcan i zapisać ponownie.
