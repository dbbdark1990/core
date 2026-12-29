# Installeren op de NAS

Niet aanraken: `/home/claude/ai-supervisor`, bestaande Node-RED-tabbladen. Home Assistant en Node-RED hoeven niet te herstarten.

## 1. Dienst

1. Kopieer `zorg/dienst` naar `/home/claude/zorg` en `.env.voorbeeld` naar `.env`.
2. Maak op de broker een eigen gebruiker. Rechten: lezen en schrijven op `zorg/#`, schrijven op de drie onderwerpen
   `homeassistant/sensor/zorg_data/config`, `zorg_jaren/config` en `zorg_antwoord/config`.
   Home Assistant moet `zorg/#` kunnen lezen en `zorg/opdracht` kunnen schrijven.
3. Vul in `.env` de gebruiker en het wachtwoord in, en in `ZORG_HOSTS` het adres van de NAS met `:*`.
4. `mkdir -p data && chown 1000:1000 data && docker compose up -d --build`
5. Controleer: `docker logs zorg-dienst` toont `opgehaald: [...] fout=None`, `curl http://127.0.0.1:8791/api/overzicht` geeft gegevens.
   De eerste ronde duurt ongeveer twee minuten.

Eigen kortingen en ziekenhuiscontracten horen in `data/extra_bronnen.json`. Dat bestand hoort niet in Git.

## 2. Pagina in ui-live

1. `backup.js` draaien.
2. `ui_live/ui-zorg.js` naar `ui_live/www/`, `ui_live/zorg.json` naar `ui_live/views/<groep>.json` en een menuregel in `bouw_nova.js`:
   naam Zorgverzekering, pad `zorg`, icoon `mdi:hospital-box-outline`.
3. `node ui_live/tools/bouw_dashboard.js && node ui_live/tools/bouw_nova.js`
4. `uitrol_nova.js --droog` en lees het verschil: alleen de zorgpagina mag erbij komen. De AI-pagina's vooraf opnieuw live inlezen, want de uitrol vervangt alles.
5. Uitrollen, UITROLLOG bijwerken en op pc en telefoon bekijken.

## 3. Zorgagent

Zie [AI-AGENT.md](AI-AGENT.md).

## Terugdraaien

Pagina: back-up van stap 2.1 terugzetten. Dienst: `docker compose down` in `/home/claude/zorg`; de historie blijft in `data/`.
Sensoren: leeg bewaard bericht sturen naar de drie `homeassistant/sensor/zorg_*/config`-onderwerpen.
