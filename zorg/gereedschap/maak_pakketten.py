"""Zet met de hand verzamelde pakketten om naar pakketten_handmatig.json en controleert ze opnieuw bij de bron.

Elke premie en elke dekkingsregel heeft een letterlijk citaat. Staat het citaat niet op de pagina of niet in het
document, dan valt de regel weg en meldt de kaart die zorg als onbekend. Gebruik:
  python maak_pakketten.py <jaren/2027.json> <uitvoer.json> <invoer.json>...
Vereist pypdf.
"""
import collections
import datetime
import html
import io
import json
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from pypdf import PdfReader

VID = {"FBTO": "fbto", "Interpolis": "interpolis", "De christelijke zorgverzekeraar": "dcz", "ZieZo": "ziezo", "a.s.r.": "asr",
       "Ik kies zelf van a.s.r.": "ik-kies-zelf", "ONVZ": "onvz", "CZ": "cz", "CZdirect": "czdirect", "Just": "just", "Nationale-Nederlanden": "nn",
       "OHRA": "ohra", "DSW": "dsw", "Stad Holland": "stad-holland", "Zorg en Zekerheid": "zorg-en-zekerheid", "VGZ": "vgz", "Univé": "unive",
       "UnitedConsumers": "unitedconsumers", "Menzis": "menzis", "De Friesland": "de-friesland"}
CAT = {"kronen_bruggen_implantaten": "tand_kronen_bruggen", "gezondheidsbudget": None, "lenzen": "bril_lenzen"}
NOOT = {"onvz": "Brutopremie uit de premietabel; op de site kan een lager bedrag staan",
        "unitedconsumers": "Premie is inclusief de standaardkorting van UnitedConsumers"}
GROEP = [(r"^VGZ (Werkt|Zorgt)\b", "Alleen via een collectief van de werkgever"), (r"^VGZ (Tand )?(Primair|Royaal|Optimaal|Excellent)$", "VGZ Vooruit & Kennis, alleen via collectief"),
         (r"JongerenVerzorgd", "Bedoeld voor 18 tot en met 30 jaar"), (r"Student|Jongeren AV", "Alleen voor studenten of jongeren"), (r"Frieso", "Alleen via de gemeente")]
norm = lambda t: re.sub(r"[\W_]+", "", t.lower())


def lees(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "zorg-dienst/2.0"}), timeout=60) as r:
            b = r.read()
    except (OSError, ValueError) as e:
        return None, str(e)[:80]
    if b[:5] == b"%PDF-":
        return norm(" ".join(p.extract_text() or "" for p in PdfReader(io.BytesIO(b)).pages)), None
    ruw = b.decode("utf-8", "replace")
    zicht = html.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"(?s)<(script|style).*?</\1>", " ", ruw)))
    return norm(zicht) + "\n" + norm(html.unescape(ruw)), None


def staat_er(citaat, tekst):
    """Weglatingen [...] mogen, maar elk deel moet er letterlijk staan."""
    delen = [norm(d) for d in re.split(r"\[\.\.\.\]|\[…\]|…", citaat or "") if norm(d)]
    return bool(delen) and all(d in tekst for d in delen)


def prijs_in(citaat, euro):
    s = f"{euro:.2f}".replace(".", ",")
    heel = [rf"{int(euro)}(?![\d,.]\d)", rf"{int(euro)},-"] if euro == int(euro) else []
    return any(re.search(rf"(?<![\d,.]){p}", citaat) for p in [re.escape(s), re.escape(s.replace(",", ".")), *heel])


def main(basisbestand, uit, *invoer):
    basis = json.load(open(basisbestand, encoding="utf-8"))["basis"]
    merken = [v for f in invoer for v in json.load(open(f, encoding="utf-8"))["verzekeraars"] if v["pakketten"]]
    urls = {u for v in merken for p in v["pakketten"] for u in [p.get("premie_url"), *(d.get("url") for d in p["dekking"])] if u}
    with ThreadPoolExecutor(4) as ex:
        tekst = dict(zip(urls, ex.map(lees, urls)))
    for u, (_, f) in tekst.items():
        if f:
            print("NIET LEESBAAR", u, f)
    klaar, tel, ids = [], collections.Counter(), set()
    for v in merken:
        vid = VID[v["verzekeraar"]]
        eigen = [b for b in basis if b["vid"] == vid]
        for p in v["pakketten"]:
            euro, cit = p["premie_euro_per_maand"], p.get("premie_citaat") or ""
            if euro is None:
                tel["geen premie"] += 1
                continue
            if not (prijs_in(cit, euro) and staat_er(cit, tekst[p["premie_url"]][0] or "")):
                tel["premie afgekeurd"] += 1
                print("PREMIE AFGEKEURD", v["verzekeraar"], p["naam"], euro, "|", cit[:120])
                continue
            tel["premie goed"] += 1
            dicht = p.get("nieuw_af_te_sluiten") is False
            bij, let = None, [NOOT[vid]] if vid in NOOT else []
            if p.get("bij_basispolissen"):
                kaal = lambda n: re.sub(r"^(nn|uc)|polis|verzekering$", "", norm(n).replace(norm(v["verzekeraar"]), ""))
                iedere = len(eigen) == 1 or any(n.startswith("alle ") for n in p["bij_basispolissen"])
                bij = [b["id"] for b in eigen] if iedere else [b["id"] for b in eigen if any(kaal(b["naam"]) == kaal(n) for n in p["bij_basispolissen"])]
                if len(bij) < len(p["bij_basispolissen"]) and not iedere:
                    let.append("Hoort volgens de bron bij: " + ", ".join(p["bij_basispolissen"]))
                    print('GEEN BASISPOLIS GEVONDEN', p['naam'], p['bij_basispolissen'])
                    dicht = not bij
            dek, niet = [], []
            for d in p["dekking"]:
                c = CAT.get(d["categorie"], d["categorie"])
                if not staat_er(d.get("citaat"), tekst.get(d.get("url"), ("", 0))[0] or ""):
                    tel["dekking afgekeurd"] += 1
                    continue
                tel["dekking goed"] += 1
                if not c:
                    continue
                if d.get("gedekt") is False:
                    niet.append(c)
                    continue
                per = d.get("periode") or "kalenderjaar"
                dek.append({"c": c, "n": d["max_aantal"], "max": None if d["max_euro"] is None else round(d["max_euro"] * 100), "pct": d["percentage"],
                            "keer": None if d["max_euro_per_keer"] is None else round(d["max_euro_per_keer"] * 100),
                            "per": "per_gebeurtenis" if per == "per ongeval" else per, "met": [CAT.get(m, m) for m in d.get("gedeeld_met") or [] if CAT.get(m, m)],
                            "stapel": False, "t": " ".join((d.get("toelichting") or d["citaat"]).split())[:200]})
            groep = next((t for r, t in GROEP if re.search(r, p["naam"])), None)
            sleutel = f"2027-hand-{vid}-" + re.sub(r"[^a-z0-9]+", "-", p["naam"].lower().replace("€", "")).strip("-")
            while sleutel in ids:
                print("DUBBELE NAAM", sleutel, euro)
                sleutel += "-b"
            ids.add(sleutel)
            if p.get("premie_toelichting") and not p["premie_toelichting"].startswith("Citaat is de prijsrij"):
                let.append(p["premie_toelichting"])
            elif "Prijs inclusief" in (p.get("premie_toelichting") or ""):
                let.append(p["premie_toelichting"][p["premie_toelichting"].index("Prijs inclusief"):])
            if p["naam"].startswith("Module"):
                let.append("Losse modules zijn te stapelen; de vergelijking rekent met hoogstens één module naast één tandpakket")
            if p["naam"] == "CZ 50+":
                let.append("Op de gelezen pagina's staat geen leeftijdsgrens; vraag dit na bij CZ")
            if vid == "dsw" and any(x["c"] == "tand_behandeling" and x["max"] in (25000, 35000) for x in dek):
                let.append("Het tandartsmaximum geldt voor vullingen; DSW kent per soort behandeling een eigen maximum")
            if (p.get("leeftijd_afhankelijk") or "") and re.search(r"€", p["leeftijd_afhankelijk"]):
                let.append(p["leeftijd_afhankelijk"])
            klaar.append({"id": sleutel, "naam": p["naam"], "vid": vid, "label": eigen[0]["label"], "soort": p["soort"], "cent": round(euro * 100),
                          "kind": 0 if p.get("kind_gratis") else None, "accept": "onbekend", "wacht": None, "url": p["premie_url"], "bij": bij, "bron": [], "dek": dek,
                          "niet": sorted(set(niet) - {x["c"] for x in dek}), "deels": True, "groep": groep, "dicht": dicht,
                          "let": let, "citaat": " ".join(cit.split())[:160], "peil": datetime.date.today().isoformat(),
                          "doc": sorted({d["url"] for d in p["dekking"] if d.get("url")})[:3]})
    json.dump({"2027": klaar}, open(uit, "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    print(dict(tel), "merken", len({k["vid"] for k in klaar}))


if __name__ == "__main__":
    main(*sys.argv[1:])
