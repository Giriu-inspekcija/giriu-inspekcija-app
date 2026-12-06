# LT ir EN sąsaja – v4.3.0

Programėlės antraštėje, prieš prisijungimą ir prisijungus, yra LT / EN pasirinkimas. Pirmą kartą kalba parenkama pagal pagrindinę naršyklės kalbą: lietuviškai naudojančiam įrenginiui LT, kitiems EN. Aiškus pasirinkimas įsimenamas šiame įrenginyje. Angliška nuoroda: `https://komanda.giriuinspekcija.lt/pilot/?lang=en`. Parametras taip pat įsimenamas, todėl po Google prisijungimo grįžus į įprastą adresą kalba nesikeičia.

Išversta registracija, prisijungimas, navigacija, užduočių ir laiko veiksmai, įvykiai, žemėlapio valdikliai, išlaidos ir kvitai, atvejų valdikliai, pastabos, klaidos ir privatumo puslapis. Patvirtinimo, prisijungimo nuorodos ir slaptažodžio atkūrimo laiškai yra dvikalbiai. Jų vienkartinės nuorodos išlaiko vieną originalų Supabase `ConfirmationURL`.

Kalba keičiama įkeliant puslapį iš naujo. Jei liko neužbaigta forma, pasirinktas failas ar žemėlapyje pažymėti neišsaugoti taškai, prašoma patvirtinti. Atšaukus keitimą forma ir originalus pasirinktas failas lieka vietoje. Formų turinys į kalbos nustatymų saugyklą neįrašomas. Sėkmingas prisijungimas ir vardo išsaugojimas pažymi atitinkamą formą kaip išsaugotą.

## Ribos

Verčiama sąsaja. Žmonių parašyti aprašymai, vardai, maršrutai, projektų pavadinimai, žemėlapių šaltinių vietovardžiai, originalūs dokumentai ir kvitai lieka originalo kalba. Duomenų bazės kategorijos, teisės, būsenų kodai, RPC argumentai ir saugomų užduočių numatytieji tekstai išlieka. Lietuviški oficialių raštų šablonai ir kanoninis istorinių įrašų formatas taip pat lieka lietuviški. Automatinio naudotojų turinio vertimo ar mokamos vertimo API nėra.

Datos rodomos pasirinktos kalbos formatu; organizacijos laiko juosta išlieka `Europe/Vilnius`. Kalbos pasirinkimas nėra sinchronizuojamas tarp atskirų įrenginių.

## Priežiūra

- `pilot/i18n.js` – kalbos pasirinkimas, aiškiai pažymėto statinio teksto vertimas, parametrų įterpimas ir neužbaigtų formų apsauga.
- `pilot/locales/en-ui.json`, `en-app.json`, `en-cases.json`, `en-helpers.json` – anglų vertimų šaltiniai. Raktas yra lietuviškas sąsajos tekstas. Bendri raktai turi sutapti visose dalyse.
- `node scripts/build-translations.mjs` – sugeneruoja `pilot/translations-en.js`. `--check` patikrina, ar sugeneruotas failas atitinka žodynus. Viešas build taip pat automatiškai atkuria žodyną ir tikrina parametrų atitikimą.
- `data-i18n` žymimas tik programėlės valdomas statinis tekstas. JavaScript tekstui naudojamas `tr()`. Netaikyti visos DOM vertimo pagal žodyno sutapimą: naudotojo tekstas gali sutapti su sąsajos etikete.
- Abu kalbos failai yra viešų failų leidžiamajame sąraše ir PWA talpykloje. Naudotojo duomenys bei API atsakymai į šią talpyklą nepatenka.

## Patikra ir diegimas

`npm test` tikrina esamus veiksmus ir kalbos modulį. `python tests/acceptance/i18n.py` vykdo tikrą programėlės sąsają su izoliuotu sintetiniu SDK 320 ir 375 px pločiu: registracijos validaciją, LT / EN pasirinkimą, užduotį, valandas, abiejų rūšių kvitus ir nepakeistą naudotojo tekstą. Išorinės užklausos ir netikėti SDK veiksmai šiame teste draudžiami. Esami lietuviški naršyklių scenarijai aiškiai naudoja `lt-LT`.

Laiškų automatinis diegimas naudoja `--templates-only`: keičia tik šešis laiškų turinio ir temų laukus, išsaugo prisijungimo peradresavimus, SMTP ir paskyrų nustatymus. Po pakeitimo tikrinamas Supabase perskaitytas turinys; tai nėra konkretaus laiško pristatymo patvirtinimas. PWA diegimo patikra lygina vykdomų failų ir abiejų kalbos failų kontrolines sumas su konkrečiu `main` commit.
