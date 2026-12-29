"""Pauses and silence in recordings. Uses made-up tones and noise, no real speech or models."""
import subprocess
from types import SimpleNamespace

import numpy as np
import pytest

import main

RATE = 16000


def tone(seconds, level=0.1):
    t = np.arange(int(RATE * seconds)) / RATE
    return (level * np.sin(2 * np.pi * 220 * t)).astype(np.float32)


def room(seconds, level=0.001, seed=1):
    return np.random.default_rng(seed).normal(0, level, int(RATE * seconds)).astype(np.float32)


def test_long_pause_is_shortened_and_times_still_match_the_recording():
    audio = np.concatenate([room(1), tone(3), room(15, seed=2), tone(2), room(1, seed=3)])
    short, to_original = main._shorten_long_pauses(audio)
    assert 5.5 < len(short) / RATE < 8  # 5 s of sound plus short gaps
    second = 0.36 + 3 + 0.72  # where the second tone starts in the shortened audio
    assert to_original(second) == pytest.approx(19, abs=0.15)
    assert to_original(0.4) == pytest.approx(1.1, abs=0.15)


def test_short_pauses_and_soft_speech_are_left_alone():
    audio = np.concatenate([tone(2), room(0.8), tone(2, 0.012), room(0.8, seed=2), tone(2)])
    short, to_original = main._shorten_long_pauses(audio)
    assert len(short) == len(audio) and to_original(4.2) == 4.2


@pytest.mark.parametrize("noise,level", [(0.0015, 0.0035), (0.003, 0.006), (0.006, 0.012)])
def test_a_quiet_reply_after_a_loud_question_and_a_long_pause_is_kept(noise, level):
    syllables = np.tile(np.concatenate([tone(0.18, level), np.zeros(int(RATE * 0.07), dtype=np.float32)]), 12)
    audio = np.concatenate([tone(4, 0.2), np.zeros(RATE * 10, dtype=np.float32), syllables, np.zeros(RATE * 6, dtype=np.float32)])
    audio = audio + room(len(audio) / RATE, noise)[: len(audio)]
    short, to_original = main._shorten_long_pauses(audio.astype(np.float32))
    kept = {round(to_original(t / 20), 1) for t in range(int(len(short) / RATE * 20))}
    assert all(any(abs(k - t / 10) < 0.11 for k in kept) for t in range(140, 170))  # all 3 s of the reply
    assert len(short) / RATE < 11  # the pauses are still shortened


def test_only_room_noise_gives_nothing_to_transcribe():
    assert main._shorten_long_pauses(room(20))[0].size == 0
    assert main._shorten_long_pauses(np.zeros(RATE * 5, dtype=np.float32))[0].size == 0


@pytest.mark.parametrize("text", ["[BLANK_AUDIO]", "[?..", "[?...", "[.", "(silence)", "[ Silence ]", "Thank you.", "You're", "(keyboard clicking)"])
def test_silence_markers_and_invented_phrases_are_dropped_when_quiet(text):
    assert main._drop_non_speech_text(text, room(5)) == ""


@pytest.mark.parametrize("text", ["Thank you.", "So", "(laughs)"])
def test_the_same_words_are_kept_when_someone_spoke(text):
    assert main._drop_non_speech_text(text, np.concatenate([tone(0.6), room(2)])) == text


def test_real_text_is_never_changed():
    for text in ("Denied SI/HI. PHQ-9 was 14 (moderate).", "Client said [name] called.\nThank you.", "He has no plan..."):
        assert main._drop_non_speech_text(text, room(5)) == text
    assert main._drop_non_speech_text("He is safe. [BLANK_AUDIO] She agrees.") == "He is safe. She agrees."


@pytest.fixture
def cli(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "_resolve_whisper_cli_binary_path", lambda: str(tmp_path / "whisper-cli"))
    monkeypatch.setattr(main, "_select_preferred_vulkan_device", lambda *_: None)
    monkeypatch.setattr(main, "_whisper_cli_backend_arg_sets", lambda _t: [[], ["-ng"]])
    result = SimpleNamespace(returncode=0, stdout=b"", stderr=b"loading model")
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: result)
    return result


def test_hearing_nothing_is_not_an_error(cli):
    assert main._run_whisper_cli_transcribe_wav(b"wav", "m.bin", "auto") == ("", "no_speech")


def test_a_real_engine_failure_is_still_reported(cli):
    cli.returncode = 1
    with pytest.raises(RuntimeError, match="stt_whisper_cli_failed"):
        main._run_whisper_cli_transcribe_wav(b"wav", "m.bin", "auto")


def test_speech_goes_to_whisper_and_back_without_touching_the_disk(cli, monkeypatch):
    seen = {}

    def run(cmd, input=None, **_):
        seen.update(cmd=cmd, input=input)
        return SimpleNamespace(returncode=0, stderr=b"", stdout=(
            "[00:00:00.000 --> 00:00:03.000]   Processing the loss of her father.\r\n"
            "[00:00:03.000 --> 00:00:05.000]   [name] said main: no.\r\n").encode())
    monkeypatch.setattr(subprocess, "run", run)
    text, _mode = main._transcribe_float32_pcm_with_whisper_cli(tone(1), "m.bin", "auto")
    assert text == "Processing the loss of her father.\n[name] said main: no."
    assert seen["cmd"][seen["cmd"].index("-f") + 1] == "-" and seen["input"][:4] == b"RIFF"
    assert "-otxt" not in seen["cmd"]


def test_a_whisper_build_that_stays_silent_on_piped_audio_is_given_a_file_and_the_file_is_removed(cli, monkeypatch, tmp_path):
    import tempfile
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(main, "_whisper_pipe_works", False)

    def run(cmd, input=None, **_):
        words = b"" if input is not None else b"[00:00:00.000 --> 00:00:03.000]   No plan to hurt myself.\n"
        return SimpleNamespace(returncode=0, stderr=b"", stdout=words)
    monkeypatch.setattr(subprocess, "run", run)
    assert main._transcribe_float32_pcm_with_whisper_cli(tone(1), "m.bin", "auto")[0] == "No plan to hurt myself."
    assert not list(tmp_path.glob("*.wav"))


def test_real_whisper_hears_piped_audio():
    """Set LS_WHISPER_CLI, LS_WHISPER_MODEL and LS_WHISPER_WAV (a recording of someone talking) to run this."""
    import os
    if not os.getenv("LS_WHISPER_WAV"):
        pytest.skip("LS_WHISPER_WAV not set")
    main_cli = main._resolve_whisper_cli_binary_path
    main._resolve_whisper_cli_binary_path = lambda: os.environ["LS_WHISPER_CLI"]
    try:
        with open(os.environ["LS_WHISPER_WAV"], "rb") as wav:
            assert main._run_whisper_cli(wav.read(), "-", os.environ["LS_WHISPER_MODEL"], "auto")[0]
    finally:
        main._resolve_whisper_cli_binary_path = main_cli


def test_wav_is_read_in_memory_at_any_rate():
    pcm = main._wav_bytes_to_pcm(main._pcm_to_wav_bytes(tone(1)))
    assert len(pcm) == RATE and np.abs(pcm - tone(1)).max() < 0.001
