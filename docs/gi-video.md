# GI Video · bandomasis vietinis eksportas

Koordinatoriaus darbo vietoje atverkite „Vaizdo įrašai“. Tiesioginis adresas po diegimo – `/pilot/video.html`.
Tai atskiras viešas statinis įrankis, neturintis prieigos kodo prie GI duomenų bazės. Jokios bylos ar paskyros
nereikia. Bandomajai patikrai naudokite tik sintetinius failus. Puslapis nesiunčia klipų, nesaugo plano
ir nieko neskelbia. Užvėrus puslapį reikia iš naujo pasirinkti failus ir atverti planą.

## Vietinis darbas be parengto plano

Pasirinkite iki 24 originalų. Metaduomenų data yra redaguojama užuomina. Failo keitimo laikas nėra filmavimo data.
Nurodykite trukmę, pradžios taškus, klipų seką ir antraštę. 1080p arba 720p peržiūra kartu yra ir eksportas.
Paprastasis montažas vienodai paskirsto laiką klipams. Patvirtinimas galioja tik tam eksportui atvertame lange.
Pataisymas atšaukia patvirtinimą. Galima kopijuoti pastabą su laiku. Pasidalijimas vyksta tik per sistemos meniu.

Kopijų režimas išlaiko visą kadrą, iki 480 sekundžių, 15 k./s, 540 × 960 arba 960 × 540.
ZIP be pakartotinio suspaudimo apima klipus, planavimo pastabą, failų vardus, trukmes ir pasirenkamą iki 60 s balso įrašą.
Mikrofonas prašomas tik jį pasirinkus. Pasirinkta data, balso įrašas ir aprašymas yra skirti redaktoriui, neperduodami DI.
Nėra įkėlimo į Drive, foninio siuntimo ar publikavimo. Pastabas ir failus gali perskaityti kiekvienas gavęs ZIP.

## Darbo eiga su parengtu planu

1. „Photos“ pažymėkite įrašus. Per „Share“ paleiskite „GI-Video“. Trumpinys kiekvienam įrašui ima pavadinimą, perkoduoja 960 × 540 režimu su garsu, prideda GI-PROXY- ir perduoda rezultatus „Share“. Patikrinkite gavėją ir kopijų dydį.
2. Iš kopijų parengiamas GI Video v1 JSON planas. Kopijos turi apimti visą originalo trukmę, greitis 1×. Ištraukų laikai skaičiuojami sekundėmis nuo atitinkamo klipo pirmo vaizdo kadro, subtitrų laikai nuo galutinio filmo pradžios.
3. Atverkite nuorodą su planu. Pasirinkite tik reikalingus originalus, pageidautina iš „Files“ originaliais vardais. „Photos“ gali konvertuoti rinkmenas arba pakeisti vardus. Sutapimas pagal vardą, raišką ir trukmę (paklaida 0,15 s) nėra kilmės įrodymas. Tikrinkite rezultatą.
4. Spauskite „Kurti MP4“. Kol vyksta eksportas, laikykite langą atvertą. Telefono atmintis gali riboti trukmę. Peržiūrėkite spalvas, garsą, kadravimą ir subtitrus prieš išsaugodami ar dalydamiesi.

~~~json
{"version":1,"format":"reel","title":"Miško žingsniai",
 "clips":[{"file":"GI-PROXY-Test1.m4v","in":0.31,"out":1.31,"duration":3},
          {"file":"GI-PROXY-Test2.m4v","in":1.1,"out":2.6,"duration":3}],
 "captions":[[0.5,2,"Pirmas bandymas"]]}
~~~

## Ribos ir patikra

- Iki 24 ištraukų. Reel iki 60 s, story iki 15 s. MOV / MP4 SDR bent 1080p.
  9∶16 centrinis apkirpimas, H.264 1080 × 1920 30 k./s, siekiama 12 Mb/s. Reikalingas WebCodecs ir H.264 koduotuvas.
  Šaltinio originalai nepakeičiami. Eksportas yra naujas failas, netinka įrodymo originalui pakeisti.
- Vienodų parametrų AAC paketai perkeliami be filtrų ir perkodavimo. Ties pjūviu atmetami ribą kertantys garso paketai.
  Jei bent vienas klipas neturi garso, visi turi būti be garso. Kitoks garsas, HDR ir papildomi efektai nepalaikomi.
- Patikra telefone prieš diegimą. Supriešinta tvarka pasirinkite du 3 s skirtingų spalvų, skirtingo tono failus Test1.mov ir Test2.mov.
  Tikimasi 75 kadrų, pirmos spalvos ir tono iki 1 s, antros spalvos ir tono iki 2,5 s. Pakartokite pasirinkę kopiją ar netinkamą failą, pabandykite sustabdyti eksportą, patikrinkite išsaugojimą. Nėra įkėlimo užklausų.
- Įtraukta nepakeista [Mediabunny 1.66.8](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz) naršyklės versija iš npm, MPL 2.0. Licencija ir nuoroda į šaltinį prieinamos pačiame įrankyje.

## Montažo nuoroda

Prie puslapio adreso be plėtinio pridėkite `#p=` ir UTF-8 v1 plano JSON užkoduotą base64url be užpildo.
Pavyzdys Node.js aplinkoje – `'#p='+Buffer.from(JSON.stringify(plan)).toString('base64url')`.
Trumpo bandymo adresas – `/pilot/video#test` su failu GI-test.mp4 (6 s).
Atvėrus nuorodą lieka parinkti originalus ir patvirtinti eksportą. Jei plano nėra, atidaromas vietinis redaktorius.
Fragmentas nėra siunčiamas puslapio serveriui, tačiau turintys nuorodą gali perskaityti failų vardus ir subtitrus.
Nenaudokite jautrių duomenų. Ilgas nuorodas kai kurios programėlės gali trumpinti.
