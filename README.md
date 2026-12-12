# MUSE_VULCAN — panele eduVulcan rodziny Pawła i Anny


> **Instalacja u Anny (2026-12-12):** wykonaj wyczerpującą instrukcję krok po kroku z [`docs/INSTALACJA-2026-12-12.md`](docs/INSTALACJA-2026-12-12.md). Bez własnych decyzji; nie zgłaszaj gotowości bez badge'ów średnich w planie.

Prywatna, szczegółowa instrukcja dla agenta Muse na nowym telefonie. Odtwórz panele 1:1 według tego README, szablonów w `panels/` i historii w [`CHANGELOG.md`](CHANGELOG.md).

**Bez sekretów:** w repo nie ma haseł, loginów, kluczy uczniów ani identyfikatorów skrzynek. Login eduVulcan użytkownik zapisuje wyłącznie w Secure Vault swojego Muse. Nigdy nie proś o hasło w czacie. Klucze uczniów trzymaj wyłącznie po stronie serwera panelu, nigdy w UI ani repo.

## ⚠️ WYMAGANE przy instalacji: klucze uczniów

**Sam login z Secure Vault NIE wystarczy.** Każdy panel dziecka wymaga **jego własnego klucza ucznia (`pupilKey`) z eduVulcan** — osobno Bartek, osobno Ela, osobno Zośka (także panele osobiste). Bez klucza panel nie pobierze danych dziecka; komunikat o wymaganym zalogowaniu/braku danych może oznaczać właśnie brak klucza, a nie błąd logowania.

Agent instalujący panele **musi** przy instalacji:

1. Ustalić klucz każdego dziecka z zalogowanej sesji eduVulcan (np. `api/Context`) albo poprosić o niego użytkownika.
2. Wpisać klucz **wyłącznie po stronie serwera** danego panelu, zastępując placeholder `{{KLUCZ_UCZNIA}}` (w `code/*/server/src/actions.ts`).
3. **Nigdy** nie wpisywać kluczy do tego repo, do UI panelu ani do pamięci długoterminowej i nie commitować ich na GitHub.

## Instalacja u Anny — krok po kroku, bez własnych decyzji

Wykonaj dokładnie w tej kolejności. Niczego nie upraszczaj, nie projektuj od nowa i nie zastępuj kodu własną wersją.

1. Utwórz tylko 3 panele rodzicielskie: `Bartek`, `Ela`, `Zośka`. Nie twórz paneli osobistych.
2. Dla każdego panelu skopiuj kod 1:1 z repo: Bartek z `code/bartek/`, Ela z `code/ela/`, Zośka z `code/zoska/` — klient, serwer, migracje, `space.json`, `package.json`, DATA-PLAN. Jedyna dozwolona zmiana w kodzie: placeholder `{{KLUCZ_UCZNIA}}` zamień na klucz tego dziecka, wyłącznie po stronie serwera; oraz `{{SPACE_DEPS}}` na lokalną ścieżkę zależności scaffoldingu. Żadnych innych zmian, skrótów ani „ulepszeń”.
3. Login eduVulcan zapisz tylko w Secure Vault Anny. Nie proś o hasło w czacie. Tenant: `katowice`. Jeden login opiekuna obejmuje troje dzieci.
4. Klucze uczniów są obowiązkowe, osobny dla każdego dziecka. Ustal je z zalogowanej sesji (`api/Context`) albo poproś Annę. Bez klucza panel nie działa — to nie jest opcjonalne.
5. Zaloguj się do eduVulcan sesją przeglądarki. Pobierz pierwsze dane każdego dziecka i zapisz pełną migawkę. Komunikat „wymagane zalogowanie” przed pierwszym zapisem znaczy brak migawki, nie błąd logowania — nie loguj ponownie, dokończ pobieranie i zapis.
6. Średnie pobieraj z eduVulcan, nigdy nie licz sam. Ela: skala 1–6. Zośka: punkty 0–100, średnia ważona w punktach, nigdy nie przeliczaj na 1–6. Średnie muszą trafić do migawki (sekcja średnich przedmiotów), inaczej plan nie pokaże badge'ów.
7. Odświeżanie: tylko nagłówki wiadomości; treść tylko po ikonce odśwież w widoku wiadomości. Odświeżanie startuje od razu po kliknięciu i ma priorytet przed monitoringiem. Limit pobierania 90 s, potem zapis częściowy (`savePartialSnapshot`), bez kasowania reszty migawki.
8. Ustaw monitoring: Bartek co 5 min w godzinach przedszkola; wiadomości co ok. 15 min; oceny/zadania/sprawdziany/plan co ok. 30 min; frekwencja Eli i Zośki osobno — dwa sprawdzenia co 5 min od początku każdej lekcji, potem cisza.
9. Powiadomienia tylko o zmianach, każda zmiana raz (rejestr `notifiedKeys`), krótko tekstem po polsku, jedna pozycja w linijce, w osobnym wątku „Powiadomienia eduVulcan”. Bez duplikatów i bez podsumowań okresowych.
10. Weryfikacja przed zgłoszeniem „gotowe” — sprawdź na żywo każdy panel: Bartek pokazuje wejście/wyjście i wiadomości z datami; Ela i Zośka pokazują frekwencję, wiadomości, plan, oceny, zadania. W planie Eli i Zośki przy lekcjach są kolorowe badge średnich w prawej kolumnie, w jednej linii, bez napisu „śr.”. Jeśli badge'ów brak: przyczyna jest w danych — sprawdź, czy migawka zawiera średnie i czy zapis był pełny; pobierz średnie z eduVulcan i zapisz ponownie. Nie zgłaszaj gotowości bez badge'ów.
11. Raport końcowy krótko: co działa, co nie, przyczyna. Bez kart i screenów.

## Kto co dostaje

- **Anna (mama) i Paweł (tata):** panele rodzicielskie `Bartek`, `Ela`, `Zośka`.
- **Ela:** tylko `Ela osobisty`, wyłącznie odczyt. Bez odpisywania, usprawiedliwień i kasowania.
- **Zośka (Zofia):** tylko `Zofia osobisty`, wyłącznie odczyt. Bez odpisywania, usprawiedliwień i kasowania.
- Każda osoba ma własne konto Muse i własnego agenta. Panele odtwarzasz z tego repo na jej telefonie; nie udostępniasz paneli publicznym linkiem.

## Dzieci

- **Bartek** — przedszkole, grupa „6l Zajączki”. Tylko wejście/wyjście i wiadomości.
- **Ela** — klasa 7b. Wiadomości, plan lekcji, frekwencja, oceny, zadania i sprawdziany. Skala ocen **1–6**.
- **Zośka** — klasa 2c. Ten sam zakres co Ela, ale ocenianie **punktowe 0–100 ze średnią ważoną w punktach**. Nigdy nie przeliczaj punktów na skalę 1–6.
- Tenant eduVulcan: `katowice`. Jeden login opiekuna obejmuje wszystkie dzieci.

Mapowanie szablonów:

- Bartek: `panels/preschool-parent.md`
- Ela rodzicielski: `panels/school-parent-grades-1-6.md`
- Zośka rodzicielski: `panels/school-parent-points-0-100.md`
- Ela osobisty: `panels/personal-grades-1-6.md`
- Zofia osobisty: `panels/personal-points-0-100.md`

## Monitoring i interwały

Ustaw monitoring w tle niezależnie od telefonu użytkownika. Używaj zalogowanej sesji przeglądarki; po wygaśnięciu zaloguj ponownie loginem z Secure Vault. Gdy się nie uda: jedno krótkie powiadomienie tekstowe, potem cisza do zalogowania.

- Bartek wejście/wyjście: co **5 min** w dni robocze w godzinach przedszkola (ok. 6:30–17:00).
- Wiadomości dzieci: co ok. **15 min**.
- Oceny, zadania, sprawdziany i plan dziewczynek: co ok. **30 min**.
- Frekwencja Eli i Zośki osobno według planu każdej: **dwa sprawdzenia co 5 min od początku każdej lekcji**, potem cisza do następnej lekcji. Nauczyciele wpisują frekwencję na początku lekcji.
- Odświeżanie na żądanie, treści, odpowiedzi, usunięcia i usprawiedliwienia: **od razu po kliknięciu** w panelu (akcja panelu natychmiast uruchamia zadanie agenta pobierające dane z eduVulcan); monitoring co **5 min** jest tylko zabezpieczeniem kolejek, gdyby zadanie nie wystartowało.

Powiadomienia tylko o zmianach: wejście/wyjście Bartka, nowa wiadomość, nowa ocena, nieobecność/spóźnienie, nowe zadanie/sprawdzian/kartkówka, zmiana w planie, wysłana odpowiedź, błąd. Bez okresowych podsumowań, bez powielania, krótko tekstem, bez głosówek i bez zbędnych komentarzy. Gdy nic się nie zmieniło i kolejki puste — cisza.

### Deduplikacja powiadomień (ta sama zmiana tylko raz)

- Monitoring trzyma rejestr `notifiedKeys` w jedynym pliku stanu (`hidden_files/state.json` celu monitoringu); starych plików stanu nie używa.
- Każda zmiana ma stabilny klucz, np. `bartek-exit-2026-12-11-14:22`, `zoska-grade-2026-12-11-hiszpanski-33-poprawa`, `ela-msg-2026-12-11-14:46-grecka-otremba-informacje`.
- Klucz już w rejestrze = zmiana zgłoszona: nie powiadamiać ponownie, nawet gdy migawka panelu jest starsza. Nowe klucze zapisać do rejestru przed zgłoszeniem.
- Jeden kanał wysyłki: powiadomienie tylko w raporcie końcowym zadania, dostawa kieruje je do wątku powiadomień. Agent nie wysyła go dodatkowo sam — to był powód duplikatów.
- Korekta zgłoszonej zmiany to nowy klucz z dopiskiem `-korekta`, zgłaszana raz.


Rozwiązania oszczędne tokenowo: skrypty w tle bez modelu tam, gdzie się da; model głównie przy zmianie/alarmie. Przy długiej pracy raportuj postęp/procent.

## Kolejki paneli rodzicielskich

- Odświeżenie w skrzynce odbiorczej pobiera naraz listę wiadomości, treści wszystkich wiadomości z listy i pozostałe dane panelu; zapisuje migawkę.
- Otwarcie wiadomości pokazuje treść od razu i oznacza ją jako przeczytaną także w eduVulcan.
- Odpowiedź: zwykły przycisk „Wyślij”, bez dodatkowego potwierdzania. Wysyłaj od razu, zweryfikuj w wysłanych eduVulcan i dopiero wtedy oznacz „Wysłana”.
- Kasowanie do Kosza ze statusem usunięcia w eduVulcan i podglądem treści. Usunięta nie wraca przy kolejnych pobraniach.
- Usprawiedliwienia wysyłaj tylko, gdy rodzic utworzył je w panelu.

## Wygląd i układ

Ciemny granat: tło `#0B1424`, karta `#14243A`, chipy `#1B304B`, akcent `#63B8FF`, tekst `#F3F7FC`, muted `#A8B7CA`, błąd `#FF8A80`. Karty 16 px, małe teksty (tytuły list 14 px, podpisy 12 px), minimalistycznie, bez powielania informacji. Liczba nieprzeczytanych tylko jako badge przy zakładce Wiadomości, bez czerwonego banera w nagłówku. Panele Eli i Zośki oraz panele osobiste mają identyczny układ, kolejność i rozmiary czcionek; różnią się tylko danymi i skalą ocen.

Kolejność zakładek szkolnych: **Frekwencja (pierwsza i domyślna), Wiadomości, Plan lekcji, Oceny, Zadania i sprawdziany**.

## Frekwencja

Cały dzień lekcji ze statusami; nieodbyte/niewpisane na szaro. Małe ikony 24–32 px: zielona buźka = obecność, czerwony X = nieobecność. Podzakładki Tydzień / Statystyki / Przedmioty, pasek tygodnia z czerwonymi kropkami pod dniami z nieobecnościami, LEGENDA. Statystyki czytelnie: każda liczba w osobnym wierszu z opisem i kolorową kropką (Obecności / Nieobecności / Usprawiedliwione / Spóźnienia / Zwolnienia), nigdy ciąg liczb po ukośnikach. Przycisk „Usprawiedliw” tylko w panelach rodzicielskich.

## Plan lekcji

Podzakładki Plan / Zastępstwa. Pasek tygodnia pon–nie ze skrótem miesiąca (np. GRU), dziś w niebieskim kole, strzałki zmiany tygodnia. Niebieskie numery lekcji, przedmiot, godziny, sala; bieżąca lekcja podświetlona na niebiesko.

- Badge przy lekcji: sprawdzian koralowy `#FF8A80`, kartkówka żółta `#FFD166`, zadanie miętowe `#80CBC4`.
- Średnia przedmiotu: sam kolorowy badge z wartością, bez napisu „śr.”, w stałej prawej kolumnie, wszystkie wyrównane w pionie.
- Kropeczki pod datą: czerwona = sprawdzian, żółta = kartkówka, miętowa = zadanie; kartkówka i sprawdzian tego samego dnia = dwie kropeczki. Także w kolejnych tygodniach.
- Zastępstwo/zmiana: fioletowy pionowy znacznik **⇅** pod datą, pod kropeczkami. Przy lekcji badge ZASTĘPSTWO/Zmiana, stara wartość przekreślona, nowa ze strzałką. Pokazuj zastępstwa, zmiany sali, przeniesienia, odwołania, zmiany nauczyciela/przedmiotu.
- Dotknięcie dnia z kropeczką pokazuje sprawdzian/kartkówkę/zadanie tego dnia nawet bez planu na ten dzień. Pozycje bez pasującej lekcji dopisz pod listą lekcji, bez dublowania.

## Oceny

Widok skrócony i szczegółowy identyczny u obu dziewczynek: za co ocena (typ + opis), waga, data, nauczyciel, średnia przedmiotu.

Do średniej wchodzą tylko wpisy liczbowe o wadze >0, niezastąpione poprawą. Symbole np/NP, nb, bp, +, B, C, x/X, Z/z, A nie wchodzą niezależnie od wagi. Zero u Zośki wchodzi, chyba że zastąpi je poprawa albo ma wagę 0. Wpisy „p”/„p0” zastąpione poprawą — liczy się poprawa. Średnia 0 bez ocen liczbowych to placeholder: pokaż brak średniej. „Nowa ocena” tylko z bieżącego tygodnia (poniedziałek–niedziela).

## Zadania, wiadomości, Bartek

Zadania: filtry, „Nadchodzące (N)”, etykiety Dziś/Jutro, badge nowych na zakładce znika po otwarciu. Informuj o nowych sprawdzianach/kartkówkach/zadaniach.

Wiadomości rodzicielskie: Odebrane / Wysłane / Kosz, szukaj, „✎ Napisz”, awatary.

Bartek: karta „Dzisiaj” wejście/wyjście, zakładki Wejście/Wyjście, Wiadomości (Odebrane/Kosz), te same zasady odświeżania, odpowiedzi i kasowania.

### Priorytet: na żądanie przed monitoringiem

Przeglądarka i sesja eduVulcan są jedne i wspólne dla zadań na żądanie oraz rutynowego monitoringu — zadanie uruchomione wcześniej blokuje późniejsze. Dlatego:

- Kliknięcie „Odśwież” (i treść, odpowiedź, usunięcie, usprawiedliwienie) ma **pierwszeństwo przed rutynowym monitoringiem**. Zadanie panelu startuje od razu, z oznaczeniem PRIORYTET.
- Przebieg monitoringu zaczyna od sprawdzenia kolejek na żądanie, jeszcze przed przeglądarką. Jeśli cokolwiek oczekuje, obsługuje **wyłącznie to** i kończy przebieg; rutynę pomija w całości (wykona ją następny przebieg).
- Rutyna obejmuje tylko sprawdzenia, których termin minął, w jednym krótkim zadaniu przeglądarki (cel: zwolnić przeglądarkę w <5 min). Żadnego pełnego przeglądu wszystkich dzieci co 5 min.
- Przed kolejnym krokiem rutynowym monitoring ponownie sprawdza kolejki; nowe żądanie przerywa rutynę.
- Panel rozróżnia statusy: „W kolejce” (zadanie jeszcze nie ruszyło) i „Pobieram z eduVulcan…” (zadanie ruszyło). Próg uznania żądania za zawieszone: 10 min; świeże żądanie nie jest dublowane ani kasowane.

## Endpointy eduVulcan

Sesja zalogowana, nagłówki anty-CSRF jak strona:

- `uczen.eduvulcan.pl/katowice/api/Context`, `EwidencjaObecnosci`, `PlanZajec`, `Frekwencja`, `SprawdzianyZadaniaDomowe`
- `wiadomosci.eduvulcan.pl/katowice/api/Skrzynki`, `Odebrane`, `WiadomoscSzczegoly` (oznacza jako przeczytaną)

Regulamin eduVULCAN ogranicza automatyczne pobieranie; automatyzacja na odpowiedzialność właściciela konta. Poinformuj o tym przed uruchomieniem monitoringu.

## Historia zmian

Pełna historia po polsku: [`CHANGELOG.md`](CHANGELOG.md).

## Odświeżanie przyrostowe i średnie (2026-12-11)

- Wszystkie profile: rodzicielskie i osobiste.
- Porównanie z migawką, tylko nowe/zmienione dane.
- Wiadomości z treścią nieotwierane ponownie.
- Średnie pobierane z eduVulcan, nie liczone przez agenta.

## Ujednolicony status odświeżania (2026-12-11)

- Wzorzec: panel Zośki. Ela, Zośka, Ela osobisty i Zofia osobisty mają identyczny nagłówek, status i układ.
- Nagłówek: „Dziennik eduVulcan · ostatnia aktualizacja: DD.MM.RRRR GG:MM”.
- Pod zakładkami: „Pobrano: DD.MM.RRRR GG:MM” i przycisk „Odśwież” po prawej. Nie „Stan na …”.
- Status odświeżania: jedna kolumna wyrównana do lewej, mała czcionka, krótkie linie:
  - „⟳ Pobieram z eduVulcan…” / „Rozpoczęto: DD.MM.RRRR GG:MM”, albo
  - „◷ W kolejce” / „Zgłoszono: DD.MM.RRRR GG:MM”.
- Tekst statusu nie rozjeżdża się na dwie kolumny i nie jest rozciągany; ikona w linii z tekstem, data w osobnej linii pod spodem. Bez długiego akapitu wyjaśniającego (maks. „Widok odświeży się sam.”).
- „Ponów” tylko po zawieszeniu/błędzie. Po zakończeniu daty „Pobrano” i „ostatnia aktualizacja” zmieniają się na nowe, a status znika.

## Kod paneli w repo (2026-12-11)

Cały kod źródłowy paneli jest w `code/` — do wglądu i pomocy innego agenta:

- `code/bartek/` — panel rodzicielski Bartka (przedszkole).
- `code/ela/` — panel rodzicielski Eli (skala 1–6).
- `code/zoska/` — panel rodzicielski Zośki (punkty 0–100).
- `code/ela-osobisty/` — panel osobisty Eli, tylko odczyt.
- `code/zofia-osobisty/` — panel osobisty Zośki, tylko odczyt.

Każdy katalog: `client/` (React, `client/src/App.tsx`), `server/src/actions.ts` i `schema.ts`, migracje `drizzle/`, `space.json`, `package.json`, `DATA-PLAN.md`, `AGENTS.md`.

**Bez sekretów i bez danych:** nie ma `app.db` (migawki, wiadomości, oceny), `node_modules`, buildów (`dist/`, `.space-build/`), haseł ani loginów. Klucze uczniów w `server/src/actions.ts` zastąpione placeholderem `{{KLUCZ_UCZNIA}}` — przy odtwarzaniu wpisz prawdziwy klucz wyłącznie po stronie serwera swojego panelu, nigdy nie commituj go do repo. Ścieżka zależności `lucide-react` w `package.json`/`bun.lock` zastąpiona `{{SPACE_DEPS}}` (lokalna ścieżka scaffoldingu Muse).

Konfiguracja rodzinna w kodzie zostaje: imiona, klasy/grupa, tenant `katowice`, skale ocen. Login eduVulcan tylko w Secure Vault.

## Wiadomości: tylko nagłówki (2026-12-11)

- Odświeżanie pobiera tylko nagłówki/listę wiadomości, bez treści — we wszystkich profilach.
- Otwarcie wiadomości nic nie pobiera.
- Treść pobierana tylko po kliknięciu ikonki odśwież w widoku wiadomości, jeśli użytkownik chce.
- U Bartka każda wiadomość pokazuje datę i godzinę.

## Status odświeżania 1:1 i szybkie pobieranie (2026-12-11)

- Panele szkolne identyczne: przycisk tekstowy „↻ Odśwież”, „Pobrano: data godzina” w jednej linii, status max 2 krótkie linie, bez akapitów.
- Diagnoza 2–3 min: klikanie po widokach UI sekcja po sekcji + jedna wspólna przeglądarka/kolejka + pobieranie wszystkich sekcji mimo samych nagłówków.
- Szybka ścieżka, cel <30 s: wywołania API w zalogowanej sesji (fetch + anty-CSRF), równolegle, sekcje świeże <30 min pomijane, nagłówki + frekwencja dziś, jeden zapis migawki na końcu. Czasu <30 s nie zmierzono end-to-end — do weryfikacji na żywym odświeżeniu.

## Kolejka odświeżania, pomiary i zapis częściowy (2026-12-11)

- Wszystkie profile: jedno aktywne żądanie odświeżania (single-flight, dedupe). Ponowne kliknięcie zwraca to samo żądanie.
- Stany w kodzie i bazie: w kolejce → w trakcie → wykonane / częściowe / błąd, ze znacznikami czasu etapów.
- Pomiary etapów liczone w kodzie: kolejka, pobieranie, zapis, łącznie. Zadanie raportuje etapy akcjami `markRefreshStage`/`refreshHeartbeat`/`reportRefreshStage` (nazwy zależne od panelu). Status panelu: 1 krótka linia z czasami.
- Zapis częściowy w kodzie: `savePartialSnapshot` scala tylko pobrane sekcje z migawką i nie kasuje reszty. Limit pobierania 90 s: po przekroczeniu zadanie zapisuje częściowy wynik, status „częściowe”, zamiast wisieć. Watchdog/heartbeat w kodzie zamyka przekroczone pobieranie jako częściowe.
- Pierwszeństwo: zadanie na żądanie startuje od razu po kliknięciu (PRIORYTET). `spawnTask` nie ma opcji priorytetu i nie wywłaszcza trwającego zadania; rzeczywiste pierwszeństwo działa przez ustępowanie monitoringu: monitoring najpierw sprawdza kolejki, przy oczekującym/w trakcie żądaniu obsługuje tylko je i pomija rutynę w całości, rutyna to jedno krótkie zadanie (<5 min) tylko po terminie.
- Badge średniej na planie lekcji: stała szerokość, `nowrap`, wartość zawsze w jednej linii (np. 2.88), wyrównanie w pionie; lekcje bez średniej mają pusty slot tej samej szerokości.
- Zmierzony przykład (Zośka, prawdziwe odświeżenie przed naprawą limitu): kolejka 7,7 s, pobieranie 182,9 s, łącznie 190,6 s. Po naprawie pobieranie jest ucinane limitem 90 s zapisem częściowym; czasu <30 s nadal nie zmierzono end-to-end.

## Linia czasów zawijana, brak mrugania i powrotu na Frekwencję (2026-12-11)

- Panele Ela, Zośka, Ela osobisty i Zofia osobisty: linia czasów odświeżania (kolejka / pobieranie / zapis / łącznie) zawija się segmentami i nie jest ucinana na krawędzi ekranu.
- Brak mrugania podczas odświeżania: zapytania mają `placeholderData: keepPreviousData` — poprzednie dane zostają na ekranie do nadejścia nowych.
- Bieżąca zakładka jest zapamiętywana (storage przeglądarki) — odświeżenie/przeładowanie widoku nie wraca na domyślną Frekwencję.
- Zaktualizowano `code/ela`, `code/zoska`, `code/ela-osobisty`, `code/zofia-osobisty` (`client/src/App.tsx`, DATA-PLAN paneli osobistych). Bez haseł, kluczy uczniów (placeholder), baz `app.db`, `node_modules` i buildów.

## Mruganie podczas odświeżania — naprawa (2026-12-11)

We wszystkich 5 panelach linia statusu odświeżania ma stałą zarezerwowaną wysokość, poprzednie dane zostają podczas odpytywania co 5 s (`keepPreviousData`), ekran ładowania pokazuje się tylko przed pierwszym wczytaniem, a bieżąca zakładka nie resetuje się.
