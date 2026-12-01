# Girius v2 signalo perdavimas ir priėmimas

Vienintelis valdymo registras yra `control/gi-development` šakos `.gi-control/state.json`. Įvykinė užduotis ir bet kuri būsima atsarginė patikra turi perskaityti tą pačią registro versiją prieš sprendimą ir dar kartą prieš rašymą. Vadovo sprendimu ankstesnė valandinė užduotis išjungta. Kol Work pristatymas tikrinamas, įvykinė užduotis tik stebi. Esamos Versmės darbo metu negalima keisti jos vykdymo šakos, pagrindinės šakos ar valdymo ref. Versmė tikrina šių ref tapatybę ir gali sustoti jiems pasikeitus.

## „Actions“ signalas

`girius-signal.yml` gauna užbaigtą „Actions“ įvykį. Jis veikia iš tiksliai įvardyto pagrindinės šakos commit ir perskaito „GitHub“ API bei valdymo registrą. Jis tikrina šaltinio saugyklą, tikslų vykdymo ID, bandymą, commit ir prireikus gyvą PR galvą. Versmės maršrutas imamas iš `checkpoint.versme` arba iš esamo `checkpoint.v4_ocr_agent`. Abiem atvejais reikia `session`, `pr`, `branch` ir `launch`, atitinkančių aktyvų `checkpoint.agent_v2`. Gamybinio tikrintuvo šaltinis turi būti `main` su dabartiniu commit. Vienam `run_id:attempt` skelbiamas vienas GitHub Actions boto komentaras. Pasikartojantis perdavimo vykdymas pirmiausia randa jau paskelbtą komentarą.

Pranešimas pradedamas `GIRIUS_SIGNAL_V2 ` ir pateikia tik `session`, `run_id`, `attempt`, `pr`, `commit`, `result` ir `state`. Rezultatas gali žymėti darbo pabaigą, konkretų nepavykusio vykdymo tipą, biudžeto ar iteracijų ribą, leidimo kandidatą arba viešo diegimo patikrą. Kandidato signalas siejamas su konkrečiu paleidimo commit. Tikras kandidato commit imamas iš registro ir sutikrinamas su PR. Signalo tekstas niekada nėra leidimas rašyti, išleisti ar atnaujinti biudžetą.

Kas tris valandas „Actions“ patikra sulygina naujausią dabartinio Versmės paleidimo ir viešo leidimo patikros būseną su paskelbtais komentarais. Radusi terminalinį vykdymą, kuriam komentaro trūksta, patikra aktyvuoja tą pačią relay darbo eigą su konkrečiu vykdymo ID. Ji nenaudoja OpenAI API. Jei komentaras paskelbtas, tačiau pats Work jo negavo, šiam sutrikimui dar reikalingas nepriklausomas Work aktyvavimo būdas ir atskiras priėmimo testas.

PR „Girius v2 – signalų kanalas“ yra atskiras atviras draft iš `chore/girius-v2-sandbox` į `main`. Tai komentarų vieta. Šią šaką ir PR palikti atvirus, išlaikyti tą patį pavadinimą, saugoti nuo automatinio sujungimo. Work užduotį susieti su konkrečiu PR numeriu, įjungti komentarus ir įtraukti botus. Kadangi Comments API atsakymas patvirtina tik komentaro paskelbimą, Work pristatymas tikrinamas jos vykdymo istorijoje.

## Priėmimas izoliuotoje šakoje

1. Parengti atskirą draft signalo PR be programėlės, migracijų ir gamybinių raktų pakeitimų. Pirmą commit sudaro šiai paskirčiai skirtas tekstas. Įdiegiant izoliuotą bandymą, pridėti `girius-signal-smoke.yml`, signalo skriptą ir vienos eilutės `.girius-smoke-outcome` failą su `success`.
2. Sutikrinti naują „Actions“ vykdymą, boto komentarą ir tą patį `run_id:attempt` Work įraše. Savarankiškas rankinis Work paleidimas šio testo neįvykdo.
3. Pakeisti `.girius-smoke-outcome` į `failure`. Vykdymas paskelbia sintetinio gedimo signalą ir baigiasi klaida. Patikrinti, kad Work gavo būtent šio vykdymo komentarą. Jei Work perskaito būseną prieš terminalinę išvadą, jis tik stebi iki išvados paskelbimo.
4. Abu bandymai du kartus mėgina skelbti tą pačią žinutę. „Actions“ turi rodyti tą patį komentarą, o Work istorija turi rodyti tik vieną apdorojimą vienam bandymui. Baigus iš izoliuotos šakos pašalinti „smoke“ workflow ir palikti atvirą draft komentarų kanalą.
5. Tuomet atskirame leidimo PR patikrinti perdavimo ir vienetinius testus. Tik Versmei baigus darbą bei patvirtinus „Work“ pristatymą, peržiūrėti ir leisti šį pagrindinės šakos workflow. Rankinis `workflow_dispatch` su jau užbaigto vykdymo ID leidžia sutikrinti ankstesnį signalą.

Pirminis bandymas atliktas izoliuotame [orchestratoriaus PR #20](https://github.com/Giriu-inspekcija/gi-automation/pull/20), kol programėlės saugyklos valdymo registrą naudojo aktyvi Versmė. Šis bandymas patikrina GitHub Actions boto komentarų pristatymą Work. Tikras Versmės ir produkcijos darbo eigas toliau reikia patikrinti programėlės saugykloje.

## Rašymo valdymas ir atsistatymas

`scripts/girius_checkpoint.py` paruošia registro transakcijas. Pats rašantis vykdytojas turi patikrinti tikslų ref, suformuoti commit su vieninteliu stebėtu parent, atnaujinti ref be `force` ir perskaityti savo owner bei commit. Jei ref pasikeitė arba savininkas nesutampa, jokio šalutinio veiksmo. Deduplikacijos raktas `run_id:attempt` įrašomas po užbaigto apdorojimo. Laukiant testų laikomas kontrolinis įrašas, o užraktas atleidžiamas. Nutrauktą staging darbą galima grąžinti į eilę tik faktiniam vykdymui pasibaigus ir sutikrinus ankstesnio veiksmo padarinius. Gamybos veiksmų perėmimui reikia tiesioginių išorinių įrodymų ir esamo atskaitomybės protokolo. Automatinio jų atlaisvinimo nėra.

Prieš mokamą vykdymą tikrinti patvirtintą sesiją, likusias centų rezervacijas, užklausų ribą ir naujausią Versmės vykdymą. Turimas dokumentuotas `$8` yra šios Versmės sesijos rezervacijų limitas. Registras saugo rezervacijas, o faktines išlaidas rodo tiekėjo ataskaita. Naujiems vykdymams reikalingas palaikomas dispatch mechanizmas su patikimu versijuotu Versmės kodu ir atskiru testu. Esama PR #107 specializuota paleidimo taisyklė galioja tik jos fiksuotam vykdymui.

Leidimo patvirtinimas pririšamas prie kandidato SHA ir nepriklausomo tikrintojo. Apžvelgti testų ir migracijos įrodymus, patikrinti planuojamus veiksmus ir leidimus. Paslaptis naudoja tik patikimas leidimo vykdytojas. Baigtį rodo tik sėkminga dabartinio `main` commit `gi/public-deployment` patikra bei konkrečios funkcijos priėmimas. Vien testų arba PR būsenos tam neužtenka.

## Atšaukimas

Pauzė Work trigeriui nutraukia tolesnį reakcijos vykdymą. Atšaukus relay commit pagrindinėje šakoje nustoja atsirasti nauji boto signalai. Deduplikacijos ir leidimų įrodymai lieka esamame registre. Rankinė sutikrinimo darbo eiga gali atkurti nepaskelbtą signalą, jei neveikia pirminis GitHub paleidimas.
