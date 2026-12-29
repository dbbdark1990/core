# Zorgagent voor de AI-supervisor

De zorgagent draait in de AI-supervisor, net als alle andere agents. Zo krijgt hij vanzelf dezelfde pagina's (console, adviezen, audit,
analyse, kosten, logboek, beheer), dezelfde standen en dezelfde kostengrens. De zorg-dienst roept zelf geen AI aan en heeft geen sleutel nodig.

## Aansluiten

1. `zorg/dienst/data/uitvoer/zorg.json` alleen-lezen beschikbaar maken als `data/zorg.json` in de container van de supervisor.
   Koppel de map, niet het losse bestand: het bestand wordt bij elke ronde vervangen.
2. `agent/zorg.py` overnemen als `src/agent/zorg.py` en aanroepen in `verzamelaar.py`, met bron `zorg`.
3. `agent/zorg_prompt.md` als basis voor `prompts/agents/zorg.md`, `prompts/specialists/zorg.md` en `prompts/<nr>_zorg.md`.
4. In `config/agents.yaml` (voorstel, zelfde velden als de cryptoagent):

```yaml
zorg:
  naam: Zorg
  icoon: mdi:hospital-box-outline
  kleur: "#199e70"
  bronnen: [zorg]
  mcp: [bronnen, stand, adviezen, audits, kosten, logboek, instellingen]
  groepen: []
  onderwerpen: [zorg]
  audits: [audit_zorg]
```

5. De overige plekken waar een agent geteld of genoemd wordt: analyse.yaml, audit.yaml, voorbeelden.yaml, status.yaml, onderwerpen.py,
   agents.py, bouwers.py, centrum.py, status.py, main.py, zet_sleutels.py, zet_mqtt.py, accesscontrollist, bouw_uilive.py,
   ai_overzicht_kaart.js en de tests die agents tellen.

Standaardstand: Schaduw. De bestaande grenzen voor kosten blijven zoals ze zijn. De tab AI-agent op de zorgpagina leest `sensor.ai_zorg_stand` en
`sensor.ai_zorg_wil` en meldt eerlijk dat de agent er niet is zolang die ontbreken.

## zorg.json

Bedragen in centen, tijden met tijdzone. Aangevinkte zorg staat er niet in. `vastgezet` bevat de jaartotalen van het huishouden;
dat is het enige persoonlijke deel. `voorbeeld_zorg.json` heeft dezelfde vorm met verzonnen, herkenbare voorbeeldwaarden.

| Veld | Betekenis |
|---|---|
| versie | 1; bij een andere waarde niet lezen |
| tijd | wanneer het bestand is geschreven |
| bron | adres van de MCP-bron |
| opgehaald | laatste geslaagde controle bij de bron, of null |
| fout | laatste fout, of null |
| jaren.<jaar> | dataset, opgehaald, live, wet (er, gvs, deadline), aantallen, zonder_pakketten, laagste_basis (5), controle, verschillen |
| vastgezet.<jaar> | begroot, werkelijk, polisId, pakketIds, voorwaarden_bewaard |
| wijzigingen | laatste 50: id, van, naar, datum, dekking_gewijzigd |
