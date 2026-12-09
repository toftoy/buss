# Busspill («Jakt») – design, fase 1

Dato: 2026-12-09 · Status: til gjennomlesing

## Mål

Et offentlig spill for dem som tar buss i Bergen: Du sjekker inn på bussen du sitter på, og
turen gir kort, skatter og strekninger du tar. Fase 1 er bare på telefonen (ingen server, ingen
konto). Den bygger grunnmuren for fase 2, der spillere konkurrerer om å eie busser, strekninger og
linjer via en felles server.

Kjernen er at sanntidsdataene fra Entur viser hvor hver buss er. Når telefonens posisjon følger
en bestemt buss, er spilleren ombord, uten QR-koder eller billettsjekk.

## Avgrensning

Med i fase 1:
- innsjekk på en buss og løpende bekreftelse av turen
- stedskort (holdeplasser og landemerker), dagens skatter, strekninger tatt lokalt
- merker og nivå
- zen-modus (bonus for å legge bort mobilen)

Ikke med i fase 1: poengtavle, venner, overtakelse mot andre spillere, gjett-utfordringer,
steds-quiz, egen app.

## Oppbygging

En egen side, `jakt.html`, i repoet `toftoy/buss` (toftoy.github.io/buss/jakt.html), laget for
mobil. Busskartet (`index.html`) endres ikke. Kart: Leaflet, som busskartet.

Filer, hver med én jobb:

| Fil | Jobb | Avhenger av |
|---|---|---|
| `jakt/data.js` | Henter sanntidsposisjoner (Entur vehicles) og rutedata (Entur Journey Planner). Velger riktig oppføring når en buss har flere (som busskartet). | nett |
| `jakt/ride.js` | Innsjekk, bekreftelse og avslutning av en tur. Ut: en bekreftet tur som liste over kjørte strekninger og passerte posisjoner (fra bussen). | data.js, GPS |
| `jakt/game.js` | Spillreglene: gjør turer om til hendelser (nytt kort, skatt funnet, strekning tatt, merke, poeng). Ren logikk uten skjerm og nett. | ingen |
| `jakt/store.js` | Lagring på telefonen (IndexedDB): turer, kort, skatter, strekninger, merker, poeng. Én tydelig grense ut, så en server kan kobles på i fase 2. | ingen |
| `jakt/ui.js` | Skjermbildene, inkludert zen-modus. | alle |

Dataflyt: GPS + sanntid → `ride.js` (bekreftet tur) → `game.js` (hendelser) → `store.js`
(lagres) → `ui.js` (vises).

Busskartet beholder foreløpig sin egen datakode. Å flytte den over til `jakt/data.js` er ikke en
del av denne jobben.

## Personvern

GPS-sporet forlater aldri telefonen og lagres ikke. Det som lagres, er turer på strekningsnivå:
linje, kjøretøy-ID, strekninger (holdeplass til holdeplass), tidspunkt og om zen-modus var på.
Det er nok for fase 2 uten å avsløre hvor spilleren bor.

## Innsjekk og tur

**Sjekke inn**
1. Spilleren trykker «Jeg er på bussen». Spillet henter posisjonen og de siste bussposisjonene.
2. Kandidater: busser innenfor 80 m, rangert etter avstand og (hvis spilleren beveger seg) lik
   retning. Den beste står øverst, for eksempel «27 mot Åsane, 20 m».
3. Spilleren velger bussen. Turen er ubekreftet til GPS-en har fulgt bussen i minst 30 sekunder
   og 150 m. Først da teller strekninger, kort og skatter.

**Underveis** (hver oppdatering, cirka hvert 10. sekund)
- Innenfor 120 m av bussen: bekreftet.
- Lenger unna: én glipp.
- Tunnel: Når bussen ifølge busskartets tunnelregel trolig er i en tunnel, eller posisjonen står
  fast ved en tunnelinngang, pauses sjekken. Turen fortsetter på andre siden, og tunnelstrekningen
  teller.
- Kø (bussen og spilleren står stille): bekreftet.

**Avslutte**
- Tre glipper på rad (cirka 30 sekunder): turen avsluttes.
- Bussen kommer til endeholdeplassen: turen avsluttes der.
- Spilleren trykker «Gå av».
- Turen lagres med strekningene spilleren var med på, beregnet fra bussens posisjon (mer presis
  enn telefonens GPS).

**Bytte buss**: ny innsjekk. Byttet logges.

**Begrensning på iPhone**: Nettsider får ikke GPS med skjermen av eller i bakgrunnen. Siden ber
om å holde skjermen våken (Wake Lock). Lukkes siden, pauses turen og fortsetter ved neste åpning
hvis spilleren fortsatt er på samme buss.

**Feilsituasjoner**
- Posisjon nektet: Spillet forklarer at det ikke virker uten.
- Ingen buss innen 80 m: «Fant ingen buss innen 80 m. Gå nærmere eller vent til bussen kjører.»
- Sanntiden faller ut: Turen pauses og avsluttes ikke.

## Spillinnhold

**Stedskort (permanent samling)**
- Holdeplasskort: hver holdeplass passert på en bekreftet tur. Kilde: Entur.
- Landemerker: kjente steder nær bussrutene fra OpenStreetMap, bare de med Wikipedia/Wikidata-
  oppføring. Kortet gis når bussen passerer innen 300 m. Hentes i nettleseren og lagres på
  telefonen. Svarer ikke OpenStreetMap, blir det bare holdeplasskort til neste gang.
- Sjeldenhet etter hvor få bussturer som passerer stedet per dag (fra Entur Journey Planner):
  sjelden, uvanlig, vanlig.

**Dagens skatter (lik for alle, ny hver dag)**
- Cirka 15 skatter ved tilfeldige holdeplasser i Bergen. Trekningen bruker dagens dato som frø,
  så alle får de samme uten server.
- Plukkes opp når en bekreftet tur passerer stoppet. Kartet viser hvor de ligger og hvilke linjer
  som går dit.
- Bergenske gjenstander: måke, regnjakke, skillingsbolle, paraply, fiskekake.

**Strekninger (lokal overtakelse)**
- Strekning: holdeplass til holdeplass på en linje, uavhengig av retning.
- Kjørt strekning er «din». Styrke = antall turer de siste 14 dagene. Den falmer uten nye turer.
- Alle strekninger på en linje tatt: linjen er din.
- Fase 2: samme regnestykke på serveren for alle spillere; sterkest eier.

**Merker**: første tur, gjennom Fløyfjellstunnelen, alle stopp på en linje, 5 linjer,
nattbuss, sju dager på rad, tre bytter på én tur, Skjermfri (hel tur i zen-modus).

**Poeng og nivå**: nytt kort, skatt, ny strekning, og litt for hver kjørt strekning. Poeng gir
nivå.

## Zen-modus

Belønning for å legge bort mobilen.
- Etter innsjekk: «Zen-modus». Skjermen blir svart med én svak linje, for eksempel
  «27 mot Åsane · zen · +25 %». (En nettside kan ikke styre lysstyrken; svart skjerm bruker
  nesten ikke strøm.) Skjermen holdes våken så GPS-en går.
- Alt samlet mens zen-modus er på, gir 25 % flere poeng.
- Ut av zen-modus: hold fingeren på skjermen i 2 sekunder. Korte trykk ignoreres (så den ikke
  våkner i lomma). Bonusen gjelder til man går ut.
- Bytter spilleren app eller låser telefonen, pauses turen; bonusen gjelder ikke for den delen.
- Ingen lyd eller vibrasjon underveis. Ved retur vises en oppsummering, for eksempel «Mens du var
  i zen: 6 strekninger, 2 nye kort, 1 skatt, +25 %».

## Fase 2 (ikke nå, men forberedt)

Turene lagres med kjøretøy-ID, linje, strekninger og tidspunkt. En server kan da regne ut eier av
busser (mest kjørt kjøretøy siste uke), strekninger og linjer, og vise poengtavle. `store.js` får
en synkroniseringsdel; resten endres ikke. Server, kallenavn, juks og moderering avgjøres da.

## Testing

- `game.js` testes med oppdiktede turer: kort, skatter, strekninger, merker, poeng og
  zen-bonus.
- `ride.js` testes med opptak av GPS-spor og bussposisjoner (oppdiktede og fra ekte Entur-data):
  innsjekk, ubekreftet til bekreftet, glipper, tunnel, kø, endeholdeplass.
- `store.js` testes mot IndexedDB i nettleseren (Playwright).
- Hele siden testes i Playwright med falsk GPS og ekte sanntid fra Entur.
- Endelig test: på en ekte busstur.
