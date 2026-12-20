# GI Video · montažas ir privačios versijos

## DI paslaugos

- **Montažo sprendimai** (seka, ištraukos, vaizdai ant kalbos, paryškinimai, kanalų tekstai): Claude Sonnet 5.5, paslaptis `GI_VIDEO_ANTHROPIC_API_KEY`. Apmokama Claude Team plano API kreditais.
- **Kalbos atpažinimas**: OpenAI `gpt-transcribe`, paslaptis `GI_VIDEO_OPENAI_API_KEY`. Claude API garso nepriima.
- Jei Claude nepasiekiamas (pvz., dar neaktyvuoti kreditai), montažą daro OpenAI `gpt-4.1-mini`, kai yra OpenAI raktas.

## Eiga nuo 2026-12 (v2) · be originalų kėlimo į „Drive“

Pagrindinė problema buvo 300–400 MB originalų kėlimas į „Drive“ prieš montažą. Dabar jo nereikia:

1. **Įrašai.** „Pasirinkti įrašus iš galerijos“. Originalai lieka telefone.
2. **Montažas.** „Išklausyti ir sumontuoti su DI“. Telefonas pats išklauso klipų garsą, iškerpa tik kalbos atkarpas (16 kHz mono, be tylos, iki 12 s, pirmos 4 min. kiekvieno klipo) ir siunčia jas nedidelėmis užklausomis (iki 50 s garso, iki 12 atkarpų). Nutrūkus ryšiui kartojama iki 3 kartų, o pakartotinai paspaudus tęsiama nuo neatpažintų atkarpų. Paprastai išsiunčiama 0,2–2 MB vietoj šimtų MB.
   DI gauna nuorašą su laikais ir mažus kadrus. Jis parenka seką, kiekvieno klipo **pradžią ir pabaigą** pagal sakinius, antraštę ir kanalų tekstus. Subtitrai sudedami telefone iš to, kas iš tikrųjų pasakyta ir patenka į ištrauką. Laikai apytiksliai, juos reikia peržiūrėti. Muzikai ar miško garsams „Išklausyti kalbą“ galima išjungti. Vaizdai be kalbos (miškas, kirtavietė, įrodymai) į filmą patenka visada: DI prašoma juos dėti tarp pasakymų po 3–6 s, o trumpinant kiekvienas toks kadras išlaiko bent 3 s. Apraše galima nurodyti „daugiau vaizdų“ arba „daugiau kalbos“.
   Jei kalbos atpažinti nepavyksta (pvz., serveris dar neatnaujintas), montuojama pagal kadrus ir apie tai pranešama.
3. **Peržiūra.** Filmas kuriamas iš originalų telefone (1080p arba 720p). „Pataisyti“ leidžia nurodyti pakeitimą su laiku, DI gali pakartoti montažą su tuo pačiu nuorašu.
4. **Dalytis.** Patvirtintas MP4 (dažniausiai 10–90 MB) su kanalų tekstais ir SRT siunčiamas per telefono „Dalytis“ meniu į „Drive“, „Metricool“ ar soc. tinklų programėles. Jos įkelia fone. Originalus į „Drive“ archyvui galima kelti vėliau per „Wi-Fi“, darbui jų nereikia.

### Vaizdai ant kalbos, formatai ir trukmė

- **Vaizdas ant kalbos.** Kalba ir garsas tęsiasi iš vieno klipo, o tuo metu rodomas kito klipo vaizdas (pvz., kalbant apie kirtimą rodoma kirtavietė). DI siūlo tokias vietas po 2–6 s, ne per pirmas 2 kalbėtojo sekundes. Rankiniu būdu: „Vaizdai ant kalbos“ → „Rodyti vaizdą ant kalbos“ (klipas, laikas filme, trukmė, vieta klipe). Vaizdo klipo garsas filme nenaudojamas, todėl jo garso formatas gali skirtis.
- **Ne visi klipai privalo būti sekoje.** Klipų sąraše nuimkite varnelę, jei klipas reikalingas tik vaizdui arba visai nereikalingas. DI pats praleidžia silpnus, drebančius ar pasikartojančius kadrus.
- **Trukmė iki 3 min** (15 s, 30 s, 1, 1,5, 3 min). Ilgesniems nei 1 min filmams naudojama mažesnė sparta: 3 min 1080p apie 180 MB.
- **Formatai:** 9∶16 (Reels, TikTok, Shorts), 4∶5 (Instagram įrašas), 1∶1, 16∶9 (YouTube, Facebook). Kadras apkerpamas centre.
- **Paryškinti žodžiai.** *Žodžiai tarp žvaigždučių* subtitruose rodomi geltonai. DI pažymi iki 6 svarbiausių frazių iš nuorašo. SRT faile žvaigždučių nėra.
- Versijų lentelės apribojimą atnaujina migracija `20261220212534_gi_video_shapes_and_length.sql` (tik praplėtimas). Kol ji neįdiegta, versijas su 90 ar 180 s arba ne 9∶16 formatu išsaugoti GI paskyroje nepavyks, bet projekto failą atsisiųsti galima.

Klipų sąraše galima ranka nustatyti pradžią ir pabaigą („iki galo“ – visas likęs klipas). Pabaiga išsaugoma projekto versijoje (`clips[].to`, nebūtina).
Serverio funkcija `gi-video-ai` priima naują operaciją `listen` (iki 12 WAV atkarpų, iš viso ≤ 1,63 MB) ir nebūtiną `shots[].speech` montažo užklausoje. Ji grąžina `shots[].end`. Senesni klientai veikia kaip anksčiau.
Kopijų ZIP, „Shortcut“ ir montažo nuorodos liko skiltyje „Daugiau galimybių“.


Tikslas – nuo filmavimo iki patvirtinto įrašo telefone. Svarbu išsaugoti originalus ir vietos garsą.
Ankstesnė schema išsaugota šakoje [snapshot/video-local-2026-12-20](https://github.com/Giriu-inspekcija/giriu-inspekcija-app/tree/snapshot/video-local-2026-12-20).
Pradiniam bandymui naudokite sintetinius įrašus. Paspaudus „Išbandyti be failų“ įrenginyje sukuriamas, dekoduojamas ir vėl koduojamas dviejų sekundžių begarsis 1080p klipas su judančiu žiedu.
Šis bandymas nepatvirtina konkretaus telefono klipo kodeko, mikrofono ar ilgo montažo galimybių.

## Išsaugojimas ir grįžimas

1. GI komandoje atverkite užduočių sritį ir „Vaizdo įrašai · beta“. Koordinatoriui ir administratoriui atsidaro redaktorius su asmeniniu archyvu. Tiesioginis adresas `/pilot/video` skirtas vietiniam darbui be paskyros.
2. Pasirinkite originalus, nurodykite seką, pradžios laikus, trukmę, kokybę ir tekstus. Subtitrų pradžia ir pabaiga skaičiuojamos nuo galutinio filmo pradžios. Peržiūroje spauskite „Pataisyti“, įrašykite tekstą ir rinkitės „Įterpti kaip subtitrą šioje vietoje“. Laiką ir tekstą keiskite skiltyje „Subtitrai“. Patikrinkite laikus kaskart pakeitę seką.
3. Paspaudus „Išsaugoti versiją GI paskyroje“ sukuriamas naujas įrašas. Atskirai galima atsisiųsti projekto JSON failą. Išsaugomi failų vardai, dydžiai, trukmės, pradžios laikai, seka, data, kokybė, tekstinis aprašymas, antraštė, subtitrai ir atskiri FB, IG, TikTok ir istorijų tekstai. Jie gali būti jautrūs. Vaizdo, balso, peržiūros pastabų, patvirtinimo ir MP4 duomenų projekte nėra. MP4 išsaugokite atskirai.
4. Skiltyje „Mano montažai“ atverkite projekto failą arba peržiūrėkite paskyros versijas. Pakartotinai parinkite tuos pačius originalus. Jei jie dar atverti, jie panaudojami iškart. Tikrinamas vardas su plėtiniu, dydis ir trukmė. Pasikeitus failams eksporto tęsti negalima. Šie požymiai nėra originalumo įrodymas. Kiekvieną atkurtą projektą vėl peržiūrėkite. „×“ pašalina tik atitinkamą versiją.
5. Vienas išsaugojimas atitinka vieną momentinę kopiją. Žyma „v“ nurodo eksporto numerį. Iki pirmo eksporto ji lygi nuliui. Kelios kopijos gali turėti tą patį numerį ir skirtingą datą.

## Prieiga ir patikra

`pilot/video.html` neturi tinklo užklausų prieigos. GI naudotojo sesiją tvarko pagrindinis puslapis. Tos pačios kilmės redaktoriui jis perduoda keturias operacijas su `gi_video_versions` ir atskirą DI užklausos metodą. Projektai filtruojami pagal savininką, duomenų bazėje galioja RLS, aktyvaus darbuotojo ir sesijos patikros. Nėra viešo katalogo ar vaizdo įrašų saugyklos. Atsijungimas užveria redaktorių. Nenaudokite tikrų bylų bandomojoje sistemoje.

Migracija – `supabase/migrations/20261220130500_gi_video_versions.sql`. Tikrinkite su `tests/video-versions-rollback.sql` atskiroje transakcijoje, `node --test tests/video.test.mjs`, `npm test` ir `npm run build:pages`. Grąžinant ankstesnę sąsają palikite saugyklą su prieigos apribojimais, kad išliktų išsaugotos versijos.

## Pasirenkama DI pagalba

Programėlėje DI veiksmą inicijuoja prisijungęs koordinatorius arba administratorius. Tiesioginiame viešame redaktoriuje šio veiksmo nėra. Prieš siunčiant kadrus prašoma patikrinti serverio parengtį. Serverio funkcijai `gi-video-ai` reikalinga atskira `GI_VIDEO_OPENAI_API_KEY` paslaptis. Be jos DI išjungtas. Vietinis raktas neįtraukiamas į viešą svetainę. Prieš įjungiant patikrinti prieigą ir atlikti bandymą su sintetiniu įrašu.

Mygtukas „Siųsti kadrus ir pasiūlyti montažą“ perduoda aprašymą, kalbą, trukmes, pradžios taškus ir iki 48 sumažintų kadrų. Pridėti balso pastabą galima atskiru pasirinkimu. Siunčiant pataisymą įtraukiamas tekstas ir laikas, balso įrašo nėra. Atsižvelkite į matomus veidus ir vietos požymius. Nenaudokite tikrų bylų. Failų vardai, originalų garso takeliai ir filmavimo metaduomenys į užklausą neįtraukiami.

DI siūlo visų klipų seką, pradžios taškus, antraštę, trumpus užrašus ir kanalų tekstus. Juos patikrinkite. Ekrano užrašai nėra kalbos nuorašas. Pasiūlymą galima atmesti arba pritaikyti ir vėl atkurti ankstesnį montažą. Vaizdo įrašas kuriamas iš originalų telefone. Joks DI atsakymas nesuteikia leidimo skelbti.

## Subtitrai iš kalbos ir patvirtintas rinkinys

Po pirmojo eksporto prisijungęs darbuotojas gali rinktis „Subtitrai iš kalbos“. Šis veiksmas neprivalomas. Pavyzdžiui, dainai ar miško garsams jo nereikia. Pasirinkite įrašo kalbą (LT arba EN) ir tik tada spauskite garso siuntimo mygtuką. Patikrinus prieigą ir parengtį perduodama iki 60 s peržiūros garso (16 kHz, mono). Originalai, vaizdas, užduotis ir failų vardai šiuo veiksmu nesiunčiami. Eksporto garsas lieka nepakeistas.

Nuorašą patikrinkite. Eilučių laikas apskaičiuojamas telefone pagal garso aktyvumą ir pauzes. Triukšmas, muzika ir neaiški kalba gali lemti klaidas. „Taikyti ir taisyti“ pakeičia esamus subtitrus, juos galima redaguoti arba atkurti ankstesnį variantą. Iš naujo sukurkite peržiūrą prieš patvirtindami.

Po patvirtinimo galima vienu veiksmu perduoti galutinį MP4, užpildytus kanalų tekstus ir SRT failą, jei yra subtitrų. Subtitrai jau matomi vaizde. Į rinkinį neįtraukiami originalai, failų vardų sąrašas, balso pastaba ar projekto aprašymas. Naudojamas įrenginio dalijimosi meniu arba, jei jis nepalaiko rinkinio, ZIP (MP4 iki 100 MB). Pakeitus tekstus patvirtinti reikės iš naujo. Dalijantis patikrinkite paskirtį. Automatinio skelbimo nėra.

## Toliau planuojama

- Patikrinti įrašus tikrame telefone, lietuvišką kalbą skirtingoje aplinkoje ir subtitrų laikus.
- „Drive“ aplankai pagal datą ir projektą, tęsiami įkėlimai, atskiros originalų, atrankos ir galutinių versijų vietos.
- Peržiūra ir tik konkrečiai versijai bei tekstams skirtas patvirtinimas. „Metricool“ atskiri FB, IG, TikTok įrašai ir FB bei IG istorijos, kiti kanalai pasirenkami atskirai. Registruoti kiekvieno kanalo rezultatą, nekartoti pavykusių publikacijų. Jei nuorodą reikia pridėti pačioje platformoje, parodyti tai prieš patvirtinimą.
- Kol kas nėra automatinio „Drive“ įkėlimo ar „Metricool“ publikavimo. Vietinis patvirtinimas nesuteikia leidimo skelbti.

## Vietinis darbas be parengto plano

Pasirinkite iki 24 originalų. Metaduomenų data yra redaguojama užuomina. Failo keitimo laikas nėra filmavimo data.
Nurodykite trukmę, pradžios taškus, klipų seką ir antraštę. 1080p arba 720p peržiūra kartu yra ir eksportas.
Paprastasis montažas vienodai paskirsto laiką klipams. Patvirtinimas galioja tik tam eksportui atvertame lange.
Pataisymas atšaukia patvirtinimą. Galima kopijuoti pastabą su laiku. Pasidalijimas vyksta tik per sistemos meniu.

Kopijų režimas išlaiko visą kadrą, iki 480 sekundžių, 15 k./s, 540 × 960 arba 960 × 540.
ZIP be pakartotinio suspaudimo apima klipus, planavimo pastabą, failų vardus, trukmes ir pasirenkamą iki 60 s balso įrašą.
Mikrofonas prašomas tik jį pasirinkus. Vietinis eksportas nieko neperduoda DI.
Nėra įkėlimo į Drive, foninio siuntimo ar publikavimo. Pastabas ir failus gali perskaityti kiekvienas gavęs ZIP.

## Darbo eiga su parengtu planu

1. „Photos“ pažymėkite įrašus. Per „Share“ paleiskite „GI-Video“. Trumpinys kiekvienam įrašui ima pavadinimą, perkoduoja 960 × 540 režimu su garsu, prideda GI-PROXY- ir perduoda rezultatus „Share“. Patikrinkite gavėją ir kopijų dydį.
2. Iš kopijų parengiamas GI Video v1 JSON planas. Kopijos turi apimti visą originalo trukmę, greitis 1×. Ištraukų laikai skaičiuojami sekundėmis nuo atitinkamo klipo pirmo vaizdo kadro, subtitrų laikai nuo galutinio filmo pradžios.
3. Atverkite nuorodą su planu. Pasirinkite tik reikalingus originalus, pageidautina iš „Files“ originaliais vardais. „Photos“ gali konvertuoti rinkmenas arba pakeisti vardus. Sutapimas pagal vardą, raišką ir trukmę (paklaida 0,15 s) nėra kilmės įrodymas. Tikrinkite rezultatą.
4. Spauskite „Kurti peržiūrą“. Kol vyksta eksportas, laikykite langą atvertą. Telefono atmintis gali riboti trukmę. Peržiūrėkite spalvas, garsą, kadravimą ir subtitrus prieš išsaugodami ar dalydamiesi.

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
