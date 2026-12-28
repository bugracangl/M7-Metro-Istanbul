import argparse
import asyncio
import shutil
import sys
from pathlib import Path
import edge_tts

# Single consistent female Turkish voice for both TR and EN announcements
# (matching real Istanbul Metro M7 PA acoustics & natural Turkish station pronunciation)
VOICE_TR = "tr-TR-EmelNeural"
VOICE_EN = "tr-TR-EmelNeural"

# (index, station_name_tr, transfer_tr, transfer_en)
STATIONS: list[tuple[int, str, str, str]] = [
    (0, "Yıldız", "", ""),
    (1, "Fulya", "", ""),
    (
        2,
        "Mecidiyeköy",
        "M2 Yenikapı - Hacıosman Metro Hattı ve Metrobüs",
        "M2 Yenikapı, Hacıosman Metro Line and Metrobüs",
    ),
    (3, "Çağlayan", "", ""),
    (
        4,
        "Kağıthane",
        "M11 Gayrettepe - İstanbul Havalimanı - Halkalı Metro Hattı",
        "M11 Gayrettepe, Istanbul Airport, Halkalı Metro Line",
    ),
    (5, "Nurtepe", "", ""),
    (
        6,
        "Alibeyköy",
        "T5 Eminönü - Alibeyköy Cep Otogarı Tramvay Hattı",
        "T5 Eminönü, Alibeyköy Bus Terminal Tram Line",
    ),
    (7, "Çırçır", "", ""),
    (8, "Veysel Karani - Akşemsettin", "", ""),
    (9, "Yeşilpınar", "", ""),
    (10, "Kazım Karabekir", "", ""),
    (11, "Yenimahalle", "", ""),
    (
        12,
        "Karadeniz Mahallesi",
        "T4 Topkapı - Mescid-i Selam Tramvay Hattı",
        "T4 Topkapı, Mescid-i Selam Tram Line",
    ),
    (13, "Tekstilkent - Giyimkent", "", ""),
    (14, "Oruç Reis", "", ""),
    (15, "Göztepe Mahallesi", "", ""),
    (
        16,
        "Mahmutbey",
        "M3 Bakırköy Sahil - Kayaşehir Merkez Metro Hattı",
        "M3 Bakırköy Sahil, Kayaşehir Merkez Metro Line",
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


SPECIAL_EN_ANNOUNCEMENTS: list[tuple[str, str]] = [
    (
        "02_approaching_from_main_en.mp3",
        "Next station is, Mecidiyeköy. Final stop. Please transfer to the opposite platform for Fulya and Yıldız. Change here for M2 Yenikapı, Hacıosman Metro Line and Metrobüs.",
    ),
    (
        "02_approaching_from_shuttle_en.mp3",
        "Next station is, Mecidiyeköy. Final stop. Please transfer to the opposite platform for Mahmutbey direction. Change here for M2 Yenikapı, Hacıosman Metro Line and Metrobüs.",
    ),
    (
        "terminal_mahmutbey_en.mp3",
        "Mahmutbey. Final stop. Please remember to take your belongings when leaving the train.",
    ),
    (
        "terminal_yildiz_en.mp3",
        "Yıldız. Final stop. Please remember to take your belongings when leaving the train.",
    ),
]


async def synthesize_file(
    sem: asyncio.Semaphore,
    text: str,
    voice: str,
    output_path: Path,
    *,
    preserve_existing: bool = False,
) -> bool:
    """Generate an MP3 clip via edge-tts. Returns True if newly synthesized."""
    if preserve_existing and output_path.exists() and output_path.stat().st_size > 256:
        return False

    async with sem:
        for attempt in range(1, 5):
            try:
                communicate = edge_tts.Communicate(text=text, voice=voice)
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


def cleanup_legacy_clips(out_dir: Path) -> int:
    """Remove legacy two-voice stitched phrase clips so only single-voice EmelNeural MP3s remain."""
    removed = 0
    phrases_dir = out_dir / "phrases"
    if phrases_dir.exists() and phrases_dir.is_dir():
        shutil.rmtree(phrases_dir)
        removed += 1
    for legacy_name in out_dir.glob("*_name_tr.mp3"):
        legacy_name.unlink()
        removed += 1
    return removed


async def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate M7 Istanbul Metro Turkish and English announcements using single female voice tr-TR-EmelNeural."
    )
    parser.add_argument(
        "--force-tr",
        action="store_true",
        help="Regenerate existing Turkish announcement files instead of preserving them.",
    )
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    out_dir = repo_root / "public" / "assets" / "audio" / "announcements"
    out_dir.mkdir(parents=True, exist_ok=True)

    removed_legacy = cleanup_legacy_clips(out_dir)

    sem = asyncio.Semaphore(4)
    tasks = []
    expected_files: list[Path] = []
    preserve_tr = not args.force_tr

    # 1. All 17 station announcements (TR approaching, EN approaching, arrival) using tr-TR-EmelNeural
    for index, name, transfer_tr, transfer_en in STATIONS:
        idx = f"{index:02d}"
        is_line_end = index in (0, 16)

        tr_parts = [f"Gelecek istasyon, {name}."]
        if is_line_end:
            tr_parts.append("Son istasyon.")
        if transfer_tr:
            tr_parts.append(f"{transfer_tr} aktarması için bu istasyonda inebilirsiniz.")
        text_tr = " ".join(tr_parts)

        spoken_name_en = name.replace(" - ", ", ")
        en_parts = [f"Next station is, {spoken_name_en}."]
        if is_line_end:
            en_parts.append("Final stop.")
        if transfer_en:
            en_parts.append(f"Change here for {transfer_en}.")
        text_en = " ".join(en_parts)

        text_arrival = f"{name}."

        f_tr = out_dir / f"{idx}_approaching_tr.mp3"
        f_en = out_dir / f"{idx}_approaching_en.mp3"
        f_arr = out_dir / f"{idx}_arrival.mp3"

        expected_files.extend([f_tr, f_en, f_arr])
        tasks.append(
            synthesize_file(
                sem, text_tr, VOICE_TR, f_tr, preserve_existing=preserve_tr
            )
        )
        # Always regenerate English clips with tr-TR-EmelNeural so single voice & phrasing stay up to date
        tasks.append(
            synthesize_file(
                sem, text_en, VOICE_EN, f_en, preserve_existing=False
            )
        )
        tasks.append(
            synthesize_file(
                sem, text_arrival, VOICE_TR, f_arr, preserve_existing=preserve_tr
            )
        )

    # 2. Special Turkish announcements (Mecidiyeköy Main/Shuttle split & terminal warnings)
    for filename, text in SPECIAL_TR_ANNOUNCEMENTS:
        out_path = out_dir / filename
        expected_files.append(out_path)
        tasks.append(
            synthesize_file(sem, text, VOICE_TR, out_path, preserve_existing=preserve_tr)
        )

    # 3. Special English announcements (Mecidiyeköy Main/Shuttle split & terminal warnings, tr-TR-EmelNeural)
    for filename, text in SPECIAL_EN_ANNOUNCEMENTS:
        out_path = out_dir / filename
        expected_files.append(out_path)
        tasks.append(
            synthesize_file(sem, text, VOICE_EN, out_path, preserve_existing=False)
        )

    results = await asyncio.gather(*tasks)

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
        f"{generated_count} newly generated with {VOICE_EN}, {preserved_count} preserved, "
        f"{removed_legacy} legacy items cleaned) in {out_dir}"
    )


if __name__ == "__main__":
    asyncio.run(main())


