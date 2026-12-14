# ATAG Zone for Homey

Read out your ATAG Zone (or Ariston NET) connected combi boiler and room
thermostat on Homey: room temperature, target temperature, outdoor
temperature, water pressure and burner status. Ariston NET, ATAG Zone,
Chaffoteaux and ELCO all run on the same remotethermo cloud platform, so
one app supports all four brands.

## Features

- Room temperature, target temperature, outdoor temperature, water
  pressure and burner (on/off) as Homey capabilities.
- Pairing with your existing brand app login (email and password), then
  pick your installation from the list.
- Choose your brand during pairing: **ATAG Zone** (default), Ariston NET,
  Chaffoteaux or ELCO. Chaffoteaux and ELCO use the same cloud platform
  but have not been tested against a real account.
- Polling every 3 minutes (configurable in the device settings).
- System mode of the whole installation (summer, winter, heating only,
  cooling, off). Only the modes your installation offers are shown, so
  cooling appears on a heat pump that supports it.
- Hot water: the temperature in the tank, the target temperature, the
  hot water mode (off, time program, always on) and the comfort and
  economy temperatures of the time program, for installations that
  report them.
- Heat pumps: the flow temperature and what the heat pump is doing right
  now, refreshed every 15 minutes.
- Electricity use of a heat pump with metering, as kWh counters for
  heating, hot water and cooling plus their total. Not for gas boilers
  and hybrids: their figures are gas or a mix, not electricity.
- Flow cards: water pressure below X, system mode is X, hot water mode
  is X and hot water temperature below X (conditions), burner
  started/stopped, hot water temperature changed and heat pump state
  changed (triggers), set the system mode, the hot water mode, the hot
  water temperature and the time program temperatures (actions).
- Automatic re-authentication when the session expires, and the device is
  marked unavailable (and recovers automatically) when the cloud can't be
  reached.

## Writing to the boiler

By default this app only reads your installation. It never changes
anything on your boiler. If you want to control the target temperature,
the thermostat mode, the system mode or the hot water settings from
Homey, enable "Allow writing to the boiler" in the app settings first.
Until you do, changing the target temperature or mode tile in Homey will
show an error instead of silently doing nothing.

## Which brands are supported?

- **ATAG Zone** and **Ariston NET** are confirmed working: same cloud
  account, byte-identical data through both portals.
- **Chaffoteaux** and **ELCO** are selectable in the pairing screen with
  their known cloud portal, but nobody involved in building this app has
  an account with either brand, so they are untested. If pairing fails
  for you on one of these brands, please open an issue.

## Privacy

Your login credentials are stored only in the paired device (Homey's
local device storage), never sent anywhere except the brand's own cloud
API to authenticate you.

---

# ATAG Zone voor Homey

Lees je ATAG Zone (of Ariston NET) cv-ketel en kamerthermostaat uit op
Homey: kamertemperatuur, doeltemperatuur, buitentemperatuur, waterdruk en
brander-status. Ariston NET, ATAG Zone, Chaffoteaux en ELCO draaien op
hetzelfde remotethermo-cloudplatform, dus een app ondersteunt alle vier de
merken.

## Functies

- Kamertemperatuur, doeltemperatuur, buitentemperatuur, waterdruk en
  brander (aan/uit) als Homey-capabilities.
- Koppelen met je bestaande merk-app-inlog (e-mail en wachtwoord),
  daarna kies je je installatie uit een lijst.
- Kies je merk tijdens het koppelen: **ATAG Zone** (standaard), Ariston
  NET, Chaffoteaux of ELCO. Chaffoteaux en ELCO gebruiken hetzelfde
  cloudplatform maar zijn niet getest tegen een echt account.
- Ververst elke 3 minuten (instelbaar in de apparaatinstellingen).
- Systeemstand van de hele installatie (zomer, winter, alleen verwarmen,
  koelen, uit). Je ziet alleen de standen die je installatie aanbiedt, dus
  koelen verschijnt bij een warmtepomp die dat kan.
- Warm water: de temperatuur in het vat, de gewenste temperatuur, de
  warmwatermodus (uit, tijdprogramma, altijd aan) en de comfort- en
  eco-temperatuur van het tijdprogramma, bij installaties die ze
  doorgeven.
- Warmtepompen: de aanvoertemperatuur en wat de warmtepomp op dit moment
  doet, elk kwartier ververst.
- Stroomverbruik van een warmtepomp met meting, als kWh-tellers voor
  verwarmen, warm water en koelen plus het totaal. Niet voor gasketels en
  hybrides: daar zijn de cijfers gas of een mengsel, geen stroom.
- Flow-kaarten: waterdruk lager dan X, systeemstand is X, warmwatermodus
  is X en temperatuur warm water lager dan X (condities), brander
  gestart/gestopt, temperatuur warm water veranderd en stand warmtepomp
  veranderd (triggers), zet de systeemstand, de warmwatermodus, de
  temperatuur van het warme water en de temperaturen van het
  tijdprogramma (acties).
- Herauthenticatie als de sessie verloopt, en het apparaat wordt
  unavailable (en herstelt vanzelf) als de cloud niet bereikbaar is.

## Schrijven naar de ketel

Standaard leest deze app alleen je installatie uit. Er verandert nooit
iets aan je ketel. Wil je de doeltemperatuur, de thermostaatmodus, de
systeemstand of de instellingen van het warme water vanuit Homey kunnen
bedienen, zet dan eerst "Schrijven naar de ketel toestaan" aan in de
app-instellingen. Tot die tijd geeft het wijzigen van de
doeltemperatuur- of modus-tegel in Homey een foutmelding in plaats van
stilletjes niets te doen.

## Welke merken worden ondersteund?

- **ATAG Zone** en **Ariston NET** zijn bevestigd werkend: zelfde
  cloud-account, byte-identieke data via beide portals.
- **Chaffoteaux** en **ELCO** zijn kiesbaar in het koppelscherm met hun
  bekende cloudportaal, maar niemand die aan deze app heeft gebouwd heeft
  een account bij een van beide merken, dus ze zijn ongetest. Lukt
  koppelen niet bij een van deze merken, meld dat dan als issue.

## Privacy

Je inloggegevens worden alleen bewaard in het gekoppelde apparaat
(Homey's lokale apparaat-opslag), en nergens anders naartoe gestuurd dan
naar de eigen cloud-API van het merk om je in te loggen.
