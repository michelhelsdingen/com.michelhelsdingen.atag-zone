# Ariston NET cloud API, spike-bevindingen

Datum spike: 2026-09-04, tegen de echte cloud, ketel "Hofesch" (gateway
F0AD4E1F2BA6, systeemtype sys=3, Galevo-familie). Script: `spike/read.js`,
alleen GET/lees-acties, geen enkele set-aanroep gedaan.

## Bron

Reverse-engineered uit de Python-bibliotheek `fustom/python-ariston-api`
(pip-package `ariston`) en `fustom/ariston-remotethermo-home-assistant-v3`,
gekloond naar de scratchpad voor deze taak. sys=3 komt overeen met
`SystemType.GALEVO` in die bibliotheek en gebruikt de klasse
`AristonGalevoDevice` (bestand `ariston/galevo_device.py`).

## Basis-URL en headers

- Basis-URL: `https://www.ariston-net.remotethermo.com/api/v2/`
- Elke request stuurt een `User-Agent: RestSharp/106.11.7.0` mee (dat is de
  user-agent van de officiele .NET-app, gebruikt door de referentie-clients).
- Na inloggen gaat het token mee als header `ar.authToken: <token>`, niet als
  Bearer-token en niet als cookie.

## Login en sessie

- `POST accounts/login` met JSON-body `{"usr": "<email>", "pwd": "<wachtwoord>"}`.
- Response: `{"token": "<lange string>"}`. In de spike was het token 296
  tekens lang.
- Er is geen zichtbare vervaltijd in de response. De referentie-library gaat
  ervan uit dat het token kan verlopen en behandelt een HTTP 405 op een
  latere request als "token ongeldig, opnieuw inloggen": bij 405 opnieuw
  `accounts/login` doen en de mislukte request eenmalig herhalen. Blijft het
  405 geven, dan is het waarschijnlijk een verkeerd wachtwoord.
- Bij een generieke fout (niet 404/405/429) doet de referentie-library eerst
  5 seconden wachten en de request eenmalig herhalen voordat hij opgeeft.
- HTTP 404 wordt stil als "geen data" behandeld (null), geen exception.
- HTTP 429 is rate limiting; in de spike niet tegengekomen bij een handvol
  requests kort na elkaar, maar wel iets om in de Homey-app netjes af te
  vangen (backoff, niet meteen opnieuw proberen).

## Devices ophalen

- `GET remote/plants` geeft een array met een volledig object per installatie
  (plant). Voor dit account kwam er precies 1 plant terug: "Hofesch".
- Relevante velden per plant: `gw` (gateway-id, de sleutel voor alle andere
  calls), `name`, `sys` (systeemtype, 3 = Galevo), `sn` (serienummer),
  `fwVer`, `loc` (adres/coordinaten), `mqttApiVersion`, `isOffline48H`.
- Er bestaat ook `remote/plants/lite` (lichte lijst) en `velis/plants` voor
  boilers van het Velis-type (niet van toepassing hier, dit is een normale
  cv-ketel met kamerthermostaat).

## Features ophalen

- `GET remote/plants/{gw}/features` geeft een plat object terug met
  boolean/enum-vlaggen die bepalen wat het toestel wel en niet ondersteunt,
  plus de array `zones` (voor deze ketel 1 zone, nummer 1, geen naam
  ingesteld).
- Belangrijkste vlaggen voor Hofesch: `hasBoiler: true`, `dhwModeChangeable:
  true`, `autoThermoReg: true`, `hasMetering: true`, `pilotSupported: true`,
  `hybridSys: false`, `bufferTimeProgAvailable: false`, `hasVmc: false`,
  `hasSlp: false`.
- **Deze features-vlaggen bepalen welke properties je hierna mag opvragen**,
  zie de valkuil hieronder.

## Waarden ophalen (dataItems)

- `POST remote/dataItems/{gw}/get?umsys=si` met body:
  ```json
  {
    "useCache": false,
    "items": [{"id": "PlantMode", "zn": 0}, {"id": "ZoneMeasuredTemp", "zn": 1}, "..."],
    "features": { "...de volledige features-response van hierboven..." },
    "culture": "en-US"
  }
  ```
  `umsys` is `si` voor metrisch of `us` voor Amerikaanse eenheden.
- `zn` is de zone (0 voor ketel-brede properties, het zone-nummer voor
  thermostaat-properties per zone).
- De response is `{"items": [...]}`, elk item met: `id`, `zone`, `value`,
  `min`, `max`, `step`, `decimals`, `unit`, `readOnly`, `error`, `invalid`, en
  bij keuzelijsten ook `options` (numerieke codes) en `optTexts` (Engelse
  labels op dezelfde index).
- Ketel-properties die iets teruggaven voor Hofesch: `PlantMode`,
  `IsFlameOn`, `Holiday`, `OutsideTemp`, `Weather`, `HeatingCircuitPressure`,
  `ChFlowTemp`, `ChFlowSetpointTemp`, `DhwTemp`, `DhwTimeProgComfortTemp`,
  `DhwTimeProgEconomyTemp`, `DhwMode`, `AutomaticThermoregulation`.
- Per-zone properties die iets teruggaven: `ZoneMeasuredTemp`,
  `ZoneDesiredTemp`, `ZoneComfortTemp`, `ZoneMode`, `ZoneHeatRequest`,
  `ZoneEconomyTemp`, `ZoneDeroga`, `IsZonePilotOn`, `VirtTempOffsetHeat`,
  `HeatingFlowTemp`, `HeatingFlowOffset`, `ZoneName`, `VirtTempSetpointHeat`,
  `VirtComfortTemp`, `VirtReducedTemp`.
- Properties die je wel mag opvragen maar die stil zonder item in de response
  terugkomen als het toestel ze niet heeft (voorbeeld hier:
  `IsHeatingPumpOn`, `DhwStorageTemperature`, `AntilegionellaOnOff`,
  `AntilegionellaTemp`, `AntilegionellaFreq`, `IsQuite`,
  `CoolingFlowTemp`/`CoolingFlowOffset`, `VirtTempSetpointCool`,
  `VirtTempOffsetCool`). Die kun je gewoon in de request-lijst laten staan.

### Valkuil: sommige properties geven een harde 500 in plaats van te ontbreken

`HybridMode` en alle `Buffer*`-properties (`BufferControlMode`,
`BufferTimeProgComfortHeatingTemp`, `BufferTimeProgEconomyHeatingTemp`,
`BufferTimeProgComfortCoolingTemp`, `BufferTimeProgEconomyCoolingTemp`) zijn
niet zomaar afwezig als het toestel ze niet heeft: de hele
`dataItems/{gw}/get`-call gooit dan een `HTTP 500 ":-( Gateway error from
<gw> (Response code: InternalError)"`, voor alle items in die ene request,
niet alleen voor het niet-ondersteunde item. Hofesch heeft `hybridSys: false`
en `bufferTimeProgAvailable: false`, dus die properties zijn eruit gelaten.

**Werkwijze in de Homey-app**: bouw de items-lijst op basis van de
features-response (alleen `HybridMode` opvragen als `hybridSys` true is,
alleen `Buffer*` opvragen als `bufferTimeProgAvailable` true is), in plaats
van altijd de volledige vaste lijst te sturen zoals de Python-referentie doet.

## Diagnostiek (menuItems)

- `GET menuItems/{gw}?menuItems=119,124` geeft losse diagnostische waarden
  die niet in dataItems zitten. Voor Hofesch getest: menu-item 119 =
  "Signal Level" (90%, wifi-signaalsterkte van de gateway) en menu-item 124 =
  "CH return temperature" (retourtemperatuur cv, 52°C).
- Response-item heeft o.a. `id`, `nodeId`, `text` (Engels label), `value`,
  `unit`, `min`, `max`, `decimals`.

## Actuele waarden uit de spike (Hofesch, 2026-09-04)

| Property | Waarde |
|---|---|
| Modus (PlantMode) | 1 = Winter |
| Brander aan (IsFlameOn) | 0 = uit |
| Waterdruk CV (HeatingCircuitPressure) | 1,0 bar |
| Aanvoertemp CV (ChFlowTemp) | 54°C |
| Aanvoer-setpoint CV (ChFlowSetpointTemp) | 85°C |
| Buitentemperatuur (OutsideTemp) | 20°C |
| Retourtemp CV (menuItem 124) | 52°C |
| Warmwatertemp (DhwTemp) | 60°C |
| Warmwatermodus (DhwMode) | 2 = Always active |
| Kamertemperatuur zone 1 (ZoneMeasuredTemp) | 23,5°C |
| Gewenste temperatuur zone 1 (ZoneDesiredTemp) | 21°C |
| Comforttemperatuur zone 1 (ZoneComfortTemp) | 21°C |
| Zone-modus (ZoneMode) | 2 = Manual |
| Warmtevraag zone 1 (ZoneHeatRequest) | 0 = uit |
| Wifi-signaal gateway (menuItem 119) | 90% |

`PlantMode.optTexts` voor deze ketel: Summer, Winter, Heating only, OFF
(codes 0, 1, 2, 5). `ZoneMode.optTexts`: OFF, Manual, Time program (codes 0,
2, 3, let op: geen code 1, die staat in de enum wel als MANUAL_NIGHT maar zit
niet in de opties van dit toestel). `DhwMode.optTexts`: Disabled, Time Based,
Always active (codes 0, 1, 2).

## Setters (gemeten 23-10-2026, zie ook het kopje over Tijdprogramma hieronder)

Oorspronkelijk alleen gedocumenteerd, inmiddels end-to-end gemeten op de
ATAG-ketel van Michel:

- `POST remote/dataItems/{gw}/set?umsys=si` met body
  `{"items": [{"id": "<property>", "value": <nieuw>, "prevValue": <oud>,
  "zone": <zn>}], "features": {...}}` voor alles wat via dataItems loopt
  (target-temperatuur zone, DHW-temperatuur, PlantMode, ZoneMode, enzovoort).
- Voorbeeld target-temperatuur zone: property `ZoneComfortTemp` (niet
  `ZoneDesiredTemp`, die is `readOnly: true`).
- Voorbeeld DHW-temperatuur: property `DhwTemp`.


## Tijdprogramma: de doeltemperatuur is daar niet te zetten (gemeten 23-10-2026)

Naar aanleiding van een diagnoserapport van een gebruiker van v1.2.2: "De
temperatuur wijzigen in Homey werkt niet; na 180 seconden springt de ingestelde
waarde terug." Die 180 seconden is exact `DEFAULT_POLL_INTERVAL`, dus het
terugspringen is onze eigen poll die de tegel overschrijft.

Nagebouwd op Michels eigen ketel, met de zone tijdelijk op Tijdprogramma:

| Tijd | Wat | Uitkomst |
|---|---|---|
| 19:23 | 18,5 gezet vanuit Homey, zone op Handmatig | blijft staan over twee pollrondes, cloud neemt hem over |
| 19:33 | zone naar Tijdprogramma (ZoneMode 2 -> 3) via Homey | lukt, cloud staat op 3 |
| 19:34 | geen gebruikersactie | poll trekt de tegel zelf van 18,5 naar 19 |
| 19:35 | 21 gezet vanuit Homey | ZoneComfortTemp wordt 21, ZoneDesiredTemp blijft 19 |
| 19:37 | poll | tegel springt terug naar 19 en blijft daar |

**Oorzaak.** We schrijven naar `ZoneComfortTemp` (`device.js:203`) maar lezen
`ZoneDesiredTemp` terug op `target_temperature` (`device.js:138-141`). In
Handmatig (ZoneMode 2) zijn die twee gelijk, dus daar valt niets op. In
Tijdprogramma (ZoneMode 3) komt de actieve waarde uit het tijdprogramma zelf:
`GET remote/timeProgs/{gw}/ChZn{zone}?umsys=si` geeft voor deze ketel
`baseTemp: 19`, `tick: 0.5`, `allowedTemp: [0, 8]` en per dagplan slices met een
offset. Vrijdag na 08:00 geldt offset 0, dus 19,0 graden, precies de waarde die
`ZoneDesiredTemp` teruggaf. De comforttemperatuur speelt daar geen rol in, dus
hem schrijven kan de actieve waarde structureel niet verzetten.

**`ZoneDeroga` IS de uitweg, maar alleen met een `expiresOn` erbij.** Eerst leek
hij dood: een set van 0 naar 21 levert `HTTP 200 {"success":true}` terwijl de
waarde daarna nog steeds 0 is, terwijl `ZoneComfortTemp` in dezelfde minuut met
hetzelfde antwoord wel aankomt. **Dus `{"success":true}` van deze cloud
garandeert niet dat de waarde is overgenomen; teruglezen is de enige toets.**

De officiele client wees de weg. In `Scripts/R2/app.bundle.min.js` van het
ATAG Zone-portaal staat `isDerogaToActivate()` met `zoneMode === timeProg`, en
leest hij de afwijking als `null != u.expiresOn`. `ZoneDeroga` is daar dus geen
kaal getal maar een waarde met een einddatum. Met dat veld erbij werkt het:

```
POST remote/dataItems/{gw}/set?umsys=si
{"items":[{"id":"ZoneDeroga","value":21,"prevValue":0,"zone":1,
           "expiresOn":"2026-10-23T23:00:00"}],"features":{...}}
```
Daarna: `ZoneDeroga` 21 met `expiresOn` erin, en **`ZoneDesiredTemp` 21**, bij een
ongewijzigde `ZoneComfortTemp` van 18,5.

**`expiresOn` staat in de LOKALE tijd van de ketel, niet in UTC.** Gemeten: een
einddatum van `19:00:00` werd om 20:11 lokaal (18:11 UTC) als verlopen gezien en
wiste de afwijking, terwijl 19:00 UTC toen nog 49 minuten weg was. Een `Z` erachter
wordt door de server afgekapt, niet omgerekend. De offset hoeft niet geraden te
worden: de plants-respons geeft `utcOft` in minuten (120 bij Michel, zomertijd
inbegrepen). Een einddatum in het verleden of `expiresOn: null` haalt de afwijking
er weer af.

**`prevValue` wordt niet gecontroleerd.** Gemeten op een actieve deroga van 21:
een set naar 22 met `prevValue: 0` (dus bewust verkeerd) komt gewoon aan,
`ZoneDesiredTemp` gaat naar 22. Het veld lijkt dus administratief, geen
optimistische vergrendeling. De app houdt `_lastData` toch gelijk met wat hij net
schreef, zodat een tweede zetje binnen de pollronde de juiste stand meestuurt.

**Standaard looptijd.** De officiele client gebruikt
`computeDefaultDerogaExpiresOn`: de klok van de ketel afgerond op 15 minuten, plus
3 uur. Dat is in v1.3.0 overgenomen als standaard, instelbaar per apparaat via
`deroga_hours` (1 tot 24 uur).

`python-ariston-api` kent `ZoneDeroga` wel als naam maar schrijft er nooit naartoe,
en de enige timeProgs-route daar is alleen-lezen. Vandaar dat het upstream niet
werkt.

**Upstream heeft hetzelfde, en wij lossen het nu beter op.**
`fustom/ariston-remotethermo-home-assistant-v3` toont `ZoneDesiredTemp` en
schrijft `ZoneComfortTemp`, exact dezelfde asymmetrie. Issue #238 (2023) vroeg
juist om die weergave, en die is overgenomen. Issue #472 "Changing temperature
does not work" (mei 2026) staat nog open met nul reacties. De deroga-met-expiresOn
hierboven is daar het antwoord op; dat is waard om terug te melden.

**De fix in v1.3.0.** `device.js` kijkt nu naar `ZoneMode` uit de laatste poll:
bij 3 schrijft hij `ZoneDeroga` met een `expiresOn`, anders ongewijzigd
`ZoneComfortTemp`. `setProperty` heeft daarvoor een optionele `extra`-parameter
gekregen. Na elke schrijfactie wordt binnen 10 seconden opnieuw gepolt, zodat de
tegel niet een hele pollronde een waarde toont die de cloud niet heeft
overgenomen. Getoetst met zes eenheidstoetsen op de echte `device.js` plus een
eindtoets die de echte code tegen de echte ketel laat schrijven.

**Ook gemeten.** De gateway geeft vlak na een schrijfactie regelmatig
`HTTP 500 ":-( Gateway error from <gw>"` op de eerstvolgende dataItems-get. Onze
client overleeft dat door na 5 seconden opnieuw te proberen. Upstream issue
#172 "Error 500 when updating state" gaat hier vermoedelijk over.

## Systeemstand (PlantMode) bij een warmtepomp met koeling (uitgelezen 28-11-2026)

ATAG One Zone met lucht/water-warmtepomp, `sys` 3, `hpmpSys` true, firmware
122.135.76G, een zone.

| item | opties |
|---|---|
| `PlantMode` (zone 0) | 0 Summer, 1 Winter, 2 Heating only, 3 Cooling, 5 OFF |
| `ZoneMode` (zone 1) | 0 OFF, 2 Manual, 3 Time program |
| `Holiday` (zone 0) | 0, 1 (los item, dus geen `PlantMode` 6) |

- `IsFlameOn` en `ChFlowTemp` komen niet terug, `IsHeatingPumpOn` wel.
- `distinctHeatCoolSetpoints` is true: `ZoneDesiredTemp` volgt de systeemstand.

Geschreven op 07-12-2026, met `ZoneMode` op 3 (Time program):

- 1 -> 0 -> 1 en 1 -> 3 -> 1 worden geaccepteerd en blijven staan na een herpoll.
  Stand 0 was ook zichtbaar in de ATAG-app.
- In stand 3 ging `ZoneDesiredTemp` van 19,5 naar 20, terug in stand 1 weer naar
  19,5. Dat kwam pas een halve minuut na het schrijven door.
- Stand 3 stond 38 seconden aan, dus echt koelen is niet gemeten. Een
  doeltemperatuur schrijven in stand 3 ook niet.

## Warm water en verbruik bij een warmtepomp (uitgelezen 13-12-2026)

Zelfde toestel als hierboven (ATAG One Zone met lucht/water-warmtepomp en een
voorraadvat).

Warm water, in de gewone `dataItems`-aanvraag die de app al doet:

| item | waarde | grenzen |
|---|---|---|
| `DhwStorageTemperature` | 50 °C, hele graden, alleen lezen | min -3277, max 3276 |
| `DhwTemp` | 50 °C | 35 tot 65, stap 1 |
| `DhwMode` | 2 Always active | 0 Disabled, 1 Time Based, 2 Always active |
| `DhwTimeProgComfortTemp` | 50 °C | 35 tot 65 |
| `DhwTimeProgEconomyTemp` | 35 °C | 35 tot 50 |

- De drie `Antilegionella*`-items geven geen fout maar komen ook niet terug.
- Een toestel zonder vatvoeler geeft bij `DhwStorageTemperature` zijn eigen
  maximum terug (afspraak uit de referentie-library, hier niet zelf gezien).

Menu-items, elke groep in een eigen aanvraag (`GET menuItems/{gw}?menuItems=...`):

| id | naam in de referentie-library | antwoord |
|---|---|---|
| 119 | SIGNAL_STRENGTH | 50 % |
| 124 | CH_RETURN_TEMP | komt niet terug |
| 127 | DHW_FLOW_RATE | komt niet terug |
| 337 | CH_BACKUP_RESISTANCE_1 | 0, opties OFF en ON |
| 340 | HP_MODE | 1, met twintig opties (0 is OFF); de cloud levert de tekst per code mee in `options` |
| 341 | HP_OUTSIDE_AIR_TEMP | 9 °C |
| 348 | HP_WATER_FLOW_TEMP | 27 °C |
| 349 | CH_FLOW_TEMP_SYSTEM | 32 °C |

- Een id dat het toestel niet kent valt stil uit het antwoord weg (124 naast
  119); de rest van de groep komt gewoon terug.
- `ChFlowSetpointTemp` (dataItems) gaf 30 °C. De app gebruikt 349 als
  aanvoertemperatuur en 340 als stand van de warmtepomp.

Verbruik: `GET remote/reports/{gw}/consSequencesApi8?usages=Ch,Dhw,Cooling`
geeft een lijst van `{ k, p, v }`. `k` is 1 verwarmen, 2 warm water, 3 koelen;
24 en 25 zijn op dit toestel exacte kopieen van 1 en 2. De perioden, zoals
gemeten (de referentie-library noemt ze zelf een gok):

| `p` | waarden | inhoud |
|---|---|---|
| 1 | 24 | vakken van twee uur op even uren in de lokale tijd van het toestel; het laatste is het laatst afgeronde vak (om 20:07 gelezen: 18-20 uur) |
| 2 | 7 | hele dagen, de laatste is gisteren |
| 3 | 42 op 13 december | hele dagen vanaf de 1e van de vorige maand, de laatste is gisteren |
| 4 | 23 | hele maanden vanaf januari van vorig jaar tot en met vorige maand |

- Er staan geen tijdstempels in het antwoord. De uitlijning van `p` 1 is
  vastgesteld door de vakken naast een eigen meting van de warmtepomp op de
  slimme meter te leggen: correlatie 0,93 bij "laatste vak eindigt om 20:00",
  0,59 en 0,72 een uur eerder of later.
- De twaalf vakken van gisteren tellen op tot de dagwaarde van gisteren, op
  0,003 kWh na (afronding). `lib/energy.js` gebruikt precies dat als toets
  voordat er een dag wordt bijgeteld.
- Het is stroom, geen warmte: over 42 dagen 606 kWh volgens de cloud tegen
  660 kWh uit de eigen meting op de slimme meter, per dag vrijwel gelijk op
  (correlatie 0,997).
- `GET remote/reports/{gw}/energyAccount` gaf `{ "LastMonth": [] }`.

Geschreven op 14-12-2026, met `DhwMode` op 2 (Always active):

- `DhwTemp` 50 -> 51 -> 50 wordt geaccepteerd en blijft staan, ook na een
  herpoll en na een herstart van de app. De vattemperatuur was 45 °C en de
  warmtepomp sloeg er niet op aan: tussen gewenst en gemeten zit dus een
  marge van meer dan een paar graden.
- `DhwTimeProgComfortTemp` 50 -> 51 -> 50 wordt geaccepteerd, en `DhwTemp`
  ging bij de herpoll mee naar 51 en weer naar 50. In Always active zijn
  het dus twee namen voor dezelfde instelling.
- `DhwTimeProgEconomyTemp` 35 -> 36 -> 35 wordt geaccepteerd; `DhwTemp`
  bleef 50.
- `DhwMode` 2 -> 1 -> 2 wordt geaccepteerd en blijft staan na een herpoll.
  In stand 1 (Time Based), om 12:04 op een maandag, bleef `DhwTemp` 50.
  De stand stond anderhalve minuut aan, dus of het toestel in de eco-uren
  de eco-temperatuur volgt is niet gezien.
- Niet getest: of `DhwTemp` in de eco-uren van Time Based verandert, en of
  een vak van het verbruik na zijn eerste verschijnen nog wordt bijgesteld.

## Rate limits

Niet expliciet tegen een limiet aangelopen bij de handvol requests in deze
spike (login, plants, features, dataItems, menuItems, kort na elkaar). Geen
harde cijfers bekend; de Homey-app moet 429 gewoon netjes afvangen met
backoff, niet automatisch retryen op vaste intervallen.

## Bestaande oplossingen: kan iets als basis dienen?

Op verzoek van de hoofdsessie drie bestaande projecten bekeken voordat de
Homey-app verder gebouwd werd. Broncode gelezen (npm pack / git clone naar
de scratchpad), niet zomaar overgenomen.

### npm: `ariston-remotethermo-client` (0.0.4)

**Niet geschikt als basis.** Gebruikt de OUDE website-achtige interface
(`/Account/Login` met form-post en cookie-jar, `/Menu/User/Refresh/`,
`/PlantDashboard/GetPlantData/`), niet de moderne `/api/v2/` REST-API die
deze spike gebruikt. Dependencies `request` en `requestretry`: `request` is
sinds 2020 officieel deprecated door npm zelf (bekend, niet meer
onderhouden, wordt afgeraden voor nieuwe projecten). GitHub-repo
(`komw/ariston-remotethermo-client`): laatste commit oktober 2019, 27
sterren/4 forks maar duidelijk stilgevallen. MIT-licentie. Conclusie: te
oud, verkeerde API, onderhouden dependency-risico.

### npm: `homebridge-ariston-galevo` (1.0.1)

Gebruikt wél dezelfde moderne `/api/v2/`-endpoints als deze spike:
`accounts/login`, `remote/plants`, `remote/plants/{gw}/features`,
`remote/dataItems/{gw}/get` en `/set`, zelfde headers (`ar.authToken`,
User-Agent `RestSharp/106.11.7.0`), zelfde 405-herauthenticatie-patroon.
Dat bevestigt onafhankelijk dat de endpoints in `lib/ariston_client.py`
klopten. Axios (goed onderhouden), ISC-licentie (vrij te gebruiken),
gepubliceerd voor Homebridge (niet voor Homey). **Beperking**: modelleert
géén kamerthermostaat/zone. Hij leest alleen `PlantMode`, `IsFlameOn`,
`DhwTemp`, `DhwStorageTemperature`, `ChFlowSetpointTemp`,
`HeatingFlowTemp` (zone 1, maar als CV-aanvoertemperatuur, niet als
kamertemperatuur) en `OutsideTemp` — dus geen `ZoneMeasuredTemp`,
`ZoneComfortTemp` of `ZoneMode`. Voor Michels situatie (kamerthermostaat is
juist het hoofddoel) is dit onvoldoende. **Belangrijk**: de GitHub-repo
(`M1hai/homebridge-ariston-galevo`) staat sinds kort op **archived**, 0
sterren. Geen actief onderhouden project. Conclusie: nuttig als
onafhankelijke bevestiging van de endpoints, niet bruikbaar als
dependency of te forken basis (archived, geen kamerthermostaat-steun).

### Homey-referentie: `AlwinTS/info.terstege.atagone` (ATAG One 2.0)

Gecloned naar de scratchpad, alleen gelezen voor structuur/patronen, geen
code overgenomen (GPL-3.0-licentie, dus copy-paste zou die licentie met
zich meebrengen). Zijn transport is LAN (rechtstreeks naar het ATAG
One-apparaat op het lokale netwerk), niet bruikbaar voor onze cloud-API.
Wel bruikbare bevestigingen voor de Homey-kant:
- Multi-instance capabilities zoals `measure_temperature.outdoor` die ik al
  gebruikte, zijn een erkend patroon: hij gebruikt zelf `alarm_generic.boiler`
  (dezelfde dot-suffix-truc) met een title-override in `capabilitiesOptions`.
- Een custom pair-view kan gevolgd worden door het ingebouwde
  `list_devices`-template via `"navigation": {"next": "add_devices"}` in
  driver.compose.json, in plaats van zelf een lijst-view te bouwen. Nuttig
  om te weten, maar de app hier gebruikt bewust een eigen
  `list_devices.html` (was al gebouwd en getest vóór dit onderzoek).
- Repo is actief (laatste push februari 2026), maar klein (0 sterren, 2
  forks). Community-omvang dus beperkt, geen reden om eraan te twijfelen
  als technische referentie voor SDK-patronen.

**Conclusie voor de hoofdsessie**: geen van de drie is bruikbaar als
directe basis of dependency. `lib/ariston_client.py` (eigen code, getest
tegen de echte cloud) blijft de aangewezen route. `homebridge-ariston-galevo`
bevestigt onafhankelijk dat de gekozen endpoints kloppen.

## Ariston NET vs. ATAG Zone: zelfde account, zelfde data

Michel bevestigde dat zijn thermostaat een **ATAG One Zone** is (Ariston en
ATAG zijn beide merken van dezelfde Ariston Group, en delen kennelijk
hetzelfde remotethermo-cloudplatform). Getest met exact dezelfde
inloggegevens tegen twee portals:

- `https://www.ariston-net.remotethermo.com/api/v2/`
- `https://www.atagzone.remotethermo.com/api/v2/`

Resultaat: **beide portals loggen in op hetzelfde account en geven
byte-voor-byte identieke plants- en features-responses terug**, en
dezelfde 23 dataItems met dezelfde id's/zones. De enkele waarden die
verschilden tussen de twee test-runs (`ChFlowTemp` 64→63°C,
`HeatingCircuitPressure` 1,6→1,0 bar, `IsFlameOn` aan→uit) zijn gewone
live-drift tussen de twee achtereenvolgende API-calls (paar seconden
ertussen, de ketel schakelde in die tijd de brander uit), geen verschil
in datamodel.

**Conclusie**: voor Michels account maakt het functioneel niets uit welke
portal de app gebruikt, het is dezelfde backend achter een andere
merknaam/domeinnaam. De praktische keuze welke portal-URL de app gebruikt
is dus puur een branding-vraag, geen technisch verschil in wat je kunt
uitlezen. De app laat het merk daarom kiesbaar tijdens het koppelen (met
Ariston NET als eerste optie in de lijst, ATAG Zone als voorgeselecteerde
standaardwaarde omdat dat is wat Michels eigen ketel gebruikt).

## Node-port: Python-runtime crasht op de macOS Self-Hosted Server

De Python-versie (zie `python-legacy/`) valideerde prima op publish-niveau
en installeerde op de Self-Hosted Server, maar crashte daar bij het
opstarten in Homey's core: `Error: uv_pipe_chmod EINVAL at
AppLocal.createUnixDomainSocket`, reproduceerbaar na een herstart. Oorzaak:
de Python-runtime communiceert met de core via een Unix-domain-socket, en
de app-map van de macOS-SHS staat op een virtiofs-share tussen macOS en de
Homey-VM, waar zulke sockets niet werken. Node-apps op dezelfde SHS
(Bambu, Solcast, HomeyLink) draaiden wel gewoon. Daarom is de app herbouwd
als JavaScript SDK 3-app (`app.js`, `api.js`, `lib/aristonClient.js`,
`drivers/thermostat/*.js`) met Node's ingebouwde `fetch`, geen zware
dependencies. Alle endpoints, headers, de HybridMode/Buffer-valkuil en de
merken-aanpak hierboven zijn ongewijzigd overgenomen. De Node-versie van
`lib/aristonClient.js` is opnieuw end-to-end getest tegen de echte cloud
(login, plants, features, dataItems, menuItems), zelfde resultaten als de
Python-versie hierboven. `homey app validate --level publish` slaagt
zonder Docker nodig te hebben (dat was exact het probleem bij de
Python-versie: Docker was alleen nodig om Python-dependencies te
compileren).

## Chaffoteaux en ELCO: portal-domeinen gevonden, niet getest

Op verzoek van de hoofdsessie zijn Chaffoteaux en ELCO toegevoegd als
kiesbare merken naast Ariston NET en ATAG Zone. Via onderzoek (GitHub-
issues, Home Assistant-community, een AppDaemon-project) zijn de
vermoedelijke portal-domeinen gevonden:
- Chaffoteaux: `https://www.chaffolink.remotethermo.com/`
- ELCO: `https://www.remocon-net.remotethermo.com/`

Beide domeinen bestaan en vertonen exact hetzelfde gedrag als de bevestigd
werkende Ariston NET/ATAG Zone-hosts (redirect van `/` naar
`/R2/Account/Login`, en een POST naar `/api/v2/accounts/login` met
verzonnen inloggegevens geeft HTTP 404, wat ik heb geverifieerd dat ook de
foutcode is die Ariston NET/ATAG Zone geven bij foute inloggegevens, niet
bij een niet-bestaand endpoint: met Michels echte inloggegevens gaf
diezelfde aanroep gewoon HTTP 200). Dat is een sterke aanwijzing dat beide
op hetzelfde `/api/v2/`-platform draaien, maar het is **niet bevestigd met
een echt account**: niemand in dit project heeft een Chaffoteaux- of
ELCO-installatie om mee in te loggen. Voor ELCO is er bovendien een oudere,
losstaande "Remocon-Net"-automatisering gevonden (`nechry/remocon2mqtt`)
die een heel ander, ouder API-pad gebruikt (`/R2/Account/Login` met
form-post en cookies, niet `/api/v2/`) — mogelijk voor een ouder
ELCO-productlijn op dezelfde domeinnaam. Als een Chaffoteaux- of
ELCO-gebruiker zich meldt en het inloggen faalt onverwacht, is dit de
eerste plek om te kijken.

## App Store: naam, icoon en assets

**Naam en id**: app heet nu "ATAG Zone" (nl/en), app-id
`com.michelhelsdingen.atag-zone`, versie 1.0.0. Ariston NET, Chaffoteaux en
ELCO blijven kiesbaar tijdens het koppelen en staan genoemd in de
beschrijving en tags, ATAG Zone is en blijft de standaardkeuze. Dit was
nog niet gepubliceerd, dus de app-id-wijziging kon zonder problemen.

**Icoon: geen ATAG-merklogo, wel ATAG-achtige kleuren.** Homey's eigen
App Store-richtlijnen (`apps.developer.homey.app/app-store/guidelines`)
zeggen letterlijk: "If your app supports a specific brand, use the
company's brand icon" en "use the brand name for your app" — dat pleit op
het eerste gezicht vóór het gebruik van het echte ATAG-logo. Maar die
richtlijn gaat over hoe Homey's eigen store-presentatie eruit hoort te
zien, niet over auteursrecht/merkenrecht: het geeft geen toestemming van
ATAG/Ariston Group zelf om hun geregistreerde merklogo te gebruiken in een
niet-officiële, community-gebouwde app. Zonder bevestigde toestemming van
het merk is dat een reëel risico (denial/takedown van de store-listing,
in het ergste geval een juridische klacht), voor een risico dat volledig
te vermijden is. Daarom gekozen voor de andere optie die in de opdracht
zelf al genoemd stond: een eigen ontwerp dat meteen als thermostaat/cv
herkenbaar is, in ATAG-achtige kleuren (blauw #0072BC, oranje #F26522)
maar zonder het echte logo te kopiëren. Ontwerp: een ronde thermostaat-
schijf (ring) met een kleine wijzer-inkeping bovenaan, met een vlam
gecentreerd erin. Werkt herkenbaar op elk formaat, geen tekst.

**Technische eisen gevolgd**: transparante achtergrond, volledig
960x960-canvas, vector-gebaseerd (geen gevulde illustratie/gradient/
achtergrondkleur), driver-icoon is een apart bestand (niet hetzelfde
bestand hergebruikt als app-icoon, wel dezelfde visuele stijl). Bron:
dezelfde guidelines-pagina hierboven.

**Assets herhaalbaar gegenereerd**: `scripts/generate-assets.sh` (bash +
ImageMagick, `brew install imagemagick`) rendert `assets/icon.svg` en
`drivers/thermostat/assets/icon.svg` naar alle vereiste PNG-formaten
(app: 250x175/500x350/1000x700, driver: 75x75/500x500/1000x1000), met
behoud van transparantie. Opnieuw draaien na een icoon-wijziging:
`bash scripts/generate-assets.sh`.

**Support-link**: `support` in app.json staat voorlopig op
`https://community.homey.app` (placeholder, geen eigen forum-topic of
mailadres verzonnen). Michel: dit wil je waarschijnlijk vervangen door een
eigen GitHub-issues-link (staat al goed, zie `bugs.url`) of een concreet
Homey Community-forumtopic zodra dat bestaat.
