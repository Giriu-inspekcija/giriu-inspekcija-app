# Bendri mėnesio kelionių lapai – v4.2.0

## Sutarta eiga

Kiekvienam buhalteriniam mėnesiui naudojama viena bendra native Google Sheets
knyga visiems patvirtintiems savanoriams ir vadovui. Abu organizacijos išlaidų
projektai dalijasi tuo pačiu privačiai patvirtintu buhalterijos root ir mėnesiu.
Failas kuriamas gavus pirmą tinkamą to mėnesio kuro čekį. Mėnesį lemia patvirtinta
čekio data. Originalas ir kelionių lapas yra tame pačiame metų / mėnesio aplanke.

Matomi laukai A:E: **Data; Vardas ir pavardė; Maršrutas; Kelionės tikslas; Kuro
litrai**. Kilometrų ir automobilio šiam režimui nereikia. Litrai yra skaičius arba
tuščias langelis, jei jų nepavyko patikimai nustatyti. Kiekvienas atskiras kuro
čekis duoda atskirą eilutę, taip pat ir keli tos pačios kelionės pylimai.

Vardas imamas iš serverio profilio arba privačiai patvirtinto apskaitos vardo
susiejimo ir užfiksuojamas kartu su visomis kitomis reikšmėmis. Trūkstamos
pavardės nespėjamos. Registracijos forma prašo vardo ir pavardės. Tekstas į
Sheets perduodamas kaip literalios reikšmės, todėl į formulę panašus maršrutas ar
tikslas nevykdomas.

Vadovo savo išlaidų automatinis patvirtinimas ir kitų savanorių išlaidų peržiūra
išlieka ankstesnės politikos atsakomybė. Koordinatoriams ši versija nesuteikia
naujos tvirtinimo teisės. Naujas bendras lapas nekeičia Drive prieigų.

## Atkūrimas ir pasikartojimų apsauga

Prieš Sheets veiksmus originalas patikrinamas pagal SHA-256 ir išsaugomas Drive,
o jo patvirtintas ID užfiksuojamas DB. Mėnesio paskirtis turi vieną privačią,
visiems projektams bendrą registraciją ir kūrimo lease. Originalo rezervacija
patvirtina konkretų mėnesio aplanką; worker negali pateikti savos paskirties.

Native Google Workspace failų kūrimui iš anksto sugeneruoti Drive ID nepalaikomi.
Todėl prieš vienintelę kūrimo užklausą DB išsaugomas jos pradžios faktas ir token.
Praradus atsakymą, failas atkuriamas tik pagal tą token, formato versiją, mėnesį,
diską ir tėvinį aplanką. Neaiškus rezultatas nesukelia antro create; kelios
atitiktys sustabdo pristatymą. Laukiantis kito kvito kūrimo lease darbuotojas
atidėdamas darbą neišnaudoja įprasto kvito bandymų limito.

Prieš įrašą tikrinamos visos penkios antraštės, kortelė ir jos fingerprint.
Eilutė bei unikalus developer metadata žymeklis įrašomi vienu atominiu Sheets
batch. Idempotentiškumo raktas yra projektas ir čekis, o binding apima visas
penkias nekintančias reikšmes. Pakartojimas po prarasto atsakymo užbaigia tą
patį įrašą. Senas personalinis v1 adapteris ir užbaigti istoriniai įrašai
neperadresuojami bei neperrašomi.

Google API pagrindas:

- [Native failų ir iš anksto sugeneruotų ID apribojimai](https://developers.google.com/workspace/drive/api/guides/create-file)
- [Failo appProperties ir paieška](https://developers.google.com/workspace/drive/api/guides/properties)
- [Atominis Sheets batchUpdate](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate)

## Diegimas ir sustabdymas

1. Migracija sukuria privačią infrastruktūrą be aktyvios mėnesio politikos.
2. Po keturių privalomų tikslaus kandidato CI patikrų įdiegiama suderinama
   `receipt-workspace-inbox` versija su išlaikytu JWT patikrinimu.
3. Operatorius patikrina esamą Drive root, projektų maršrutus, originalų
   rezervacijas, tuščią nebaigtų pristatymų eilę ir užregistruoja patikrintą
   einamojo mėnesio knygą. Privačius tikrus ID ir asmens vardų susiejimus laiko DB.
4. Įjungiama politika būsimiems kuro pristatymams. Istorinės eilutės nekinta.
5. Patikrinama faktinė migracija, Edge versija, invariantai ir viešos programėlės
   failų sutapimas su sujungtu main. Gamybinių fiktyvių kvitų ir mokamų OCR testų
   šiai patikrai nereikia.

Sustabdymui išjungti naujų mėnesinių įrašų priėmimą pagal privačią politiką;
nekaitalioti jau prisegtų taikinių ar paskelbti originalo išsaugojimo galutiniu
mėnesio pristatymo rezultatu. Negrąžinti seno Edge, kol yra nebaigtų v2 darbų.
Atstatymą ir esamų mėnesinių darbų atnaujinimą atlikti pagal faktinę DB būseną,
neištrinant mėnesio žurnalų, žymeklių, archyvo ar originalų.

Tiksliniai testai: `tests/receipt-monthly-travel.test.mjs` ir realios izoliuotos
DB `tests/acceptance/receipt_policy_database.mjs`. Įrodymus fiksuoti konkretaus
PR ir main SHA kontrolinėje būsenoje, ne laikyti šį dokumentą patikros rezultatu.
