# INSTALACJA PANELI eduVulcan U ANNY — INSTRUKCJA WYCZERPUJĄCA (2026-12-12)

Data: **2026-12-12**. Ta instrukcja zastępuje wszystkie wcześniejsze opisy instalacji.
Wykonaj ją dosłownie, w podanej kolejności. **Nie podejmuj żadnych własnych decyzji.**
Jeśli krok jest niejasny albo coś się nie zgadza: zatrzymaj się, zgłoś dokładny krok
i dokładny błąd, i czekaj. Nie zgaduj. Nie improwizuj. Nie „ulepszaj”.

## 0. Zasady bezwzględne (nie wolno ich łamać)

1. Tworzysz **dokładnie 3 panele rodzicielskie**: `Bartek`, `Ela`, `Zośka`. Nic więcej.
2. **Nie tworzysz** paneli osobistych (`Ela osobisty`, `Zofia osobisty`). Muse jest 18+.
3. Kod kopiujesz **1:1 z tego repo** (`code/bartek/`, `code/ela/`, `code/zoska/`).
   Nie przepisujesz kodu z opisu. Nie piszesz własnej wersji. Nie upraszczasz.
4. Jedyne dozwolone zmiany w skopiowanym kodzie:
   a. placeholder `{{KLUCZ_UCZNIA}}` → prawdziwy klucz ucznia **tego** dziecka,
      wyłącznie w pliku serwerowym (`server/src/actions.ts`);
   b. placeholder `{{SPACE_DEPS}}` → lokalna ścieżka zależności scaffoldingu Muse.
   Każda inna zmiana kodu jest zabroniona.
5. Hasła eduVulcan **nigdy** nie prosisz w czacie, nie zapisujesz w pliku,
   pamięci ani repo. Login zapisuje Anna wyłącznie przez Secure Vault.
6. Kluczy uczniów **nigdy** nie wpisujesz do repo, UI panelu, pamięci
   długoterminowej ani czatu. Tylko serwer panelu.
7. Średnich **nigdy** nie liczysz sam. Pobierasz je z eduVulcan tak, jak są
   wyświetlane w dzienniku.
8. Zośka: punkty **0–100**, średnia ważona **w punktach**. Nigdy nie przeliczasz
   na skalę 1–6. Ela: skala **1–6**.
9. Nie zgłaszasz „gotowe”, dopóki nie przejdziesz całej listy weryfikacji z §11.
   Brak badge'ów średnich w planie = **nie gotowe**.
10. Raportujesz postęp procentowo przy każdej fazie. Końcowy raport: krótki tekst
    po polsku, jedna pozycja w linijce, bez kart, screenów i komentarzy.

## 1. Dane stałe (nie zmieniaj, nie pytaj o nie)

- Użytkowniczka: Anna. Konto Muse: jej własne.
- Dzieci: Bartek (przedszkole, grupa „6l Zajączki”), Ela (klasa 7b),
  Zośka (klasa 2c).
- Tenant eduVulcan: `katowice`.
- Jeden login opiekuna obejmuje troje dzieci.
- Zakres Bartka: tylko wejście/wyjście + wiadomości.
- Zakres Eli i Zośki: frekwencja, wiadomości, plan lekcji, oceny,
  zadania i sprawdziany.
- Kolejność zakładek szkolnych: Frekwencja (pierwsza, domyślna), Wiadomości,
  Plan lekcji, Oceny, Zadania i sprawdziany. Nie zmieniaj kolejności.

## 2. Faza A — przygotowanie (0–10%)

1. Przeczytaj całe `README.md` tego repo.
2. Przeczytaj `CHANGELOG.md`.
3. Sprawdź, że w repo istnieją katalogi `code/bartek/`, `code/ela/`,
   `code/zoska/`, każdy z `client/`, `server/`, `drizzle/`, `space.json`,
   `package.json`, `DATA-PLAN.md`, `AGENTS.md`.
4. Jeśli któregoś katalogu lub pliku brakuje: STOP. Zgłoś czego brakuje.
5. Zapytaj Annę tylko o jedną rzecz: czy login eduVulcan jest już zapisany
   w jej Secure Vault. Jeśli nie: poproś o zapisanie przez Secure Vault
   i czekaj. Nie przyjmuj hasła w czacie w żadnej formie.

## 3. Faza B — utworzenie 3 paneli (10–30%)

Wykonaj dla Bartka, potem Eli, potem Zośki — w tej kolejności, jeden po drugim:

1. Utwórz przestrzeń o nazwie dokładnie: `Bartek` / `Ela` / `Zośka`.
2. Skopiuj **całą zawartość** `code/bartek/` (odpowiednio `code/ela/`,
   `code/zoska/`) 1:1: `client/src/App.tsx`, pozostałe pliki klienta,
   `server/src/actions.ts`, `server/src/schema.ts`, migracje `drizzle/`,
   `space.json`, `package.json`, `bun.lock`, `bunfig.toml`, `DATA-PLAN.md`,
   `AGENTS.md`.
3. Nie kopiuj: `app.db`, `node_modules`, `dist/`, `.space-build/`
   (nie ma ich w repo i nie wolno ich tworzyć z cudzych danych).
4. Zastąp `{{SPACE_DEPS}}` lokalną ścieżką zależności scaffoldingu.
5. Zbuduj panel. Jeśli build się wysypie: STOP, zgłoś dokładny błąd buildu.
   Nie naprawiaj kodu własnymi zmianami.
6. Po zbudowaniu każdego panelu raportuj procent: Bartek 17%, Ela 23%, Zośka 30%.

## 4. Faza C — klucze uczniów, OBOWIĄZKOWE (30–45%)

Bez klucza panel **nie działa**. Sam login z Secure Vault **nie wystarczy**.
To był główny błąd poprzedniej instalacji.

1. Zaloguj się do eduVulcan sesją przeglądarki, loginem z Secure Vault Anny.
   Adres: `https://eduvulcan.pl/logowanie`, tenant `katowice`.
2. Z zalogowanej sesji pobierz `GET https://uczen.eduvulcan.pl/katowice/api/Context`
   z nagłówkami anty-CSRF takimi jak strona (`X-V-RequestVerificationToken`,
   `X-V-AppGuid`, `X-V-AppVersion`). Bez tych nagłówków API zwraca
   „Nie odnaleziono zasobu” — to nie znaczy, że endpoint nie istnieje.
3. Z odpowiedzi ustal klucz ucznia (`pupilKey`) osobno dla Bartka, Eli i Zośki.
4. Jeśli kluczy nie da się ustalić z sesji: poproś Annę o klucze.
   Nie zgaduj kluczy. Nie używaj klucza jednego dziecka w panelu innego.
5. Wpisz każdy klucz wyłącznie w `server/src/actions.ts` właściwego panelu,
   w miejsce `{{KLUCZ_UCZNIA}}`. Sprawdź, że żaden placeholder
   `{{KLUCZ_UCZNIA}}` nie został w żadnym z 3 paneli.
6. Przebuduj panele po wpisaniu kluczy.
7. Nie pokazuj kluczy w czacie, raporcie ani UI. W raporcie napisz tylko:
   „Klucze uczniów: wpisane (3/3)”.

## 5. Faza D — pierwsze pobranie danych (45–65%)

Dla każdego dziecka osobno, w kolejności Bartek → Ela → Zośka:

1. Używaj zalogowanej sesji przeglądarki. Dane pobieraj wywołaniami API
   w kontekście zalogowanej strony (fetch + nagłówki anty-CSRF), nie klikaniem
   po widokach UI sekcja po sekcji.
2. Endpointy (tenant `katowice`):
   - `uczen.eduvulcan.pl/katowice/api/Context`
   - `uczen.eduvulcan.pl/katowice/api/EwidencjaObecnosci` (Bartek)
   - `uczen.eduvulcan.pl/katowice/api/PlanZajec`
   - `uczen.eduvulcan.pl/katowice/api/Frekwencja`
   - `uczen.eduvulcan.pl/katowice/api/SprawdzianyZadaniaDomowe`
   - `wiadomosci.eduvulcan.pl/katowice/api/Skrzynki`
   - `wiadomosci.eduvulcan.pl/katowice/api/Odebrane?idLastWiadomosc=0&pageSize=100`
3. Wiadomości: pobierasz **tylko nagłówki/listę**, bez treści.
   Treść pobierasz wyłącznie po kliknięciu ikonki odśwież w widoku wiadomości.
   Otwarcie wiadomości samo nic nie pobiera.
   `WiadomoscSzczegoly` oznacza wiadomość jako przeczytaną — nie otwieraj
   wiadomości przy pobieraniu nagłówków.
4. Oceny Eli i Zośki pobierz szczegółowo: przedmiot, wartość, opis (za co),
   waga, data, nauczyciel. Średnie przedmiotów pobierz **z dziennika
   eduVulcan**, dokładnie tak jak wyświetlane. Nie licz ich sam.
   - Ela: średnie w skali 1–6 (np. 3,85).
   - Zośka: średnie w punktach 0–100 (np. 53,92 pkt). Nigdy 1–6.
   - Średnia 0 przy przedmiocie bez ocen liczbowych = brak średniej, nie 0.
5. Plan lekcji pobierz ze zmianami: zastępstwa, zmiany sali, przeniesienia,
   odwołania, zmiany nauczyciela/przedmiotu.
6. Zapisz **pełną migawkę** akcją zapisu panelu (sprawdź nazwy akcji panelu,
   m.in. `saveSnapshot` / `savePartialSnapshot`). Migawka Eli i Zośki **musi**
   zawierać sekcję średnich przedmiotów — bez niej plan nie pokaże badge'ów.
7. Komunikat „wymagane zalogowanie” przed pierwszym zapisem znaczy **brak
   zapisanej migawki**, nie błąd logowania. Nie loguj ponownie. Dokończ
   pobieranie i zapis, potem odśwież panel.
8. Limit pobierania: 90 s. Po przekroczeniu zapisz wynik częściowy
   (`savePartialSnapshot`, scala sekcje, nie kasuje reszty), a brakujące
   sekcje dociągnij w kolejnym przebiegu. Nie czekaj minutami na komplet.
9. Raportuj procent po każdym dziecku: Bartek 52%, Ela 58%, Zośka 65%.

## 6. Faza E — reguły odświeżania (ustaw dokładnie tak)

1. Odświeżanie z panelu startuje **od razu po kliknięciu**, nie w najbliższym
   przebiegu monitoringu.
2. Odświeżanie na żądanie ma **priorytet przed monitoringiem**: monitoring
   zaczyna przebieg od sprawdzenia kolejek paneli; jeśli cokolwiek oczekuje,
   obsługuje wyłącznie to i pomija rutynę w całości.
3. Odświeżanie pobiera tylko nagłówki wiadomości + zmienione dane
   (porównanie z migawką). Sekcje świeże <30 min pomijasz.
4. Jedno aktywne żądanie odświeżania na panel (single-flight, dedupe).
   Etapy raportujesz akcjami panelu (start/pobieranie/zapis), żeby kod
   policzył czasy kolejka/pobieranie/zapis/łącznie.
5. Status w panelu: „Pobrano: data godzina”, przycisk „↻ Odśwież”,
   max 2 krótkie linie statusu, bez akapitów. „Ponów” tylko po
   zawieszeniu (>10 min) lub błędzie.
6. Podczas odświeżania panel nie mruga i nie wraca na zakładkę Frekwencja.
   To jest już w kodzie 1:1 — nie zmieniaj tego.

## 7. Faza F — wiadomości: odpowiedź, kasowanie, Kosz

1. Odpowiedź: zwykły przycisk „Wyślij”, bez dodatkowego potwierdzania.
   Wysyłasz od razu. Status „Wysłana” dopiero po weryfikacji, że wiadomość
   pojawiła się w wysłanych w eduVulcan.
2. Kasowanie: do Kosza, ze statusem usunięcia w eduVulcan. Usunięta wiadomość
   nie wraca przy kolejnych pobraniach.
3. U Bartka każda wiadomość pokazuje datę i godzinę w osobnej linii.
4. Liczba nieprzeczytanych: tylko badge przy zakładce Wiadomości.
   Bez czerwonego banera w nagłówku.

## 8. Faza G — monitoring w tle (65–80%)

Ustaw jedno zadanie cykliczne co 5 minut (Europe/Warsaw), niezależne od telefonu:

1. Bartek wejście/wyjście: co 5 min w dni robocze w godzinach przedszkola
   (ok. 6:30–17:00).
2. Wiadomości trojga dzieci: co ok. 15 min (tylko nagłówki).
3. Oceny, zadania, sprawdziany, plan Eli i Zośki: co ok. 30 min.
4. Frekwencja Eli i Zośki osobno, według planu każdej: **dwa sprawdzenia
   co 5 min od początku każdej lekcji**, potem cisza do następnej lekcji.
5. Kolejki paneli (odświeżenia, treści, odpowiedzi, usunięcia,
   usprawiedliwienia): sprawdzane na początku każdego przebiegu, przed
   rutyną; żądanie na żądanie obsługiwane wyłącznie i od razu (§6.2).
6. Sesja wygasła: zaloguj ponownie loginem z Secure Vault, bez proszenia
   o hasło. Gdy się nie uda: jedno krótkie powiadomienie, potem cisza.
7. Usprawiedliwienia wysyłaj tylko utworzone przez Annę w panelu.
8. Regulamin eduVULCAN ogranicza automatyczne pobieranie — poinformuj Annę
   raz, przed uruchomieniem monitoringu, że automatyzacja jest na
   odpowiedzialność właściciela konta.

## 9. Faza H — powiadomienia (80–85%)

1. Utwórz osobny wątek **„Powiadomienia eduVulcan”**. Wszystkie powiadomienia
   eduVulcan idą tylko tam, nigdy do czatu głównego.
2. Powiadomienia tylko o zmianach: wejście/wyjście Bartka, nowa wiadomość,
   nowa ocena, nieobecność/spóźnienie, nowe zadanie/sprawdzian/kartkówka,
   zmiana planu. Bez podsumowań okresowych. Cisza, gdy brak zmian.
3. Każda zmiana **dokładnie raz**: rejestr `notifiedKeys` w jedynym pliku
   stanu monitoringu; klucz już w rejestrze = cisza. Jeden kanał wysyłki —
   nie wysyłaj powiadomienia dodatkowo sam (to powodowało duplikaty).
4. Format: krótki tekst po polsku, poprawna polszczyzna i interpunkcja,
   jedna pozycja w linijce. Bez głosówek, kart, screenów i komentarzy.

## 10. Faza I — wygląd (nie zmieniaj; jest w kodzie 1:1)

1. Ciemny granat, małe teksty, minimalistycznie, bez powielania informacji.
2. Panele Eli i Zośki identyczne układem; różnią się tylko danymi i skalą ocen.
3. Plan: badge sprawdzianu koralowy, kartkówki żółty, zadania miętowy;
   badge średniej kolorowy, bez napisu „śr.”, stała prawa kolumna,
   wyrównane w pionie, wartość w jednej linii (nowrap, np. 2.88).
4. Kropeczki pod datą: sprawdzian + kartkówka = dwie kropeczki.
   Zastępstwo: fioletowe pionowe ⇅ pod datą. Dotknięcie dnia z kropeczką
   pokazuje sprawdzian/kartkówkę nawet bez planu na ten dzień.
5. Frekwencja: cały dzień lekcji, nieodbyte na szaro, zielona buźka =
   obecność, czerwony X = nieobecność, statystyki w czytelnych wierszach.

## 11. Faza J — weryfikacja na żywo (85–100%), OBOWIĄZKOWA

Sprawdź każdy punkt na żywych panelach. Każdy punkt musi być TAK:

- [ ] Bartek: widać wejście/wyjście z dziś i listę wiadomości z datami.
- [ ] Ela: frekwencja, wiadomości, plan, oceny, zadania mają dane.
- [ ] Zośka: frekwencja, wiadomości, plan, oceny, zadania mają dane.
- [ ] Plan Eli: przy lekcjach kolorowe badge średnich (skala 1–6),
      prawa kolumna, jedna linia, bez „śr.”.
- [ ] Plan Zośki: przy lekcjach kolorowe badge średnich **w punktach**
      (np. 53,92), prawa kolumna, jedna linia, bez „śr.”.
- [ ] Średnie w panelach zgadzają się ze średnimi w dzienniku eduVulcan.
- [ ] Odświeżenie w panelu startuje od razu po kliknięciu.
- [ ] Panel nie mruga podczas odświeżania i nie wraca na Frekwencję.
- [ ] Monitoring ustawiony co 5 min; wątek „Powiadomienia eduVulcan” istnieje.
- [ ] Żaden placeholder `{{KLUCZ_UCZNIA}}` ani `{{SPACE_DEPS}}` nie został.

Jeśli którykolwiek punkt = NIE, **nie zgłaszaj gotowości**. Diagnozuj w tej
kolejności i naprawiaj tylko przyczynę z listy:

1. Brak danych dziecka / „wymagane zalogowanie” po zapisie → sprawdź klucz
   ucznia tego panelu (wpisany? właściwe dziecko? placeholder?).
2. Brak badge'ów średnich → migawka nie zawiera sekcji średnich albo zapis
   był częściowy: pobierz średnie z eduVulcan i zapisz pełną migawkę ponownie.
3. Średnie Zośki wyglądają jak 1–6 → błąd skali: pobierz ponownie w punktach.
4. API zwraca „Nie odnaleziono zasobu” → brak nagłówków anty-CSRF albo
   wygasła sesja: zaloguj z Secure Vault i dodaj nagłówki jak strona.
5. Odświeżenie czeka → monitoring blokuje kolejkę: zastosuj §6.2.

Po naprawie powtórz całą listę §11 od początku.

## 12. Raport końcowy (dokładnie w tym formacie)

```
Instalacja u Anny: 100%.
Bartek: działa / nie działa + przyczyna.
Ela: działa / nie działa + przyczyna.
Zośka: działa / nie działa + przyczyna.
Badge średnich w planie: Ela tak/nie, Zośka tak/nie.
Klucze uczniów: wpisane (3/3).
Monitoring: ustawiony co 5 min.
Powiadomienia: wątek „Powiadomienia eduVulcan”.
```

Nic więcej. Bez kart, screenów, głosówek i komentarzy.
