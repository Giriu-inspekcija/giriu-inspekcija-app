# Savanorių savaitės valandos — paruošta vietiniam suderinimui

Parengta pagal viešo `main` įrašą `fa4e403961fdd3e7717f74358f4837b4dd240178`. Tai nėra įdiegimo į produkciją įrodymas.

## Elgsena

`pilot/team-hours.js` pateikia koordinatoriams ir administratoriams atskirą savaitės suvestinę. Savaitė yra pirmadienis–sekmadienis; dabartinė diena nustatoma `Europe/Vilnius` laiku. Datos apskaičiuojamos kaip kalendorinės dienos, todėl vasaros laiko pakeitimas nesutrumpina savaitės.

Žmonių kortelėse atskirai rodomos patvirtintos, laukiančios patvirtinimo ir grąžintos tikslinti minutės. Išskleidus matoma darbo data, trukmė, veiklos pavadinimas, projektas, aprašymas ir peržiūros pastaba. Yra savaitės pasirinkimas, ankstesnė / kita / ši savaitė, paieška pagal vardą ir atnaujinimas. Nariai be tos savaitės įrašų taip pat matomi; buvęs narys su matomu darbo įrašu neišmetamas iš sumų.

## Duomenų ir teisių ribos

- Naudojamos esamos `gi_work_logs` ir `gi_profiles` skaitymo teisės bei `gi_access_session_gate`. Naujos migracijos nereikia.
- Nenaudojama 70 asmeninių įrašų talpykla ar tik tvirtinimo laukianti eilė. Įrašai ir žmonės skaitomi puslapiais pagal didėjantį ID, po 250, iki 10 000. Neužbaigtos ar klaidingos užklausos suvestinės nerodo.
- Žmonių sąrašas gaunamas atskirai: pagrindinis `members` sąrašas gali būti sutrumpintas iki 100 ar paveiktas Komandos paieškos. El. paštas, telefono numeris ar prisijungimo duomenys neskaitomi.
- Savaitės sumoms naudojama tik `work_date`. Senų įrašų be darbo datos skaičius parodomas atskirai; pateikimo data neapsimetama darbo data.
- Laiko tvirtinimo ir grąžinimo teisės bei esama peržiūros eilė nesikeičia. Naujoje suvestinėje nėra tvirtinimo veiksmų.
- Kiekvienas atsakymas tikrinamas pagal prisijungusio naudotojo ID, vaidmenį ir užklausos kartą. Atsijungiant ar netekus prieigos integracija turi kviesti `clear()`, kad būtų ištrinta ir jau parodyta informacija.

## Integracijos sutartis

Prieš `app.js` įtraukti `team-hours.js`. Valandų skiltyje prieš esamą `staffTimePanel` įdėti atskirą `teamHoursPanel` elementą, iš pradžių paslėptą.

```js
const teamHours = window.giTeamHours.create({
  client,
  root: $('teamHoursPanel'),
  user: () => currentUser,
  isStaff: staff
});
```

- `open()` — atverti jau gautą suvestinę arba, jei reikia, gauti aktualius duomenis.
- `invalidate()` — pažymėti, kad duomenis reikia atnaujinti; pats užklausos nesiunčia.
- `refresh()` — iš naujo gauti visą pasirinktą savaitę.
- `clear()` — atmesti vykstančių užklausų rezultatus, išvalyti ir paslėpti suvestinę.

Atveriant Valandų skiltį kviesti `open()`. Po sėkmingo pagrindinių duomenų atnaujinimo kviesti `invalidate()`, o `open()` tik jeigu Valandų skiltis tuo metu atverta. Atsijungiant, keičiant paskyrą ar praradus prieigą kviesti `clear()`. Naujo failo įtraukimas į PWA talpyklą ir versijos numeris suderinami su galutiniu leidimu.

Stiliaus klasės: `team-hours-heading`, `team-hours-filters`, `team-hours-person`, `team-hours-name`, `team-hours-person-total`, `team-hours-entries`, `team-hours-entry-head`, `team-hours-note`, `team-hours-status`.

## Patikra

```sh
node --test tests/team-hours.test.mjs tests/time-report.test.mjs tests/gi-time-gmail-usability.test.mjs
```

11 modulio patikrų sėkmingos; 9 susijusios esamos ataskaitos ir valandų sąsajos patikros taip pat buvo sėkmingos. Naujos elgsenos patikros apima 751 įrašo ir 301 žmogaus nuskaitymą puslapiais, klaidą vėlesniame puslapyje, nepilnų sumų slėpimą, Vilniaus vidurnakčio ir vasaros laiko ribas, senus įrašus be datos, būsenų atskyrimą, saugų teksto atvaizdavimą, atsijungimą vykstant užklausai ir seno atsakymo atmetimą po laiko patvirtinimo. Produkcijos duomenys nekeisti. Naršyklės bei galutinio suderinimo patikra atliekama su sujungtu leidimo kandidatu.
