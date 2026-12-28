import argparse
import asyncio
import sys
from pathlib import Path
import edge_tts

# Bilingual modular TTS architecture:
# - tr-TR-EmelNeural: ALL full Turkish announcements + ONLY Turkish proper place names
# - en-US-AvaMultilingualNeural: ALL English grammar/phrases, "Istanbul Airport", and transit line codes
#   (M2, M3, M11, T4, T5) with subtle pitch/rate tuning so vocal timbre blends smoothly with EmelNeural
#   through the M7 cabin PA bandpass filter.
VOICE_TR = "tr-TR-EmelNeural"
VOICE_EN = "en-US-AvaMultilingualNeural"
DEFAULT_EN_PITCH = "-3Hz"
DEFAULT_EN_RATE = "-4%"

# (index, station_name_tr, transfer_tr)
STATIONS: list[tuple[int, str, str]] = [
    (0, "Yıldız", ""),
    (1, "Fulya", ""),
    (
        2,
        "Mecidiyeköy",
        "M2 Yenikapı - Hacıosman Metro Hattı ve Metrobüs",
    ),
    (3, "Çağlayan", ""),
    (
        4,
        "Kağıthane",
        "M11 Gayrettepe - İstanbul Havalimanı - Halkalı Metro Hattı",
    ),
    (5, "Nurtepe", ""),
    (
        6,
        "Alibeyköy",
        "T5 Eminönü - Alibeyköy Cep Otogarı Tramvay Hattı",
    ),
    (7, "Çırçır", ""),
    (8, "Veysel Karani - Akşemsettin", ""),
    (9, "Yeşilpınar", ""),
    (10, "Kazım Karabekir", ""),
    (11, "Yenimahalle", ""),
    (
        12,
        "Karadeniz Mahallesi",
        "T4 Topkapı - Mescid-i Selam Tramvay Hattı",
    ),
    (13, "Tekstilkent - Giyimkent", ""),
    (14, "Oruç Reis", ""),
    (15, "Göztepe Mahallesi", ""),
    (
        16,
        "Mahmutbey",
        "M3 Bakırköy Sahil - Kayaşehir Merkez Metro Hattı",
    ),
]


SPECIAL_TR_ANNOUNCEMENTS: list[tuple[str, str]] = [
    (
        "02_approaching_from_main_tr.mp3",
        "Gelecek istasyon, Mecidiyeköy. Son istasyon. Fulya ve Yıldız yönü için karşı perona aktarma yapabilirsiniz. M2 Yenikapı - Hacıosman Metro Hattı ve Metrobüs aktarması için bu istasyonda inebilirsiniz.",
    ),
    (
        "02_approaching_from_shuttle_tr.mp3",
        "Gelecek istasyon, Mecidiyeköy. Son istasyon. Mahmutbey yönü için karşı perona aktarma yapabilirsiniz. M2 Yenikapı - Hacıosman Metro Hattı ve Metrobüs aktarması için bu istasyonda inebilirsiniz.",
    ),
    (
        "terminal_mahmutbey_tr.mp3",
        "Mahmutbey. Son istasyon. Lütfen trenden inerken eşyalarınızı unutmayınız.",
    ),
    (
        "terminal_yildiz_tr.mp3",
        "Yıldız. Son istasyon. Lütfen trenden inerken eşyalarınızı unutmayınız.",
    ),
]


# English grammar/phrases, "Istanbul Airport", and transit line codes (M2, M3, M11, T4, T5)
# spoken strictly in crisp native English via en-US-AvaMultilingualNeural.
EN_PHRASE_TEMPLATES: list[tuple[str, str]] = [
    ("en_next_station.mp3", "Next station is"),
    ("en_final_stop.mp3", "Final stop."),
    ("en_transfer_opposite.mp3", "Please transfer to the opposite platform for"),
    ("en_and.mp3", "and"),
    ("en_direction.mp3", "direction."),
    (
        "en_take_belongings.mp3",
        "Please remember to take your belongings when leaving the train.",
    ),
    ("en_change_m2.mp3", "Change here for M2"),
    ("en_change_m3.mp3", "Change here for M3"),
    ("en_change_m11.mp3", "Change here for M11"),
    ("en_change_t4.mp3", "Change here for T4"),
    ("en_change_t5.mp3", "Change here for T5"),
    ("en_istanbul_airport.mp3", "Istanbul Airport"),
    ("en_metro_line.mp3", "Metro Line."),
    ("en_metro_line_and.mp3", "Metro Line and"),
    ("en_tram_line.mp3", "Tram Line."),
    ("en_bus_terminal_tram_line.mp3", "Bus Terminal Tram Line."),
]


# Turkish proper place names ONLY (zero English words or transit line codes) spoken via tr-TR-EmelNeural.
TR_PLACE_NAME_PHRASES: list[tuple[str, str]] = [
    ("tr_yenikapi_haciosman.mp3", "Yenikapı, Hacıosman"),
    ("tr_metrobus.mp3", "Metrobüs"),
    ("tr_gayrettepe.mp3", "Gayrettepe"),
    ("tr_halkali.mp3", "Halkalı"),
    ("tr_eminonu.mp3", "Eminönü"),
    ("tr_topkapi_mescidi_selam.mp3", "Topkapı, Mescid-i Selam"),
    ("tr_bakirkoy_kayasehir.mp3", "Bakırköy Sahil, Kayaşehir Merkez"),
]


async def synthesize_file(
    sem: asyncio.Semaphore,
    text: str,
    voice: str,
    output_path: Path,
    *,
    pitch: str = "+0Hz",
    rate: str = "+0%",
    preserve_existing: bool = False,
) -> bool:
    """Generate an MP3 clip via edge-tts. Returns True if newly synthesized."""
    if preserve_existing and output_path.exists() and output_path.stat().st_size > 256:
        return False

    async with sem:
        for attempt in range(1, 5):
            try:
                communicate = edge_tts.Communicate(
                    text=text, voice=voice, pitch=pitch, rate=rate
                )
                await communicate.save(str(output_path))
                if output_path.exists() and output_path.stat().st_size > 256:
                    return True
            except Exception as exc:
                if attempt == 4:
                    raise RuntimeError(
                        f"Failed to generate {output_path.name} after 4 attempts: {exc}"
                    ) from exc
                await asyncio.sleep(1.25 * attempt)

    raise RuntimeError(f"Generated empty audio file for {output_path.name}")


def cleanup_legacy_clips(out_dir: Path, expected_files: set[Path]) -> int:
    """Remove obsolete full-English EmelNeural clips and stale phrase files not in expected_files."""
    removed = 0
    for mp3 in out_dir.rglob("*.mp3"):
        if mp3.resolve() not in expected_files:
            mp3.unlink()
            removed += 1
    return removed


async def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Generate M7 Istanbul Metro Turkish announcements (tr-TR-EmelNeural) and "
            "modular bilingual English/Turkish stitched clips (en-US-AvaMultilingualNeural + tr-TR-EmelNeural)."
        )
    )
    parser.add_argument(
        "--force-tr",
        action="store_true",
        help="Regenerate existing full Turkish announcement files instead of preserving them.",
    )
    parser.add_argument(
        "--en-pitch",
        default=DEFAULT_EN_PITCH,
        help=f"Edge TTS pitch tuning for {VOICE_EN} (default: {DEFAULT_EN_PITCH}).",
    )
    parser.add_argument(
        "--en-rate",
        default=DEFAULT_EN_RATE,
        help=f"Edge TTS rate tuning for {VOICE_EN} (default: {DEFAULT_EN_RATE}).",
    )
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    out_dir = repo_root / "public" / "assets" / "audio" / "announcements"
    phrases_dir = out_dir / "phrases"
    out_dir.mkdir(parents=True, exist_ok=True)
    phrases_dir.mkdir(parents=True, exist_ok=True)

    sem = asyncio.Semaphore(4)
    tasks = []
    expected_files: list[Path] = []
    preserve_tr = not args.force_tr

    # 1. All 17 stations: full TR approaching, TR arrival, and standalone TR proper station name
    for index, name, transfer_tr in STATIONS:
        idx = f"{index:02d}"
        is_line_end = index in (0, 16)

        tr_parts = [f"Gelecek istasyon, {name}."]
        if is_line_end:
            tr_parts.append("Son istasyon.")
        if transfer_tr:
            tr_parts.append(f"{transfer_tr} aktarması için bu istasyonda inebilirsiniz.")
        text_tr = " ".join(tr_parts)

        text_arrival = f"{name}."
        spoken_name_tr = name.replace(" - ", ", ")

        f_tr = out_dir / f"{idx}_approaching_tr.mp3"
        f_arr = out_dir / f"{idx}_arrival.mp3"
        f_name_tr = out_dir / f"{idx}_name_tr.mp3"

        expected_files.extend([f_tr, f_arr, f_name_tr])
        tasks.append(
            synthesize_file(
                sem, text_tr, VOICE_TR, f_tr, preserve_existing=preserve_tr
            )
        )
        tasks.append(
            synthesize_file(
                sem, text_arrival, VOICE_TR, f_arr, preserve_existing=preserve_tr
            )
        )
        tasks.append(
            synthesize_file(
                sem, spoken_name_tr, VOICE_TR, f_name_tr, preserve_existing=False
            )
        )

    # 2. Special Turkish full announcements (Mecidiyeköy split service & terminals)
    for filename, text in SPECIAL_TR_ANNOUNCEMENTS:
        out_path = out_dir / filename
        expected_files.append(out_path)
        tasks.append(
            synthesize_file(sem, text, VOICE_TR, out_path, preserve_existing=preserve_tr)
        )

    # 3. Modular native English phrases + "Istanbul Airport" + transit line codes (en-US-AvaMultilingualNeural)
    for filename, text in EN_PHRASE_TEMPLATES:
        out_path = phrases_dir / filename
        expected_files.append(out_path)
        tasks.append(
            synthesize_file(
                sem,
                text,
                VOICE_EN,
                out_path,
                pitch=args.en_pitch,
                rate=args.en_rate,
                preserve_existing=False,
            )
        )

    # 4. Standalone Turkish proper place names for English transfer announcements (tr-TR-EmelNeural)
    for filename, text in TR_PLACE_NAME_PHRASES:
        out_path = phrases_dir / filename
        expected_files.append(out_path)
        tasks.append(
            synthesize_file(sem, text, VOICE_TR, out_path, preserve_existing=False)
        )

    results = await asyncio.gather(*tasks)

    expected_resolved = {p.resolve() for p in expected_files}
    removed_legacy = cleanup_legacy_clips(out_dir, expected_resolved)

    missing_or_empty = [
        str(p.relative_to(out_dir))
        for p in expected_files
        if not p.exists() or p.stat().st_size <= 256
    ]
    if missing_or_empty:
        print(f"ERROR: Missing or empty files: {missing_or_empty}", file=sys.stderr)
        sys.exit(1)

    generated_count = sum(1 for r in results if r)
    preserved_count = len(results) - generated_count
    total_kb = sum(p.stat().st_size for p in expected_files) / 1024
    print(
        f"Verified {len(expected_files)} MP3 files ({total_kb:.1f} KB total; "
        f"{generated_count} newly generated with {VOICE_EN} [pitch={args.en_pitch}, rate={args.en_rate}] + {VOICE_TR}, "
        f"{preserved_count} existing Turkish clips preserved, {removed_legacy} legacy files cleaned) in {out_dir}"
    )


if __name__ == "__main__":
    asyncio.run(main())
