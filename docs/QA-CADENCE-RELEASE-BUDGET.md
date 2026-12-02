# GI komanda – nebrangi automatinė kokybės priežiūra (2026-11)

## Tikslas
Aiškiai atskirti kodo / funkcinių scenarijų testavimą nuo AI audito ir Netlify produkcinio diegimo. Automatiniai testai niekada neturi kurti naujų produkcinių Netlify versijų.

## Veikimo grafikas
- Supabase: kas 15 min. pigus naujų savanorių pastabų SQL filtras (jau įdiegtas), ne AI.
- ChatGPT: kas valandą tik jei yra neperžiūrėtų pasiūlymų pagal `private.gi_ai_feedback_summary()`; be pasiūlymų nedaryti kodo analizės.
- GitHub Actions `ci.yml`: kas 12 val. (04:37 ir 16:37 UTC), taip pat kai keičiasi kodas: Node sintaksė ir `npm test`. Kodo nekeičia, Netlify nereikalinga.
- GitHub Actions `pilot-acceptance.yml`: pirmadienį, trečiadienį ir penktadienį 05:17 UTC: izoliuotas vietinis Supabase, Chromium/WebKit naršyklės ir naudotojo scenarijų testai. Jokio realių GI bylų ar produkcinio Supabase naudojimo.
- AI kokybės auditas: 1 kartas per savaitę (penktadienį nuo 10:00 LT) – **jau aktyvios valandinės ChatGPT automatikos viduje**, o ne nauja automatika (pasiektas paskyros 5 aktyvių automatikų limitas). Pigus pirmas SQL patikrinimas `private.gi_ai_feedback_summary()` pateikia `weekly_audit_due`; idempotentinis `private.gi_ai_weekly_audit_claim()` saugo nuo pakartotinio to paties savaitinio audito. Pirmą mėnesio penktadienį pridėti rinkos ir gerųjų praktikų peržiūrą; neskelbti nepatikrintų naujienų. Jei AI neturi grafinės naršyklės, remiasi CI rezultatais ir atvirai nurodo ribą.
- Netlify: diegti pagrindinę versiją įprastai daugiausia 1 kartą per savaitę, išskyrus patvirtintus kritinius P0/P1 sutrikimus, ir tik po testų bei žmogaus sprendimo. Didelius pakeitimus grupuoti.

## Ekonomika
Pagal Netlify kreditų planų dokumentaciją, production deploy 15 kreditų, o deploy preview/branch 0 kreditų (jei planas nesustabdytas dėl kitų viršytų limitų). Skirtingai nuo Netlify, GitHub standartiniai Actions runner'iai viešose saugyklose nemokami. Svetainės duomenų srautas ir užklausos gali kainuoti atskirus Netlify kreditus; nematuok naudodamas vien diegimų skaičių.

## Kokybės ir saugumo ribos
1. Statiniai Node testai negali įrodyti telefono programėlės UX. Browser acceptance įrodo testuojamus sintetinius scenarijus, ne visų tikrų prisijungimų ar aparatūros veikimą.
2. AI pats neturi teigti „išbandžiau iPhone“, jei atliko tik kodo skaitymą ar Playwright simuliaciją.
3. Viešoje GitHub saugykloje: jokios tikros asmeninės ar atvejų informacijos, paslapčių ir autentifikacijos tokenų.
4. Pataisymai atskirose šakose ir PR. Naujų branch commitų ar preview kiekis nėra lygus produkcinių deploy kiekiui; tik produkcijos sujungimai gali aktyvuoti mokamą Netlify publish.
5. Patikrinti GitHub Actions rezultatus, QA testų aprėptį ir rollback būdą prieš kiekvieną release. Produkcinių diegimų nereikia dėl kiekvienos dokumentacijos korekcijos – sugrupuoti.
6. Jei cron neveikia: patikrinti GitHub workflow teises / schedulerių statusą, nesiųsti išvados, kad testai įvyko, kol nepatvirtintas jų vykdymas.
7. Dokumentacijos ir procesų pakeitimams nerašyti AI API kredito be aiškaus poreikio; sudėtingų techninių klaidų AI analizę paleisti tik po nesėkmės.

## Metrikos
Kartą per savaitę: įvykdyti testai, nepraėję scenarijai, atvirų aukštos svarbos klaidų skaičius, PR skaičius, production deploy skaičius, Netlify kreditai, faktinės AI analizės sąnaudos jei matomos. Jei nėra patikimo sąnaudų šaltinio – nurodyti „nepatikrinta“.

## Valdymas ir vienkartinio diegimo taupymas
- Papildoma DB migracija `20261123014500_gi_ai_weekly_audit_gate.sql` yra realiai įdiegta Supabase ir išbandoma privačiu SQL; įprastas `gi-feedback-filter-15min` lieka aktyvus.
- Dėl ".github/workflows" ar dokumentacijos pakeitimų galime į GitHub sujungti PR su commit tekstu `[skip netlify]`. Netlify oficialiai palaiko tokį pranešimą, ir neturėtų kurti production deploy. Tai nepanaikina GitHub Actions testų ir nekeičia programėlės frontend failų.
- GitHub Actions schedule veikia tik tada, kai workflow jau yra default/main šakoje; PR su pakeitimais nėra aktyvus grafikas iki sujungimo.

## #62. Atrankinės ir galutinės patikros

Kiekvienam PR vykdoma visa greitoji statinė ir vienetinių testų patikra. Juodraštyje, kuriame keičiasi tik dokumentacija arba sąraše aiškiai nurodyti žemėlapio ar prekės ženklo vienetiniai testai, integraciniai darbai rodomi kaip praleisti. Greitai vietinei pataisos patikrai galima paleisti konkretų failą, pvz. `node --test tests/compact-map-controls.test.mjs`. Pakeitus bet kokį bendrą įrankį, prieigos kontrolę, DB, originalų saugojimą ar nežinomą failą, vykdomi visi trys integraciniai darbai. Juodraščio apimtį parenka bazinės šakos klasifikatorius. Kai jo nėra, vykdoma visa patikra.

Perkėlus PR iš juodraščio į peržiūrą, galutiniam integruotam kodui privalomi statiniai testai, naršyklės scenarijai, projektų priskyrimas ir izoliuotas atkūrimas. Prieš sujungimą reikia atverti darbų būsenas ir patikrinti galutinį SHA. Praleistas darbas nelaikomas įvykdytu testu. Esamos atsarginių kopijų patikros ir viešo diegimo patvirtinimas išlieka. Naršyklės darbo talpykloje saugomi tik nurodytos Playwright versijos dvejetainiai failai. Vietinė DB ir naršyklių profiliai kiekvieną kartą kuriami iš naujo.

### 2026-12-02 pilnų patikrų matavimas

Trukmės paimtos iš baigtų GitHub Actions darbų pradžios ir pabaigos laikų. Suma rodo visų keturių vykdytojų darbo sekundes, įskaitant pasiruošimą. Darbai vyksta lygiagrečiai. Faktinis platformos mokestis iš šių trukmių nenustatomas.

| Tikrintas pakeitimas | Statinė | Naršyklės | Projektų teisės | Atkūrimas | Vykdytojų suma |
| --- | ---: | ---: | ---: | ---: | ---: |
| [#111 OCR leidimas](https://github.com/Giriu-inspekcija/giriu-inspekcija-app/actions/runs/46788045855) | 15 s | 238 s | 114 s | 182 s | 549 s |
| [#112 riboto OCR patikros](https://github.com/Giriu-inspekcija/giriu-inspekcija-app/actions/runs/46799890418) | 7 s | 246 s | 395 s | 218 s | 866 s |
| [#113 galutinis pakeitimas](https://github.com/Giriu-inspekcija/giriu-inspekcija-app/actions/runs/46801711382) | 12 s | 183 s | 119 s | 195 s | 509 s |

Pirmas #113 bandymas per 20 minučių nebaigė siųstis „WebKit“ sistemos paketų iš EC2 veidrodžio. Kitame vykdyme pasiruošimas truko 79 s. Žurnalas parodė, kad vykdyklė vis dar naudojo rytinį EC2 veidrodį. Pirmasis konfigūracijos pakeitimas neįrodė, kad atsisiuntimo šaltinis pakeistas. Atnaujintas žingsnis laikinai nustato tik šiam procesui skirtus pasirašytus „Ubuntu“ šaltinius ir patikrina konkretaus „WebKit“ priklausomybės paketo URL. Skirtingų vykdyklių tinklo sparta ir šakų turinys skiriasi, todėl šie matavimai nenustato garantuotos trukmės.

Pirmoje dokumentacijos juodraščio iteracijoje [statinė patikra](https://github.com/Giriu-inspekcija/giriu-inspekcija-app/actions/runs/46802673220) truko 11 s. Trys apimties patikros truko 3, 3 ir 5 s. Naršyklių, projektų teisių ir atkūrimo darbai buvo aiškiai pažymėti kaip praleisti. Iš viso 22 vykdytojų sekundės. Pilnai patikrintame #113 pakeitime suma buvo 509 s. Tyčia pakeitus patikros laukiamą žemėlapio valdiklio ID atskiroje laikinoje kopijoje, vienetinis testas aptiko neatitikimą. Pakeitimas nepateko į leidimą.

Kitas didesnis pakeitimas po optimizacijos buvo [v4.0.3 kelionių forma](https://github.com/Giriu-inspekcija/giriu-inspekcija-app/actions/runs/46802533319). Statinė patikra truko 7 s, naršyklių scenarijai 176 s, projektų teisių patikra 119 s, atkūrimas 151 s. Vykdytojų suma 453 s. Visos keturios patikros praėjo.

Antroje dokumentacijos iteracijoje statinė patikra truko 7 s, apimties patikros 4, 3 ir 7 s. Suma 21 s. [To paties SHA pilnas naršyklių darbas](https://github.com/Giriu-inspekcija/giriu-inspekcija-app/actions/runs/46804613691) paleistas perkėlus juodraštį į peržiūrą.
