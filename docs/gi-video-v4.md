# GI Video v4

Prisijungę koordinatoriai ir administratoriai atveria /pilot/?video=v4. Atskiras /pilot/video.html dirba vietoje. Prieš pradedant atskirai informuojama apie automatinę kopiją. Įrašai į viešą svetainę nepatenka.

## Bandymas ir atkūrimas

- Bandomojoje kortelėje rinkitės 720p peržiūrą arba „Išbandyti montažą“. Šis režimas leidžia išbandyti vietinį redagavimą ir MP4 eksportą. Iš bandomojo projekto sklaidos užduotis nekuriama.
- Pasirinkus savo klipus prasideda originalų kopijavimas. Įkeliama 4 MiB dalimis. Nepalikite lango iki „Drive“ patikros. Nutrūkus ryšiui vėl atidarykite tą pačią paskyrą ir pasirinkite tuos pačius failus tokia pačia tvarka. Pakartotinė užklausa atpažįsta versiją pagal turinį ir patikrina paskutinį „Drive“ patvirtintą baitą.
- Po eksporto atskirai saugomas JSON projektas, subtitrai SRT formatu, kai yra tekstas, 720p peržiūra ir, pasirinkus aukštą kokybę, 1080p MP4. Projektai gali naudoti anksčiau patikrintus to paties savininko originalus. Dėl to palikite originalų aplankus. Mygtukas „Atkurti“ patikrina kontrolines sumas ir vėl atidaro montažą. Po lango užvėrimo nebaigtą eksportą gali tekti sukurti iš naujo.
- Neredaguotas suderinamas H.264 MP4 su greitam paleidimui paruoštais metaduomenimis gali būti perduotas bitas į bitą. Keičiamas vaizdas koduojamas iš originalų, ne iš peržiūros. Garsui kopijuojami pilni AAC paketai. Netinkami HDR ir nesuderinami garso takeliai stabdo eksportą.
- „Patvirtinti“ pažymi vietinę versiją. Atskiras pasirinkimas įrašo tik aiškiai patvirtintų tinklų tekstus į GI eilę. Tik paspaudus „Pasirinkti tinklus ir skelbti“, pasirinkus tinklus ir patvirtinus viešinimą vykdytojas gali perduoti įrašą į „Metricool“. Kol užduotis dar nepaimta, ją galima atšaukti kortelėje. Pakartotinis to paties tinklo pasirinkimas nepakeičia anksčiau pateikto teksto.

## Diegimas

Naudojamos privačios lentelės gi_video_config, gi_video_runs, gi_video_assets ir gi_video_outbox. Įdiegti migracijas ir gi-video-archive su JWT tikrinimu. Konfigūracijoje root yra vienintelio skirto bendro disko poaplankio ID, worker_email turi sutapti su GI_RECEIPT_GOOGLE_EMAIL. Tarnybinei paskyrai suteikiama Contributor teisė tik tame aplanke. Naudojama jau sukonfigūruota GI_RECEIPT_WIF tapatybė. Serverio raktų, seanso nuorodų ir tikrų įrašų nelaikyti svetainėje, žurnaluose ar kodo saugykloje.

Sklaidai įdiegti gi-video-media su media.mjs ir gretimos funkcijos drive.mjs. Šis maršrutas vietoje naudotojo JWT tikrina 256 bitų vienkartinei užduočiai išduotą prieigos kodą, susietą su patvirtintu 1080p failu. Jis veikia iki 6 valandų ir leidžia „Metricool“ kartoti to paties vaizdo GET bei HEAD užklausas. Kodo nefiksuoti ataskaitose. Neatitikus kontrolinės sumos ar palikus bandomąjį režimą prieiga nesuteikiama. Tik duomenų bazės operatorius gali vykdyti gi_video_claim(). Patvirtintos eilės tikrinimas vykdomas per „ChatGPT“ kas valandą. Įjungti metricool_ready tik veikiant vykdytojui. Užduoties su neaiškiu rezultatu savaime nekartoti. Pirmiausia patikrinti „Metricool“ planuoklį.

Grąžinant ankstesnę sąsają pirmiausia atšaukti sąsajos pakeitimus. Išsaugoti originalus, projektus, eilių būsenas ir privačias lenteles. Atskirai sustabdyti vykdytoją, jei jis naudojamas.

Patikros vykdomos komandomis `node --test tests/video*.test.mjs`, `npm test` ir `npm run build:pages`.
