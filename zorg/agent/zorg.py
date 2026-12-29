"""Leest data/zorg.json, geschreven door de zorg-dienst. Alleen lezen, streng gecontroleerd; bij twijfel geen gegevens."""
from datetime import UTC, datetime, timedelta
from pathlib import Path

from pydantic import AwareDatetime, BaseModel, ConfigDict, HttpUrl

MAX_OUD = timedelta(hours=13)      # de dienst controleert de bron elke 6 uur


class _Basis(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Wet(_Basis):
    status: str | None = None
    er: int | None = None
    gvs: int | None = None
    deadline: str | None = None
    url: HttpUrl | None = None
    datum: str | None = None


class Polis(_Basis):
    id: str
    naam: str
    cent: int | None
    url: HttpUrl | None = None


class Jaar(_Basis):
    dataset: str | None
    opgehaald: AwareDatetime
    live: bool
    wet: Wet
    basispolissen: int
    pakketten: int
    zonder_pakketten: list[str]
    laagste_basis: list[Polis]
    controle: dict[str, int] | None
    verschillen: list[str]


class Vast(_Basis):
    begroot: dict[str, int | None] | None
    werkelijk: dict[str, int | None] | None
    polisId: str | None
    pakketIds: list[str] | None
    voorwaarden_bewaard: int


class Wijziging(_Basis):
    id: str
    van: int | None
    naar: int | None
    datum: str
    dekking_gewijzigd: bool


class Zorg(_Basis):
    versie: int
    tijd: AwareDatetime
    bron: HttpUrl
    opgehaald: AwareDatetime | None
    fout: str | None
    jaren: dict[str, Jaar]
    vastgezet: dict[str, Vast]
    wijzigingen: list[Wijziging]


def lees(pad: Path, nu: datetime | None = None) -> tuple[Zorg | None, str | None]:
    """Geeft (gegevens, None) of (gegevens of None, reden waarom ze niet vers of niet bruikbaar zijn)."""
    try:
        z = Zorg.model_validate_json(pad.read_bytes())
    except OSError:
        return None, "Zorggegevens: ONBEKEND, het bestand is er niet"
    except ValueError as e:
        return None, f"Zorggegevens: ONBEKEND, het bestand klopt niet ({type(e).__name__})"
    if z.versie != 1:
        return None, f"Zorggegevens: ONBEKEND, versie {z.versie} is niet bekend"
    if z.opgehaald is None or (nu or datetime.now(UTC)) - z.opgehaald > MAX_OUD:
        return z, "Zorggegevens zijn niet vers; de laatste controle bij de bron is te lang geleden"
    return z, None
