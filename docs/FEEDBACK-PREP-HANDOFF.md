# Pastabų pataisų paruošimas po v4.0.14

## Būsena

Paruoštas atskiras kodo paketas. Jis **neįdiegtas produkcijoje ir dar nėra galutinai patvirtintas leidimo kandidatas**. Pradinė bazė buvo `fa4e403961fdd3e7717f74358f4837b4dd240178`; paruošimas suderintas su „Work“ užbaigta v4.0.14 ir `main` įrašu `0812b34b68075cbc5d738a0acc030575845b7e65`.

Žemėlapio šaltinis ir jo testai paimti iš naujos bazės be papildomų pakeitimų. `pilot/index.html` išsaugoti „Work“ žemėlapio ir versijos pakeitimai; `pilot/sw.js` išlaikyta v4.0.14 ir papildytas viešų modulių sąrašas. Galutinio leidimo numeris skiriamas tik sutikrinus tuometinį `main`.

## Paruoštas funkcionalumas

| Sritis | Kas įgyvendinta | Kas būtina prieš įjungimą |
| --- | --- | --- |
| Valandos | Pilna pasirinktos savaitės suvestinė pagal žmogų, atskiros patvirtintų / laukiančių / grąžintų sumos, paieška, išskleidžiama veiklos informacija. Naudojama esama RLS; nėra naujos migracijos. | Integruoto kandidato naršyklės patikra. |
| Išlaidų sąrašas | Kompaktiškos kortelės, pateikimo laikotarpio filtrai Lietuvos laiku, konteksto ir peržiūros juodraščio išlaikymas. Puslapiavimo aprėptis pažymėta aiškiai. | Integruoto kandidato naršyklės patikra. |
| Maršrutas ir paskirtis | Atskiri laukai naujai kuro kelionei; ankstesni kelionių duomenys išlieka suderinami. Esamame „Sheets“ aprašymo langelyje išlaikomi abu tekstai, kilometrai neišgalvojami. | Suderintas SQL ir `receipt-workspace` įdiegimas prieš klientą. |
| Paveikslėlis prie pastabos | Vienas neprivalomas JPG / PNG / WebP iki 5 MiB, pašalinimas iš formos, nekartojantis įkėlimas, privataus vaizdo atvėrimas ir sesijos pasikeitimo apsauga. Tekstinės pastabos veikia be naujos schemos. | Visa privačios saugyklos migracija, izoliuotos SQL ir autentifikuoto Storage patikros. |

Pilnai automatinis OCR šiame pakete neįjungtas. Išsaugoti esami sutikimo, originalo peržiūros, redagavimo, piloto kvotų ir paskirto tiekėjo ribojimai. Pasirinkto paveikslėlio įkėlimo klaida negali tyliai paversti pastabos vien tekstine. Organizacijos kortelių numeriai ar mokėjimo būdas neišgalvojami; kompensacijos pasirinkimas lieka naudotojo sprendimas.

## SQL ir diegimo seka

SQL paruoštas `docs/drafts/` kataloge, todėl automatiniame migracijų sąraše jo **nėra**:

1. `fuel-route-purpose.sql` pakeičia esamą privačią funkciją, išsaugodamas jos tapatybę, prieigas, originalų įrašymą, paskirtis ir pakartojimo kontrolę. Pašalinamas tik reikalavimas, kad trumpas maršrutas sutaptų su paskirtimi.
2. `feedback-attachments.sql` vienoje transakcijoje prideda neprivalomą stulpelį, privatų saugyklos kibirą ir RLS taisykles. Vien stulpelio pridėti nepakanka.
3. `feedback-attachments-rls.sql` yra tik izoliuotos aplinkos testas su `ROLLBACK`. Jo negalima vykdyti produkcijoje ar įtraukti kaip migracijos.

Autentifikuotam Storage priėmimui paruoštas `tests/acceptance/feedback_images.py`, naudojantis esamos izoliuotos aplinkos priemones ir atmetantis išorinį / produkcinį adresą. Jo sintaksė patikrinta, tačiau HTTP scenarijus dar nevykdytas. Tiksli paleidimo vieta ir sąlygos pateiktos `FEEDBACK-ATTACHMENTS-PREP.md`.

Leidimo vykdytojas turi palyginti su aktualia produkcine schema ir sukurti dvi naujas migracijas pagal projekto CLI tvarką. Po izoliuotos patikros: taikyti SQL, įdiegti atnaujintą `receipt-workspace` Edge funkciją, patikrinti jų suderinamumą ir tik tada pateikti naują klientą. **Naujo maršruto kliento negalima diegti atskirai:** senas serveris vis dar reikalauja vienodo maršruto ir paskirties.

Priedų galimybės patikra rodo lauką tik aptikusi schemą, tačiau ji nėra Storage priėmimo testas. Neigiamas galimybės atsakymas perpatikrinamas vėlesnio darbo vietos atnaujinimo metu. Atsijungimas ir prieigos netekimas uždaro paveikslėlio peržiūrą; ta pati paskyra prisijungusi iš naujo negali atgaivinti seno nutraukto pateikimo.

## Patikrų įrodymai ir ribos

- Galutinis visas vietinis Node rinkinys baigėsi be klaidų: 224 sėkmingi testai, 8 išorinių gyvų GIS paslaugų testai praleisti pagal esamą pasirinktinio vykdymo tvarką. Tai nėra visos privalomos leidimo CI patikros.
- 57 tiksliniai išlaidų, valandų, OCR, pastabų, prieigos išlaikymo ir esamų ataskaitų Node testai praėjo.
- 21 paveikslėlio ir tikro `submitFeedback` kodo bandymas su paslaugų imitacijomis praėjo, įskaitant prarastą atsakymą ir atsijungimą / prisijungimą tuo pačiu naudotoju.
- 17 `receipt-workspace` bandymų praėjo. Atskirai patikrinti ankstesni išsamūs maršrutai, ankstesnis bendras tekstas ir nauji atskiri maršruto / paskirties tekstai. Po neaiškaus „Drive“ ar „Sheets“ atsakymo papildomas originalas / eilutė nekuriami.
- Viešas „Cloudflare Pages“ paketas susikuria, apima abu naujus modulius ir neįtraukia SQL, testų ar dokumentacijos. Leidimo numerio / talpyklos kontrakto patikra praėjo.
- Esamas tekstinio pastabos payload statinis testas atnaujintas naujam pasirenkamam priedui; tos pačios nuosavybės ir tikslaus turinio patikros išlaikytos ir papildytos vykdomais bandymais.
- JavaScript sintaksė, pakeitimų formatas ir pakeistų Python priėmimo scenarijų sintaksė patikrinti.
- Sintetinėje „Chrome“ peržiūroje patikrintos tikro kodo išlaidų kortelės ir valandų suvestinės 375 ir 760 px pločio rėmuose, išskleidžiama veiklos informacija ir pastabos priedo formos išdėstymas. Tinklo ryšys su gyvomis paslaugomis šioje peržiūroje išjungtas; tai nėra Chromium / WebKit leidimo priėmimo scenarijų vykdymas.

**Neatlikta:** SQL migracijų vykdymas, naujos RLS matricos realus vykdymas, autentifikuoti Storage HTTP bandymai, visas Chromium / WebKit priėmimas, gyvo leidimo priėmimas. Paruoštoje aplinkoje nebuvo vietinio PostgreSQL / `psql`; produkcinė DB testams nenaudota. JavaScript imitacijos nėra šių patikrų pakaitalas.

## Tęstinumas ir grįžimas

Sutikrinti šaką su aktualiu `main` ir `.gi-control/PROTOCOL.md`; bendras rašymo langas tik trumpam, CI laukti be užrakto. Nekeisti #30 NO-GO, MFA atidėjimo, jau nustatytų OCR kvotų, esamų „Drive“ / „Sheets“ susiejimų ar sustabdytų automatinių vykdytojų. Pastabų nežymėti išspręstomis iki įdiegimo ir priėmimo.

Galutinį pakeitimų rinkinį tikrinti įprastomis privalomomis CI patikromis vienam galutiniam SHA. Viešų failų tikrinimo sąrašas papildytas `team-hours.js` ir `feedback-attachments.js`. Patvirtinti faktinį viešą leidimą ir vieną trumpą kiekvienos pakeistos funkcijos patikrą.

Grįžus prie ankstesnio kliento, pridėto privataus kibiro, priedų, neprivalomo stulpelio ir apskaitos istorijos netrinti. Nauja serverio maršruto tvarka turi likti suderinama ir su ankstesniu klientu. Priedas, kurio įkėlimas pavyko, bet naudotojas nebaigė pastabos, gali likti privatus ir nesusietas; automatinio tokių objektų trynimo šiame pakete nėra.
